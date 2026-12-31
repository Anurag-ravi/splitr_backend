const Payment = require("../models/payment");
const Comment = require("../models/comment");
const limits = require("../config/limits");
const { AppError } = require("../utilities/http");
const { requireWriter } = require("../services/trips");
const { assertBelowCap } = require("../services/caps");
const {
  queueActivity,
  safeSystemComment,
  snapshotPayment,
} = require("../utilities/activity");

const createPayment = async (req, res) => {
  const { by, to, amount, trip_id, created } = req.valid.body;
  if (by === to) throw new AppError(400, "Cannot pay to self");
  const { trip, members } = await requireWriter(trip_id, req.user._id);
  // Former members are allowed here, so old debts can still be settled.
  const inTrip = new Set(members.map((m) => m._id.toString()));
  if (!inTrip.has(by) || !inTrip.has(to)) {
    throw new AppError(400, "User not in trip");
  }
  await assertBelowCap(
    Payment,
    { trip: trip_id },
    limits.MAX_PAYMENTS_PER_TRIP,
    "This trip has reached its payment limit"
  );

  const payment = await Payment.create({
    trip: trip_id,
    amount,
    by,
    to,
    created: created || new Date(),
  });
  queueActivity({
    action_type: "payment_create",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: payment._id,
    entity_type: "payment",
    payload: { payment: snapshotPayment(payment) },
  });
  return res.json({ status: 200, message: "Payment created", data: payment });
};

const deletePayment = async (req, res) => {
  const { id } = req.valid.params;
  const payment = await Payment.findById(id).lean();
  if (!payment) throw new AppError(400, "Payment not found");
  const { trip, members } = await requireWriter(payment.trip, req.user._id);
  const { deletedCount } = await Payment.deleteOne({ _id: id });
  if (deletedCount === 0) throw new AppError(400, "Payment not found");
  await Comment.deleteMany({ entity_type: "payment", entity_id: id });
  queueActivity({
    action_type: "payment_delete",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: id,
    entity_type: "payment",
    payload: { payment: snapshotPayment(payment) },
  });
  return res.json({ status: 200, message: "Payment deleted" });
};

const updatePayment = async (req, res) => {
  const { id } = req.valid.params;
  const { amount, created } = req.valid.body;
  const payment = await Payment.findById(id);
  if (!payment) throw new AppError(400, "Payment not found");
  const { trip, members, member } = await requireWriter(
    payment.trip,
    req.user._id
  );

  const before = snapshotPayment(payment);
  payment.set({ amount, ...(created && { created }) });
  await payment.save();
  const after = snapshotPayment(payment);

  await safeSystemComment({
    entity_type: "payment",
    entity_id: payment._id,
    trip: payment.trip,
    created_by: member._id,
    title: "Payment updated",
    body: `${req.user.name || member.name} updated this payment`,
    diff: { before, after },
  });
  queueActivity({
    action_type: "payment_update",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id: payment._id,
    entity_type: "payment",
    payload: { payment: after },
  });
  return res.json({ status: 200, message: "Payment updated", data: payment });
};

module.exports = {
  createPayment,
  deletePayment,
  updatePayment,
};
