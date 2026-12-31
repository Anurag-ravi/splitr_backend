const Expense = require("../models/expense");
const Comment = require("../models/comment");
const limits = require("../config/limits");
const { AppError } = require("../utilities/http");
const { assertValidSplit } = require("../utilities/split");
const { requireWriter } = require("../services/trips");
const { assertBelowCap } = require("../services/caps");
const {
  queueActivity,
  safeSystemComment,
  snapshotExpense,
} = require("../utilities/activity");

const participantIds = (expense) => [
  ...new Set(
    [...expense.paid_by, ...expense.paid_for].map((p) => p.user.toString())
  ),
];

/**
 * Everyone in the split must be in this trip. People who left may stay in an
 * expense they were already part of, but cannot be added to one.
 */
const assertParticipants = (members, ids, alreadyInExpense = []) => {
  const allowed = new Set(
    members
      .filter((m) => m.involved || alreadyInExpense.includes(m._id.toString()))
      .map((m) => m._id.toString())
  );
  if (!ids.every((id) => allowed.has(id))) {
    throw new AppError(400, "Split includes someone who is not in this trip");
  }
};

const createExpense = async (req, res) => {
  const { created, ...fields } = req.valid.body;
  assertValidSplit(fields);
  const { trip, members } = await requireWriter(fields.trip, req.user._id);
  assertParticipants(members, participantIds(fields));
  await assertBelowCap(
    Expense,
    { trip: fields.trip },
    limits.MAX_EXPENSES_PER_TRIP,
    "This trip has reached its expense limit"
  );

  const expense = await Expense.create({
    ...fields,
    created: created || new Date(),
  });
  queueActivity({
    action_type: "expense_create",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: expense._id,
    entity_type: "expense",
    payload: { expense: snapshotExpense(expense) },
  });
  return res.json({ status: 200, data: expense });
};

const updateExpense = async (req, res) => {
  const { id, trip: tripId, created, ...fields } = req.valid.body;
  assertValidSplit(fields);
  // The expense is looked up inside the trip being checked, never by id alone.
  const [{ trip, members, member }, expense] = await Promise.all([
    requireWriter(tripId, req.user._id),
    Expense.findOne({ _id: id, trip: tripId }),
  ]);
  if (!expense) throw new AppError(400, "Expense not found");
  assertParticipants(members, participantIds(fields), participantIds(expense));

  const before = snapshotExpense(expense);
  expense.set({ ...fields, ...(created && { created }) });
  await expense.save();
  const after = snapshotExpense(expense);

  await safeSystemComment({
    entity_type: "expense",
    entity_id: expense._id,
    trip: tripId,
    created_by: member._id,
    title: "Expense updated",
    body: `${req.user.name || member.name} updated this expense`,
    diff: { before, after },
  });
  queueActivity({
    action_type: "expense_update",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: expense._id,
    entity_type: "expense",
    payload: { expense: after },
  });
  return res.json({ status: 200, data: expense });
};

const deleteExpense = async (req, res) => {
  const { id } = req.valid.params;
  const expense = await Expense.findById(id).lean();
  if (!expense) throw new AppError(400, "Expense not found");
  const { trip, members } = await requireWriter(expense.trip, req.user._id);
  const { deletedCount } = await Expense.deleteOne({ _id: id });
  if (deletedCount === 0) throw new AppError(400, "Expense not found");
  await Comment.deleteMany({ entity_type: "expense", entity_id: id });
  queueActivity({
    action_type: "expense_delete",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: id,
    entity_type: "expense",
    payload: { expense: snapshotExpense(expense) },
  });
  return res.json({ status: 200, data: "Expense Deleted" });
};

module.exports = {
  createExpense,
  deleteExpense,
  updateExpense,
};
