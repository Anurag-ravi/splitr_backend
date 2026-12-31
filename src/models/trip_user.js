const mongoose = require("mongoose");

const tripUserSchema = new mongoose.Schema({
  trip: { type: mongoose.Schema.Types.ObjectId, ref: "Trip", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  name: { type: String },
  dp: {type: String},
  involved: {type: Boolean,default: true},
  // Added by someone else and not used yet: no push notifications until they
  // load the trip or change something in it,
  // so strangers cannot use a trip to spam people.
  muted: {type: Boolean}
});

// One membership row per person per trip; also serves every access check.
tripUserSchema.index({ trip: 1, user: 1 }, { unique: true });
tripUserSchema.index({ user: 1, involved: 1 });

const TripUser = mongoose.model("TripUser", tripUserSchema);
module.exports = TripUser;
