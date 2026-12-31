const Logging = require("../utilities/logging");
const { AppError } = require("../utilities/http");

const notFound = (req, res) =>
  res.status(404).json({ status: 404, message: "Not found" });

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return res.destroy();
  if (err instanceof AppError) {
    res.locals.appStatus = err.status;
    return res.json({ status: err.status, message: err.message });
  }
  // body-parser and router errors: malformed JSON, oversized body, bad encoding
  if (err.status >= 400 && err.status < 500) {
    return res
      .status(err.status)
      .json({ status: err.status, message: "Invalid request" });
  }
  Logging.error(err);
  return res.status(500).json({ status: 500, message: "Server error" });
};

module.exports = { notFound, errorHandler };
