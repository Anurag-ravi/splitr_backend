const Log = require("../models/log");
const { consume } = require("../middlewares/rate_limit");

const DIAGNOSTIC_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Needs a login; limited per account in the route. `user` is whatever the
// caller typed, so treat it as unverified.
const createLog = async (req, res) => {
  const { message, user, category } = req.valid.body;
  // Many accounts together must not be able to fill the database either.
  await consume("logAll", "all");
  await Log.create({
    message,
    user,
    category,
    ...(category === "log" && {
      expires_at: new Date(Date.now() + DIAGNOSTIC_TTL_MS),
    }),
  });
  return res.json({ status: 200, message: "Log created successfully" });
};

module.exports = { createLog };
