const { verifyToken } = require("../utilities/token");
const { AppError, asyncHandler } = require("../utilities/http");
const { userFloodLimiter } = require("./rate_limit");

const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers["authorization"];
  const session = header
    ? await verifyToken(header.replace(/^Bearer\s+/i, ""))
    : null;
  if (!session) throw new AppError(401, "Unauthorized");
  req.user = session.user; // plain object, without trips or fcm_tokens
  req.tokenIssuedAt = session.issuedAt;
  next();
});

// Express flattens arrays, so routes can use this as a single middleware.
const authMiddleware = [authenticate, userFloodLimiter];

module.exports = { authMiddleware };
