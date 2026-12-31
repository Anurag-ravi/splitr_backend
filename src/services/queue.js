const Logging = require("../utilities/logging");

/**
 * Small in-process queue for work the client should not wait for (activity
 * fan-out and push). Bounded in concurrency and length. Jobs are best effort:
 * they are drained on graceful shutdown but lost if the process is killed.
 */
const CONCURRENCY = 10;
const MAX_PENDING = 2000;

const pending = [];
let running = 0;
let idleWaiters = [];

const pump = () => {
  while (running < CONCURRENCY && pending.length > 0) {
    const { name, job } = pending.shift();
    running++;
    Promise.resolve()
      .then(job)
      .catch((err) => Logging.error(`Job ${name} failed: ${err.message}`))
      .finally(() => {
        running--;
        pump();
      });
  }
  if (running === 0 && pending.length === 0) {
    idleWaiters.forEach((resolve) => resolve());
    idleWaiters = [];
  }
};

const enqueue = (name, job) => {
  if (pending.length >= MAX_PENDING) {
    Logging.error(`Queue full, dropped job ${name}`);
    return;
  }
  pending.push({ name, job });
  pump();
};

const drain = () =>
  running === 0 && pending.length === 0
    ? Promise.resolve()
    : new Promise((resolve) => idleWaiters.push(resolve));

module.exports = { enqueue, drain };
