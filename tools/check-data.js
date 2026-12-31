/**
 * Read-only check to run before deploying: lists old rows that would block the
 * new unique index or need a decision. Prints ids only.
 *
 *   npm run check-data
 */
const mongoose = require("mongoose");
require("dotenv").config();
const User = require("../src/models/usermodel");
const Trip = require("../src/models/trip");
const TripUser = require("../src/models/trip_user");
const Expense = require("../src/models/expense");
const Payment = require("../src/models/payment");

const report = (label, rows) => {
  console.log(`${rows.length === 0 ? "OK  " : "FIX "} ${label}: ${rows.length}`);
  rows.slice(0, 20).forEach((row) => console.log("     ", JSON.stringify(row)));
};

const duplicates = (Model, key) =>
  Model.aggregate(
    [
      { $group: { _id: key, ids: { $push: "$_id" }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $project: { _id: 0, ids: 1 } },
    ],
    { allowDiskUse: true }
  );

const orphans = (Model) =>
  Model.aggregate([
    { $lookup: { from: Trip.collection.name, localField: "trip", foreignField: "_id", as: "t" } },
    { $match: { t: { $size: 0 } } },
    { $project: { _id: 1 } },
  ]);

// Expenses are now found by their own `trip` field. Any that the old arrays did
// not list (a write that failed half way) would become visible again.
const unlisted = (Model, field) =>
  Model.aggregate([
    { $lookup: { from: Trip.collection.name, localField: "trip", foreignField: "_id", as: "t" } },
    { $unwind: "$t" },
    { $match: { [`t.${field}`]: { $type: "array" } } },
    { $match: { $expr: { $not: { $in: ["$_id", `$t.${field}`] } } } },
    { $project: { _id: 1, trip: 1 } },
  ]);

const main = async () => {
  await mongoose.connect(
    process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/splitr",
    { autoIndex: false, autoCreate: false }
  );
  report("duplicate trip members (blocks the unique index)", await duplicates(TripUser, { trip: "$trip", user: "$user" }));
  report("accounts that differ only by email case", await duplicates(User, { $toLower: "$email" }));
  report("trip members without a user", await TripUser.find({ user: null }).select("_id").lean());
  report("expenses missing from their trip's old list", await unlisted(Expense, "expenses"));
  report("payments missing from their trip's old list", await unlisted(Payment, "payments"));
  report("expenses of deleted trips (harmless)", await orphans(Expense));
  report("payments of deleted trips (harmless)", await orphans(Payment));
  await mongoose.disconnect();
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
