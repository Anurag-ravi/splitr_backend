const Trip = require("../models/trip");
const TripUser = require("../models/trip_user");
const User = require("../models/usermodel");
const Expense = require("../models/expense");
const Payment = require("../models/payment");
const Activity = require("../models/activity");
const Comment = require("../models/comment");
const limits = require("../config/limits");
const Logging = require("../utilities/logging");
const { AppError } = require("../utilities/http");
const { queueActivity } = require("../utilities/activity");
const { generateToken } = require("../utilities/token");
const { getOrCreateUser } = require("../services/users");
const {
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
} = require("../services/trips");

const TOKEN_RENEW_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// Unread badges stop here ("99+"). Counting everything got slower for ever.
const MAX_UNREAD_COUNT = 100;
// Default first batches hold 101 rows, which costs long lists a second trip.
const BATCH_SIZE = 10000;

const queueTripActivity = (action_type, trip, members, actor_user_id, extra) =>
  queueActivity({
    action_type,
    trip,
    members,
    actor_user_id,
    entity_id: trip._id,
    entity_type: "trip",
    ...extra,
  });

const queueMembersAdded = (trip, members, actorId, added) => {
  if (added.length === 0) return;
  queueTripActivity("member_add", trip, members, actorId, {
    target_user_ids: added.map((m) => m.user),
  });
};

const withMemberIds = (trip, members) => ({
  ...trip,
  users: members.map((m) => m._id),
});

const groupByTrip = (docs) => {
  const groups = new Map();
  for (const doc of docs) {
    const key = doc.trip.toString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(doc);
  }
  return groups;
};

const createTrip = async (req, res) => {
  await requireTripQuota([req.user._id]);
  const doc = await withUniqueCode((code) =>
    Trip.create({ code, name: req.valid.body.name, created_by: req.user._id })
  );
  const trip = doc.toObject();
  const members = [];
  await addMembers(trip, members, [req.user]);
  queueTripActivity("trip_create", trip, members, req.user._id);
  return res.json({
    status: 200,
    message: "Trip created successfully",
    data: { ...withMemberIds(trip, members), expenses: [], payments: [] },
  });
};

/**
 * The released app needs every expense and payment here to show balances, so
 * that stays the default. `?view=summary` (with offset / limit) is the light
 * version for clients that load a trip's details when it is opened.
 */
const getTrips = async (req, res) => {
  const { view, offset, limit } = req.valid.query;
  const trips = await TripUser.aggregate([
    { $match: { user: req.user._id, involved: true } },
    {
      $lookup: {
        from: Trip.collection.name,
        localField: "trip",
        foreignField: "_id",
        pipeline: [{ $project: LEGACY_TRIP_ARRAYS }],
        as: "trip",
      },
    },
    { $unwind: "$trip" },
    { $replaceRoot: { newRoot: "$trip" } },
    { $sort: { _id: 1 } },
    { $skip: offset },
    { $limit: limit },
    LOOKUP_MEMBERS,
    {
      $lookup: {
        from: Activity.collection.name,
        localField: "_id",
        foreignField: "trip",
        pipeline: [
          { $match: { user: req.user._id, read: false } },
          { $limit: MAX_UNREAD_COUNT },
          { $count: "n" },
        ],
        as: "unread",
      },
    },
  ]).option({ batchSize: BATCH_SIZE });

  const full = view === "full" && trips.length > 0;
  const inTrips = { trip: { $in: trips.map((t) => t._id) } };
  const [expenses, payments] = full
    ? await Promise.all([
        Expense.find(inTrips)
          .limit(limits.MAX_EXPENSES_PER_LIST + 1)
          .batchSize(BATCH_SIZE)
          .lean(),
        Payment.find(inTrips).batchSize(BATCH_SIZE).lean(),
      ])
    : [[], []];
  // Refuse rather than cut the list, which would show wrong balances.
  if (expenses.length > limits.MAX_EXPENSES_PER_LIST) {
    throw new AppError(400, "Too many expenses to load at once");
  }
  const expensesByTrip = groupByTrip(expenses);
  const paymentsByTrip = groupByTrip(payments);

  const body = {
    status: 200,
    message: "Trips fetched successfully",
    data: trips.map(({ members, unread, ...trip }) => {
      const id = trip._id.toString();
      return {
        ...trip,
        users: members,
        ...(full && {
          expenses: expensesByTrip.get(id) || [],
          payments: paymentsByTrip.get(id) || [],
        }),
        unread_activity_count: unread.length > 0 ? unread[0].n : 0,
      };
    }),
  };
  // The app stores any `token` it receives, so active users stay signed in even
  // though tokens are short-lived.
  if (Date.now() - req.tokenIssuedAt > TOKEN_RENEW_AFTER_MS) {
    body.token = generateToken(req.user);
  }
  return res.json(body);
};

const getTrip = async (req, res) => {
  const { id } = req.valid.params;
  const { trip, members, member } = await requireMember(id, req.user._id);
  await unmute(member);
  const [expenses, payments] = await Promise.all([
    Expense.find({ trip: id }).batchSize(BATCH_SIZE).lean(),
    Payment.find({ trip: id }).batchSize(BATCH_SIZE).lean(),
  ]);
  return res.json({
    status: 200,
    message: "Trip fetched successfully",
    data: { ...trip, users: members, expenses, payments },
  });
};

const joinTrips = async (req, res) => {
  const loaded = await loadTrip({ code: req.valid.body.code });
  if (!loaded) throw new AppError(400, "Trip not found");
  const { trip, members } = loaded;
  await requireTripQuota([req.user._id]);
  const added = await addMembers(trip, members, [req.user]);
  if (added.length === 0) throw new AppError(400, "Already joined this trip");
  queueTripActivity("member_join", trip, members, req.user._id);
  return res.json({
    status: 200,
    message: "Trip joined successfully",
    data: withMemberIds(trip, members),
  });
};

const leaveTrip = async (req, res) => {
  const { id } = req.valid.params;
  const { trip, members, member } = await requireWriter(id, req.user._id);
  if (!isSettled(await computeBalances(id), member._id)) {
    throw new AppError(400, "Settle your balance before leaving this trip");
  }
  await removeMembers([member]);
  queueTripActivity("member_leave", trip, members, req.user._id, {
    extra_recipient_user_ids: [req.user._id],
  });
  return res.json({ status: 200, message: "Left this trip" });
};

const addToTrip = async (req, res) => {
  const [{ trip, members }, user] = await Promise.all([
    requireWriter(req.valid.params.id, req.user._id),
    User.findById(req.valid.body.user_id).select("name dp").lean(),
  ]);
  if (!user) throw new AppError(400, "User not found");
  await requireTripQuota([user._id]);
  const added = await addMembers(trip, members, [user], {
    addedByOther: true,
  });
  if (added.length === 0) throw new AppError(400, "Already joined this trip");
  queueMembersAdded(trip, members, req.user._id, added);
  return res.json({
    status: 200,
    message: "Trip joined successfully",
    data: withMemberIds(trip, members),
  });
};

const addMultipleUsersToTrip = async (req, res) => {
  const [{ trip, members }, users] = await Promise.all([
    requireWriter(req.valid.params.id, req.user._id),
    User.find({ _id: { $in: req.valid.body.users } }).select("name dp").lean(),
  ]);
  await requireTripQuota(users.map((u) => u._id));
  const added = await addMembers(trip, members, users, {
    addedByOther: true,
  });
  queueMembersAdded(trip, members, req.user._id, added);
  return res.json({
    status: 200,
    message: "Trip joined successfully",
    data: members,
  });
};

const addNewUserToTrip = async (req, res) => {
  const { name, email } = req.valid.body;
  const { trip, members } = await requireWriter(
    req.valid.params.id,
    req.user._id
  );
  const user = await getOrCreateUser(email, { name });
  await requireTripQuota([user._id]);
  const added = await addMembers(trip, members, [user], {
    addedByOther: true,
    fallbackName: name,
  });
  if (added.length === 0) throw new AppError(400, "Already joined this trip");
  queueMembersAdded(trip, members, req.user._id, added);
  return res.json({
    status: 200,
    message: "Trip joined successfully",
    data: members,
  });
};

/**
 * Only the creator can remove people. If the creator has left, any member can,
 * so the trip does not get stuck.
 */
const removeMultipleUsersFromTrip = async (req, res) => {
  const { id } = req.valid.params;
  const { trip, members } = await requireWriter(id, req.user._id);
  const creatorActive = members.some(
    (m) => m.involved && sameId(m.user, trip.created_by)
  );
  if (creatorActive && !sameId(req.user._id, trip.created_by)) {
    throw new AppError(403, "Only the trip creator can remove members");
  }
  const targets = members.filter(
    (m) => m.involved && m.user && req.valid.body.users.includes(m.user.toString())
  );
  if (targets.length > 0) {
    const balances = await computeBalances(id);
    if (targets.some((t) => !isSettled(balances, t._id))) {
      throw new AppError(400, "Settle balances before removing these members");
    }
    // They know the old join code; replace it or they could walk back in.
    await withUniqueCode((code) => Trip.updateOne({ _id: id }, { $set: { code } }));
    await removeMembers(targets);
    queueTripActivity("member_remove", trip, members, req.user._id, {
      target_user_ids: targets.map((t) => t.user),
    });
  }
  return res.json({
    status: 200,
    message: "Removed from trip successfully",
    data: members,
  });
};

const editTripName = async (req, res) => {
  const { id } = req.valid.params;
  const { name } = req.valid.body;
  const { trip, members } = await requireWriter(id, req.user._id);
  await Trip.updateOne({ _id: id }, { $set: { name } });
  queueTripActivity("trip_name_edit", trip, members, req.user._id, {
    payload: { before: trip.name, after: name },
  });
  return res.json({ status: 200, message: "Trip name updated" });
};

const deleteTrip = async (req, res) => {
  const { id } = req.valid.params;
  const { trip } = await requireWriter(id, req.user._id);
  if (!sameId(req.user._id, trip.created_by)) {
    throw new AppError(403, "Only the trip creator can delete this trip");
  }
  const balances = await computeBalances(id);
  if ([...balances.values()].some((net) => net !== 0)) {
    throw new AppError(400, "Settle all balances before deleting this trip");
  }
  // The trip goes first: every access check needs it, so a failure further down
  // leaves unreachable rows rather than a half-deleted trip people can open.
  await Trip.deleteOne({ _id: id });
  const cleanup = await Promise.allSettled([
    Expense.deleteMany({ trip: id }),
    Payment.deleteMany({ trip: id }),
    Activity.deleteMany({ trip: id }),
    Comment.deleteMany({ trip: id }),
    TripUser.deleteMany({ trip: id }),
  ]);
  for (const result of cleanup) {
    if (result.status === "rejected") {
      Logging.error(`Cleanup of trip ${id} failed: ${result.reason.message}`);
    }
  }
  return res.json({ status: 200, message: "Trip deleted" });
};

module.exports = {
  createTrip,
  getTrips,
  joinTrips,
  getTrip,
  leaveTrip,
  addToTrip,
  addNewUserToTrip,
  editTripName,
  deleteTrip,
  addMultipleUsersToTrip,
  removeMultipleUsersFromTrip,
};
