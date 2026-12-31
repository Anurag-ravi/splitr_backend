// Runs the real app against a throwaway MongoDB on localhost. Only Firebase is
// replaced; nothing leaves the machine.
process.env.JWT_SECRET = "test-secret-test-secret-test-secret-1234";
process.env.MONGODB_URI = "mongodb://127.0.0.1:1/unused";

const http = require("http");
const { MongoMemoryServer } = require("mongodb-memory-server");

const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const pushes = [];
const state = { firebaseUser: null, pushResult: null };
stub("../src/utilities/firebase_admin", {
  verifyIdToken: async () => {
    if (!state.firebaseUser) throw new Error("bad token");
    return state.firebaseUser;
  },
  sendEach: async (messages) => {
    pushes.push(...messages);
    return {
      responses: messages.map((m) =>
        state.pushResult ? state.pushResult(m) : { success: true }
      ),
    };
  },
});
const mongoose = require("mongoose");
const { drain } = require("../src/services/queue");
const { generateToken } = require("../src/utilities/token");

let mongo, server, base;

const start = async () => {
  mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  const app = require("../src/app");
  mongoose.set("strictQuery", true);
  await mongoose.connect(mongo.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
};

const stop = async () => {
  await drain();
  server.closeAllConnections();
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
};

const request = async (method, path, { token, body, raw } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined || raw ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: token } : {}),
    },
    body: raw || (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { http: res.status, headers: res.headers, ...(await res.json()) };
};

let counter = 0;
const createUser = async (fields = {}) => {
  const n = ++counter;
  const user = await mongoose.model("User").create({
    email: `user${n}@example.com`,
    name: `User ${n}`,
    country_code: "+91",
    phone: `90000${String(n).padStart(5, "0")}`,
    verified: true,
    ...fields,
  });
  return { user, id: user._id.toString(), token: generateToken(user) };
};

/** A trip with the given people in it; `tu[i]` is person i's TripUser id. */
const createTrip = async (owner, ...others) => {
  const { data } = await request("POST", "/trip/new", {
    token: owner.token,
    body: { name: "Goa" },
  });
  for (const other of others) {
    await request("POST", "/trip/join", {
      token: other.token,
      body: { code: data.code },
    });
  }
  const rows = await mongoose.model("TripUser").find({ trip: data._id }).lean();
  const tu = [owner, ...others].map((p) =>
    rows.find((r) => r.user.toString() === p.id)._id.toString()
  );
  return { id: data._id, code: data.code, tu };
};

/** Same shape the Flutter app sends. */
const expenseBody = (trip, extra = {}) => ({
  id: "",
  trip: trip.id,
  name: "Dinner",
  amount: 100,
  category: "dining",
  split_type: "equal",
  paid_by: [{ user: trip.tu[0], amount: 100 }],
  paid_for: trip.tu.map((user) => ({ user, amount: 100 / trip.tu.length })),
  created: "2026-05-01T10:00:00.123456+05:30",
  ...extra,
});

module.exports = {
  start,
  stop,
  request,
  createUser,
  createTrip,
  expenseBody,
  drain,
  mongoose,
  pushes,
  state,
};
