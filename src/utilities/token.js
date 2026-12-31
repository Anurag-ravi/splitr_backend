const jwt = require("jsonwebtoken");
const config = require("../config/config");
const User = require("../models/usermodel");

const ISSUER = "splittr";
const AUDIENCE = "splittr-app";

const generateToken = (user) =>
  jwt.sign({ tv: user.token_version || 0 }, config.JWT_SECRET, {
    algorithm: "HS256",
    subject: user._id.toString(),
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: config.JWT_EXPIRES_IN,
  });

/** Returns { user, issuedAt }, or null when the token is not acceptable. */
const verifyToken = async (token) => {
  let decoded;
  try {
    decoded = jwt.verify(token, config.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
  } catch {
    return null;
  }
  const user = await User.findById(decoded.sub)
    .select("-trips -fcm_tokens")
    .lean();
  if (!user || (user.token_version || 0) !== decoded.tv) return null;
  return { user, issuedAt: decoded.iat * 1000 };
};

module.exports = { generateToken, verifyToken };
