const { AppError } = require("../utilities/http");

const MAX_DEPTH = 8;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isUnsafe = (value, depth = 0) => {
  if (value === null || typeof value !== "object") return false;
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((v) => isUnsafe(v, depth + 1));
  return Object.keys(value).some(
    (key) =>
      key.startsWith("$") ||
      key.includes(".") ||
      FORBIDDEN_KEYS.has(key) ||
      isUnsafe(value[key], depth + 1)
  );
};

/** Rejects MongoDB operators and prototype keys before any route runs. */
const rejectUnsafeKeys = (req, res, next) =>
  next(
    isUnsafe(req.body) || isUnsafe(req.query)
      ? new AppError(400, "Invalid request")
      : undefined
  );

/**
 * Parses body / params / query with zod. Handlers must read `req.valid`, which
 * holds only declared fields with checked types, never the raw input.
 */
const validate = (schemas) => (req, res, next) => {
  req.valid = {};
  for (const part of ["params", "query", "body"]) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (!result.success) {
      const issue = result.error.issues[0];
      const field = issue.path.join(".");
      return next(
        new AppError(400, field ? `Invalid ${field}: ${issue.message}` : issue.message)
      );
    }
    req.valid[part] = result.data;
  }
  return next();
};

module.exports = { rejectUnsafeKeys, validate };
