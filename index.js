const http = require("http");
const mongoose = require("mongoose");
const config = require("./src/config/config");
const Logging = require("./src/utilities/logging");
const { drain } = require("./src/services/queue");
const app = require("./src/app");

const SHUTDOWN_TIMEOUT_MS = 15000;

/**
 * Built explicitly so a failure is visible. The usual cause is old duplicate
 * rows blocking a unique index: run `npm run check-data` to list them.
 */
const buildIndexes = async () => {
  for (const model of Object.values(mongoose.models)) {
    try {
      await model.createIndexes();
    } catch (err) {
      Logging.error(
        `Index build failed for ${model.modelName}: ${err.message}`,
      );
    }
  }
};

const start = async () => {
  mongoose.set("strictQuery", true);
  mongoose.set("autoIndex", false);
  await mongoose.connect(config.MONGODB_URI, {
    maxPoolSize: 50,
    serverSelectionTimeoutMS: 10000,
  });
  Logging.success("Mongo connected successfully.");
  await buildIndexes();

  const server = http.createServer(app);
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.on("error", (err) => {
    Logging.error(err);
    process.exit(1);
  });
  server.listen(config.PORT, () => {
    Logging.success(`Server is running on ${config.PORT}`);
    if (process.send) process.send("ready"); // PM2 wait_ready
  });

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    Logging.info("Shutting down");
    setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections();
    });
    await drain();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
};

// Route errors are handled in Express. This is the net for anything missed: one
// stray rejection should not take every user's connection down.
process.on("unhandledRejection", (err) => Logging.error(err));

start().catch((err) => {
  Logging.error(err);
  process.exit(1);
});
