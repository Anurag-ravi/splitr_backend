/**
 * Expected failure. The mobile app only parses HTTP 200 responses and reads the
 * real status from the body (it logs out on body status 401), so these are sent
 * as HTTP 200 with `{ status, message }`.
 */
class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve()
    .then(() => fn(req, res, next))
    .catch(next);

module.exports = { AppError, asyncHandler };
