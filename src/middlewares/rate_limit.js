const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");
const RateLimit = require("../models/rate_limit");
const limits = require("../config/limits");
const { AppError } = require("../utilities/http");

const tooMany = () =>
  new AppError(429, "Too many requests. Please try again later.");

/**
 * Fixed-window counter in MongoDB, so the limit holds across processes.
 * Errors propagate: if the store is down the request fails instead of passing.
 */
const consume = async (name, identity, points = 1) => {
  const { points: max, windowMs } = limits.RATE[name];
  const windowIndex = Math.floor(Date.now() / windowMs);
  const id = crypto.createHash("sha256").update(String(identity)).digest("hex");
  const _id = `${name}:${id}:${windowIndex}`;
  const hit = () =>
    RateLimit.findOneAndUpdate(
      { _id },
      {
        $inc: { count: points },
        $setOnInsert: { expires_at: new Date((windowIndex + 1) * windowMs) },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();
  let doc;
  try {
    doc = await hit();
  } catch (err) {
    if (err.code !== 11000) throw err; // two first hits raced on the upsert
    doc = await hit();
  }
  if (doc.count > max) throw tooMany();
};

const limitByUser = (name) => (req, res, next) =>
  consume(name, req.user._id).then(() => next(), next);

const flood = (limit, keyGenerator) =>
  rateLimit({
    windowMs: 60 * 1000,
    limit,
    keyGenerator,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    // Keys are user ids, so the proxy headers are irrelevant here.
    validate: { xForwardedForHeader: false, trustProxy: false },
    handler: (req, res, next) => next(tooMany()),
  });

const userFloodLimiter = flood(limits.USER_REQUESTS_PER_MINUTE, (req) =>
  req.user._id.toString()
);

// Loading trips is the heaviest read, so it gets a tighter limit.
const tripLoadLimiter = flood(limits.TRIP_LOADS_PER_MINUTE, (req) =>
  req.user._id.toString()
);

module.exports = {
  tripLoadLimiter,
  consume,
  limitByUser,
  userFloodLimiter,
};
