/**
 * Size caps without counting on every write. After a count, the next few writes
 * for that key skip it; the closer to the cap, the fewer. Caps are therefore
 * soft: several processes can overshoot by a few percent at most.
 */
const { AppError } = require("../utilities/http");

const MAX_KEYS = 10000;
const freeWrites = new Map();

const assertBelowCap = async (Model, filter, max, message) => {
  const key = `${Model.modelName}:${Object.values(filter).join(":")}`;
  const free = freeWrites.get(key) || 0;
  if (free > 0) {
    freeWrites.set(key, free - 1);
    return;
  }
  const count = await Model.countDocuments(filter);
  if (count >= max) throw new AppError(400, message);
  if (freeWrites.size >= MAX_KEYS) freeWrites.clear();
  freeWrites.set(key, Math.min(100, Math.floor((max - count) / 20)));
};

module.exports = { assertBelowCap };
