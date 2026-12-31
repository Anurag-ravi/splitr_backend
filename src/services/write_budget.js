const limits = require("../config/limits");
const { AppError } = require("../utilities/http");

const DAY_MS = 24 * 60 * 60 * 1000;

let day = 0;
let used = new Map();

/**
 * Daily storage budget per user, in activity rows. It is charged before the
 * change is made, so nobody can use up their budget to make changes that leave
 * no activity behind. Kept in memory: per process, and reset by a restart.
 */
const chargeWrites = (userId, rows) => {
  const today = Math.floor(Date.now() / DAY_MS);
  if (today !== day) {
    day = today;
    used = new Map();
  }
  const key = userId.toString();
  const total = (used.get(key) || 0) + rows;
  if (total > limits.ACTIVITY_ROWS_PER_USER_PER_DAY) {
    throw new AppError(429, "Daily limit reached. Please try again tomorrow.");
  }
  used.set(key, total);
};

module.exports = { chargeWrites };
