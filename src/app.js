const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const helmet = require("helmet");
const config = require("./config/config");
const Logging = require("./utilities/logging");
const schemas = require("./utilities/schemas");
const { asyncHandler } = require("./utilities/http");
const { rejectUnsafeKeys, validate } = require("./middlewares/validate");
const { limitByUser } = require("./middlewares/rate_limit");
const { authMiddleware } = require("./middlewares/auth");
const { notFound, errorHandler } = require("./middlewares/error");
const { createLog } = require("./controllers/log");

const app = express();
// No "trust proxy": nothing here depends on the client IP. Limits are per
// account; per-IP limits belong to the proxy in front (Cloudflare).
app.set("query parser", "simple");
// The app never sends If-None-Match, so hashing every response was wasted CPU.
app.disable("etag");

app.use((req, res, next) => {
  const start = Date.now();
  // Path only: query strings can carry personal data
  const path = req.path;
  res.on("finish", () => {
    const status = res.locals.appStatus || res.statusCode;
    Logging.info(`${req.method} ${path} - ${status} (${Date.now() - start}ms)`);
  });
  next();
});

app.use(helmet());
// Native apps do not use CORS. Only the web origins listed in CORS_ORIGINS may.
app.use(cors({ origin: config.CORS_ORIGINS }));

app.get("/", (req, res) => res.json({ hello: "world" }));
app.get("/healthz", (req, res) => {
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ status: ready ? 200 : 503 });
});

app.use(express.json({ limit: "100kb" }));
app.use(rejectUnsafeKeys);

app.post(
  "/log",
  authMiddleware,
  validate({ body: schemas.log }),
  limitByUser("logUser"),
  asyncHandler(createLog)
);
app.use("/auth", require("./routes/login"));
app.use("/trip", require("./routes/trip"));
app.use("/expense", require("./routes/expense"));
app.use("/payment", require("./routes/payment"));
app.use("/comment", require("./routes/comment"));
app.use("/activity", require("./routes/activity"));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
