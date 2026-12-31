const crypto = require("crypto");
const mongoose = require("mongoose");
const Trip = require("../models/trip");
const TripUser = require("../models/trip_user");
const Expense = require("../models/expense");
const Payment = require("../models/payment");
const limits = require("../config/limits");
const { AppError } = require("../utilities/http");
const { chargeWrites } = require("./write_budget");

const CODE_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const generateCode = () =>
  Array.from(
    { length: 10 },
    () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  ).join("");

/** Runs `fn(code)` again with a new code if the code is already taken. */
const withUniqueCode = async (fn) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(generateCode());
    } catch (err) {
      if (err.code !== 11000 || attempt >= 4) throw err;
    }
  }
};

const sameId = (a, b) => !!a && !!b && a.toString() === b.toString();

// Aggregations do not cast, so ids from requests need this.
const toObjectId = (id) => new mongoose.Types.ObjectId(id.toString());

// Arrays that old versions kept on the trip; never load them.
const LEGACY_TRIP_ARRAYS = { users: 0, expenses: 0, payments: 0 };

const LOOKUP_MEMBERS = {
  $lookup: {
    from: TripUser.collection.name,
    localField: "_id",
    foreignField: "trip",
    as: "members",
  },
};

/** One query: the trip plus all its TripUsers, including people who left. */
const loadTrip = async (match) => {
  const [doc] = await Trip.aggregate([
    { $match: match },
    { $project: LEGACY_TRIP_ARRAYS },
    LOOKUP_MEMBERS,
  ]);
  if (!doc) return null;
  const { members, ...trip } = doc;
  return { trip, members };
};

/**
 * The access check for everything inside a trip. Returns the trip, all its
 * TripUsers and the caller's own. People who left or were removed do not pass,
 * and a missing trip gives the same answer as someone else's trip.
 */
const requireMember = async (tripId, userId) => {
  const loaded = await loadTrip({ _id: toObjectId(tripId) });
  const member =
    loaded && loaded.members.find((m) => m.involved && sameId(m.user, userId));
  if (!member) throw new AppError(403, "Not involved in trip");
  return { ...loaded, member };
};

/** Using a trip (loading or changing it) turns its notifications on. */
const unmute = async (member) => {
  if (!member.muted) return;
  await TripUser.updateOne({ _id: member._id }, { $set: { muted: false } });
  member.muted = false;
};

/** requireMember for changes: also charges the caller's daily write budget. */
const requireWriter = async (tripId, userId) => {
  const loaded = await requireMember(tripId, userId);
  chargeWrites(userId, loaded.members.filter((m) => m.involved).length);
  await unmute(loaded.member);
  return loaded;
};

/**
 * Adds or re-adds people. Returns the TripUsers that were really added, and
 * updates `members` in place so callers do not need to read them again.
 * People added by someone else start muted (see the TripUser model).
 */
const addMembers = async (
  trip,
  members,
  users,
  { addedByOther = false, fallbackName } = {}
) => {
  const existing = new Map(
    members.filter((m) => m.user).map((m) => [m.user.toString(), m])
  );
  const returning = [];
  const fresh = [];
  for (const user of users) {
    const row = existing.get(user._id.toString());
    if (row && !row.involved) returning.push(row);
    if (!row) {
      fresh.push({
        trip: trip._id,
        user: user._id,
        name: user.name || fallbackName || "Member",
        dp: user.dp || "1",
        involved: true,
        ...(addedByOther && { muted: true }),
      });
    }
  }
  if (members.length + fresh.length > limits.MAX_TRIP_MEMBERS) {
    throw new AppError(400, "This trip has reached its member limit");
  }

  const added = [];
  if (returning.length > 0) {
    const { modifiedCount } = await TripUser.updateMany(
      { _id: { $in: returning.map((m) => m._id) }, involved: false },
      { $set: { involved: true, muted: addedByOther } }
    );
    returning.forEach((m) => {
      m.involved = true;
      m.muted = addedByOther;
    });
    if (modifiedCount > 0) added.push(...returning);
  }
  if (fresh.length > 0) {
    let inserted;
    try {
      inserted = await TripUser.insertMany(fresh, { ordered: false });
    } catch (err) {
      // The unique index rejects people a parallel request has just added.
      if (err.code !== 11000) throw err;
      inserted = err.insertedDocs || [];
    }
    const rows = inserted.map((doc) => doc.toObject());
    members.push(...rows);
    added.push(...rows);
  }
  return added;
};

const removeMembers = async (rows) => {
  await TripUser.updateMany(
    { _id: { $in: rows.map((m) => m._id) } },
    { $set: { involved: false } }
  );
  rows.forEach((m) => (m.involved = false));
};

/** Fails if any of these people is already in too many trips. */
const requireTripQuota = async (userIds) => {
  const over = await TripUser.aggregate([
    { $match: { user: { $in: userIds }, involved: true } },
    { $group: { _id: "$user", count: { $sum: 1 } } },
    { $match: { count: { $gte: limits.MAX_TRIPS_PER_USER } } },
    { $limit: 1 },
  ]);
  if (over.length > 0) throw new AppError(400, "Trip limit reached");
};

const negate = (field) => ({ $multiply: [field, -1] });

/** TripUser id -> net balance in paise (positive: is owed money). */
const computeBalances = async (tripId) => {
  const trip = toObjectId(tripId);
  const rows = await Expense.aggregate([
    { $match: { trip } },
    {
      $project: {
        _id: 0,
        entries: {
          $concatArrays: [
            {
              $map: {
                input: "$paid_by",
                in: { user: "$$this.user", amount: "$$this.amount" },
              },
            },
            {
              $map: {
                input: "$paid_for",
                in: { user: "$$this.user", amount: negate("$$this.amount") },
              },
            },
          ],
        },
      },
    },
    {
      $unionWith: {
        coll: Payment.collection.name,
        pipeline: [
          { $match: { trip } },
          {
            $project: {
              _id: 0,
              entries: [
                { user: "$by", amount: "$amount" },
                { user: "$to", amount: negate("$amount") },
              ],
            },
          },
        ],
      },
    },
    { $unwind: "$entries" },
    { $group: { _id: "$entries.user", net: { $sum: "$entries.amount" } } },
  ]);
  return new Map(
    rows.map((r) => [r._id.toString(), Math.round(Number(r.net) * 100)])
  );
};

const isSettled = (balances, tripUserId) =>
  !balances.get(tripUserId.toString());

module.exports = {
  LEGACY_TRIP_ARRAYS,
  LOOKUP_MEMBERS,
  sameId,
  withUniqueCode,
  loadTrip,
  requireMember,
  requireWriter,
  unmute,
  addMembers,
  removeMembers,
  requireTripQuota,
  computeBalances,
  isSettled,
};
