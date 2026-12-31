const mongoose = require("mongoose");

const rateLimitSchema = new mongoose.Schema({
  _id: { type: String },
  count: { type: Number, default: 0 },
  expires_at: { type: Date, required: true },
});
rateLimitSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("RateLimit", rateLimitSchema);
