const { AppError } = require("./http");

// The app rounds each share to paise and hands leftovers out one paisa at a
// time, so one share can be off by up to a paisa on top of rounding.
const SHARE_TOLERANCE = 0.0201;

const sum = (items, pick) => items.reduce((acc, item) => acc + pick(item), 0);

const hasDuplicates = (entries) =>
  new Set(entries.map((e) => e.user)).size !== entries.length;

/** Checks the split sent by the client instead of trusting it. */
const assertValidSplit = ({ amount, split_type, paid_by, paid_for }) => {
  if (hasDuplicates(paid_by) || hasDuplicates(paid_for)) {
    throw new AppError(400, "A member appears twice in the split");
  }
  if (
    sum(paid_by, (p) => p.amount).toFixed(2) !== amount.toFixed(2) ||
    sum(paid_for, (p) => p.amount).toFixed(2) !== amount.toFixed(2)
  ) {
    throw new AppError(400, "The split does not add up to the amount");
  }
  if (split_type === "unequal") return;

  let expected;
  if (split_type === "equal") {
    expected = () => amount / paid_for.length;
  } else {
    const total = sum(paid_for, (p) => p.share_or_percent);
    const valid =
      split_type === "percent" ? Math.abs(total - 100) <= 0.1 : total > 0;
    if (!valid) throw new AppError(400, `Invalid ${split_type} split`);
    expected = (p) => (amount * p.share_or_percent) / total;
  }
  // Relative part covers percentages that only add up to about 100.
  const tolerance =
    SHARE_TOLERANCE + (split_type === "percent" ? amount * 0.001 : 0);
  if (paid_for.some((p) => Math.abs(p.amount - expected(p)) > tolerance)) {
    throw new AppError(400, `Amounts do not match the ${split_type} split`);
  }
};

module.exports = { assertValidSplit };
