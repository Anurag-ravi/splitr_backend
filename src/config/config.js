const dotenv = require("dotenv");

dotenv.config();

const requireJwtSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      "JWT_SECRET must be set and be at least 32 characters long",
    );
  }
  return secret;
};

module.exports = {
  PORT: Number(process.env.PORT) || 5000,
  MONGODB_URI: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/splitr",
  JWT_SECRET: requireJwtSecret(),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "30d",
  CORS_ORIGINS: (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  FIREBASE_SERVICE_ACCOUNT:
    process.env.FIREBASE_SERVICE_ACCOUNT || "/etc/secrets/serviceAccount.json",
};
