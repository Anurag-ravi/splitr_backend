const mongoose = require("mongoose");

const logSchema = new mongoose.Schema({
  user: {
    type: String,
  },
  category: {
    type: String,
    enum: ["log", "bug/feature", "support", "feedback"],
    default: "log",
  },
  message: {
    type: String,
    required: true,
  },
  // Set only on client diagnostics ("log"); feedback and support are kept.
  expires_at: {
    type: Date,
  },
  date: {
    type: Date,
    default: Date.now,
  },
});

logSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const Log = mongoose.model("Log", logSchema);
module.exports = Log;
