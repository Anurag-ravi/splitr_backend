const mongoose = require("mongoose");
const Activity = require("../models/activity");
const Comment = require("../models/comment");
const Logging = require("./logging");
const { renderActivityRows } = require("./activity_render");
const { sendActivityNotifications } = require("../services/fcm");
const { enqueue } = require("../services/queue");

const toPerson = (tu) => ({
  tripUserId: tu._id,
  userId: tu.user,
  name: tu.name,
});

/**
 * Writes one Activity per recipient and sends the pushes. `trip` and `members`
 * (all TripUsers, as returned by requireMember) come from the request, so
 * nothing is read again here.
 *
 * `target_user_ids` is for member_add / member_remove: one event per person, all
 * written together. The person themselves is always told.
 */
const recordActivity = async ({
  action_type,
  trip,
  members,
  actor_user_id,
  entity_id,
  entity_type,
  payload = {},
  target_user_ids = [null],
  extra_recipient_user_ids = [],
}) => {
  const people = members.filter((m) => m.user);
  const byUserId = new Map(people.map((m) => [m.user.toString(), toPerson(m)]));
  const byTripUserId = new Map(people.map((m) => [m._id.toString(), toPerson(m)]));
  const find = (map, id) => (id && map.get(id.toString())) || null;

  const actor = find(byUserId, actor_user_id);
  if (!actor) throw new Error("Actor TripUser not found");
  const involved = people.filter((m) => m.involved).map((m) => m.user.toString());

  const rows = target_user_ids.flatMap((targetId) => {
    const recipientIds = new Set(
      [...involved, ...extra_recipient_user_ids, targetId].filter(Boolean).map(String)
    );
    return renderActivityRows({
      action_type,
      trip,
      actor,
      target: find(byUserId, targetId),
      by: find(byTripUserId, payload.payment && payload.payment.by),
      to: find(byTripUserId, payload.payment && payload.payment.to),
      expense: payload.expense || payload.entity,
      payment: payload.payment || payload.entity,
      rename: payload.before
        ? { before: payload.before, after: payload.after }
        : null,
      comment_body: payload.body,
      entity_id: new mongoose.Types.ObjectId(entity_id.toString()),
      entity_type,
      recipients: [...recipientIds]
        .map((id) => byUserId.get(id))
        .filter(Boolean),
    });
  });
  if (rows.length === 0) return;

  // Rows are built above from trusted, already typed values. Inserting them
  // directly skips creating and validating a Mongoose document per recipient.
  const created_at = new Date();
  for (const row of rows) {
    row._id = new mongoose.Types.ObjectId();
    row.read = false;
    row.created_at = created_at;
  }
  await Activity.collection.insertMany(rows, { ordered: false });

  // A muted person only hears that they were added, nothing else.
  const muted = new Set(
    people.filter((m) => m.muted).map((m) => m.user.toString())
  );
  const added = new Set(
    action_type === "member_add" ? target_user_ids.map(String) : []
  );
  const told = new Set();
  await sendActivityNotifications(
    rows.filter((row) => {
      const id = row.user.toString();
      if (!muted.has(id)) return true;
      if (!added.has(id) || told.has(id)) return false;
      told.add(id);
      return true;
    })
  );
};

/** Records the activity in the background; the response does not wait for it. */
const queueActivity = (args) =>
  enqueue(args.action_type, () => recordActivity(args));

const createSystemComment = async ({
  entity_type,
  entity_id,
  trip,
  created_by,
  title,
  body,
  diff,
}) => {
  const entity_type_model = entity_type === "expense" ? "Expense" : "Payment";
  return await Comment.create({
    entity_type,
    entity_id,
    entity_type_model,
    trip,
    type: "system",
    created_by,
    title,
    body: body || "",
    diff: diff || null,
    created_at: new Date(),
  });
};

/** The change is already saved here, so a failed audit comment only gets logged. */
const safeSystemComment = async (args) => {
  try {
    await createSystemComment(args);
  } catch (e) {
    Logging.error(`System comment on ${args.entity_type} failed: ${e.message}`);
  }
};

const snapshotExpense = (expense) => ({
  name: expense.name,
  amount: expense.amount,
  category: expense.category,
  split_type: expense.split_type,
  description: expense.description,
  created: expense.created,
  paid_by: expense.paid_by.map((p) => ({ user: p.user.toString(), amount: p.amount })),
  paid_for: expense.paid_for.map((p) => ({
    user: p.user.toString(),
    share_or_percent: p.share_or_percent,
    amount: p.amount,
  })),
});

const snapshotPayment = (payment) => ({
  amount: payment.amount,
  description: payment.description,
  created: payment.created,
  by: payment.by.toString(),
  to: payment.to.toString(),
});

module.exports = {
  recordActivity,
  queueActivity,
  createSystemComment,
  safeSystemComment,
  snapshotExpense,
  snapshotPayment,
};
