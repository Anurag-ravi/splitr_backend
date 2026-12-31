const Activity = require("../models/activity");
const { AppError } = require("../utilities/http");

// Matches the largest allowed offset; larger totals are reported as this.
const MAX_TOTAL = 10000;

const projectActivity = (a) => ({
  id: a._id,
  entity_id: a.entity_id,
  entity_type: a.entity_type,
  category: a.category,
  title: a.title,
  net: a.net,
  subtitle: a.subtitle,
  created_at: a.created_at,
  read: a.read,
});

const getActivities = async (req, res) => {
  const { offset, limit } = req.valid.query;
  const q = { user: req.user._id };
  const activities = await Activity.find(q)
    .sort({ created_at: -1 })
    .skip(offset)
    .limit(limit)
    .lean();
  // A short page is the last one, so the total is known without counting.
  const isLastPage =
    activities.length < limit && (activities.length > 0 || offset === 0);
  const total = isLastPage
    ? offset + activities.length
    : await Activity.countDocuments(q, { limit: MAX_TOTAL });
  return res.json({
    status: 200,
    data: activities.map(projectActivity),
    pagination: { offset, limit, total },
  });
};

const markActivityAsRead = async (req, res) => {
  const { matchedCount } = await Activity.updateOne(
    { _id: req.valid.params.id, user: req.user._id },
    { $set: { read: true } }
  );
  if (matchedCount === 0) throw new AppError(400, "Activity not found");
  return res.json({ status: 200, message: "Activity marked as read" });
};

module.exports = { getActivities, markActivityAsRead };
