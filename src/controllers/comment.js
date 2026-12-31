const Comment = require("../models/comment");
const Expense = require("../models/expense");
const Payment = require("../models/payment");
const limits = require("../config/limits");
const { AppError } = require("../utilities/http");
const { requireMember, requireWriter } = require("../services/trips");
const { assertBelowCap } = require("../services/caps");
const { queueActivity } = require("../utilities/activity");

const findEntity = async (entity_type, entity_id) => {
  const Model = entity_type === "expense" ? Expense : Payment;
  const entity = await Model.findById(entity_id)
    .select("trip name category amount")
    .lean();
  if (!entity) throw new AppError(400, "Not found");
  return entity;
};

const getComments = async (req, res) => {
  const { entity_type, entity_id } = req.valid.params;
  const entity = await findEntity(entity_type, entity_id);
  const { members } = await requireMember(entity.trip, req.user._id);
  // Newest ones if there are too many, returned oldest first.
  const comments = await Comment.find({ entity_type, entity_id })
    .sort({ created_at: -1 })
    .limit(limits.MAX_COMMENTS_PER_ENTITY)
    .batchSize(limits.MAX_COMMENTS_PER_ENTITY)
    .lean();
  const authors = new Map(members.map((m) => [m._id.toString(), m]));
  return res.json({
    status: 200,
    data: comments.reverse().map((comment) => ({
      ...comment,
      created_by: authors.get(comment.created_by.toString()) || null,
    })),
  });
};

const createComment = async (req, res) => {
  const { entity_type, entity_id, trip: tripId, title, body } = req.valid.body;
  const [{ trip, members, member }, entity] = await Promise.all([
    requireWriter(tripId, req.user._id),
    findEntity(entity_type, entity_id),
  ]);
  if (entity.trip.toString() !== tripId) throw new AppError(400, "Not found");
  await assertBelowCap(
    Comment,
    { entity_type, entity_id },
    limits.MAX_COMMENTS_PER_ENTITY,
    "Comment limit reached"
  );

  const comment = await Comment.create({
    entity_type,
    entity_id,
    entity_type_model: entity_type === "expense" ? "Expense" : "Payment",
    trip: tripId,
    type: "user",
    created_by: member._id,
    title,
    body: body || "",
  });
  queueActivity({
    action_type: entity_type === "expense" ? "expense_comment" : "payment_comment",
    trip,
    members,
    actor_user_id: req.user._id,
    entity_id,
    entity_type,
    payload: { entity, body: body || title },
  });
  return res.json({
    status: 200,
    data: { ...comment.toObject(), created_by: member },
  });
};

const deleteComment = async (req, res) => {
  const { id } = req.valid.params;
  const comment = await Comment.findById(id).lean();
  if (!comment) throw new AppError(400, "Comment not found");
  const { member } = await requireMember(comment.trip, req.user._id);
  if (comment.type === "system") {
    throw new AppError(403, "Cannot delete system-generated comments");
  }
  if (comment.created_by.toString() !== member._id.toString()) {
    throw new AppError(403, "Can only delete your own comments");
  }
  await Comment.deleteOne({ _id: id });
  return res.json({ status: 200, message: "Comment deleted" });
};

module.exports = { getComments, createComment, deleteComment };
