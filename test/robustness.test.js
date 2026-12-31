const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let me, friend, trip;
const crashes = [];
process.on("unhandledRejection", (e) => crashes.push(e));

before(async () => {
  await h.start();
  [me, friend] = [await h.createUser(), await h.createUser()];
  trip = await h.createTrip(me, friend);
});
after(async () => {
  await h.stop();
  assert.deepEqual(crashes, []);
});
const addExpense = (extra) =>
  h.request("POST", "/expense/new", { token: me.token, body: h.expenseBody(trip, extra) });

test("junk input to every route never causes a 500 or a crash", async () => {
  const id = "a".repeat(24);
  const routes = [
    ["POST", "/log"], ["POST", "/auth/oauth-login"],
    ["POST", "/auth/oauth-register"], ["POST", "/auth/update-profile"],
    ["POST", "/auth/get-friends"], ["POST", "/auth/fcm-token"], ["POST", "/trip/new"],
    ["POST", "/trip/join"], ["GET", "/trip/bad"], ["GET", `/trip/${id}`], ["GET", "/trip/bad/leave"],
    ["POST", `/trip/${trip.id}/add`], ["POST", `/trip/${trip.id}/add-many`], ["POST", `/trip/${trip.id}/leave-many`],
    ["POST", `/trip/${trip.id}/add-new`], ["POST", `/trip/${trip.id}/edit`], ["DELETE", "/trip/bad"],
    ["POST", "/expense/new"], ["POST", "/expense/update"], ["DELETE", "/expense/bad"], ["DELETE", `/expense/${id}`],
    ["POST", "/payment/new"], ["POST", "/payment/bad"], ["POST", `/payment/${id}`], ["DELETE", "/payment/bad"],
    ["GET", "/comment/x/y"], ["GET", `/comment/expense/${id}`], ["POST", "/comment/new"], ["DELETE", "/comment/bad"],
    ["GET", "/activity?limit=1e9"], ["GET", "/activity?offset=-1"], ["GET", "/activity?limit=abc"],
    ["POST", "/activity/bad/read"],
  ];
  const op = { $ne: null };
  const bodies = [
    undefined, {}, [], null, "text",
    { message: "x", category: "nope", user: {}, token: op, email: op, otp: op, hash: op, code: op, contacts: "x",
      users: "x", user_id: op, name: op, trip: op, trip_id: op, by: op, to: op, id: op, amount: "NaN" },
    { message: 1, token: 1, email: 1, code: 1, contacts: [[]], users: [op], name: [], amount: -1, title: {} },
  ];
  for (const [method, path] of routes) {
    for (const body of method === "GET" ? [undefined] : bodies) {
      const r = await h.request(method, path, { token: me.token, body });
      assert.ok(r.http < 500 && r.status !== 200, `${method} ${path} ${JSON.stringify(body)} -> ${r.http}/${r.status}`);
    }
  }
});

test("operators in a query string are inert", async () => {
  const r = await h.request("GET", "/activity?limit[$gt]=1", { token: me.token });
  assert.equal(r.pagination.limit, 20);
});

test("exploit: joining with an operator instead of a code", async () => {
  const r = await h.request("POST", "/trip/join", { token: (await h.createUser()).token, body: { code: { $ne: null } } });
  assert.equal(r.status, 400);
});

test("malformed, oversized, deeply nested and prototype JSON is refused", async () => {
  const post = (raw) => h.request("POST", "/log", { raw });
  assert.equal((await post("{bad")).http, 400);
  assert.equal((await post(JSON.stringify({ message: "x".repeat(200000) }))).http, 413);
  assert.equal((await post(`{"message":${"[".repeat(20000)}${"]".repeat(20000)}}`)).status, 400);
  assert.equal((await post('{"message":"x","__proto__":{"a":1}}')).status, 400);
});

test("/log needs a login, is truncated and limited per user; feedback does not expire", async () => {
  const limits = require("../src/config/limits");
  const [a, b] = [await h.createUser(), await h.createUser()];
  const log = (body, user) => h.request("POST", "/log", { body, token: user && user.token });
  assert.equal((await log({ message: "x" })).status, 401);
  assert.equal((await log({ message: "y".repeat(5000), user: "", category: "log" }, a)).status, 200);
  await log({ message: "nice", user: "A", category: "feedback" }, a);
  const rows = await h.mongoose.model("Log").find().lean();
  assert.equal(rows.find((r) => r.category === "log").message.length, 2000);
  assert.ok(rows.find((r) => r.category === "log").expires_at);
  assert.equal(rows.find((r) => r.category === "feedback").expires_at, undefined);
  let last;
  for (let i = 0; i < limits.RATE.logUser.points; i++) last = await log({ message: "x" }, a);
  assert.equal(last.status, 429);
  assert.equal((await log({ message: "x" }, b)).status, 200);
});

test("splits produced by the app are accepted", async () => {
  const [a, b] = trip.tu;
  const good = [
    { amount: 0.01, paid_by: [{ user: a, amount: 0.01 }], paid_for: [{ user: a, amount: 0.01 }, { user: b, amount: 0 }] },
    { amount: 100.01, paid_by: [{ user: a, amount: 100.01 }], paid_for: [{ user: a, amount: 50.01 }, { user: b, amount: 50 }] },
    { split_type: "shares", paid_for: [{ user: a, amount: 33.34, share_or_percent: 1 }, { user: b, amount: 66.66, share_or_percent: 2 }] },
    { split_type: "unequal", paid_for: [{ user: a, amount: 99.5 }, { user: b, amount: 0.5 }] },
    { split_type: "percent", paid_for: [{ user: a, amount: 25, share_or_percent: 25 }, { user: b, amount: 75, share_or_percent: 75 }] },
    { paid_by: [{ user: a, amount: 60 }, { user: b, amount: 40 }] },
  ];
  for (const extra of good) {
    const r = await addExpense(extra);
    assert.equal(r.status, 200, `${JSON.stringify(extra)}: ${r.message}`);
    assert.equal(typeof r.data.amount, "number");
    assert.equal(typeof r.data.paid_for[0].amount, "number");
    assert.equal(r.data.created, "2026-05-01T04:30:00.123Z");
  }
});

test("dishonest amounts and splits are refused", async () => {
  const [a, b] = trip.tu;
  const stranger = await h.createTrip(await h.createUser());
  const bad = [
    { amount: -100 }, { amount: 0 }, { amount: "100" }, { amount: 1e12 },
    { paid_by: [{ user: a, amount: 90 }] }, { paid_by: [{ user: a, amount: 99.99 }] },
    { paid_for: [{ user: b, amount: 500 }] },
    { split_type: "unequal", paid_for: [{ user: a, amount: -100 }, { user: b, amount: 200 }] },
    { paid_for: [{ user: a, amount: 1 }, { user: b, amount: 99 }] },
    { split_type: "shares", paid_for: [{ user: a, amount: 1, share_or_percent: 1 }, { user: b, amount: 99, share_or_percent: 1 }] },
    { split_type: "shares", paid_for: [{ user: a, amount: 50 }, { user: b, amount: 50 }] },
    { split_type: "percent", paid_for: [{ user: a, amount: 50, share_or_percent: 10 }, { user: b, amount: 50, share_or_percent: 10 }] },
    { split_type: "unequal", paid_for: [{ user: b, amount: 50 }, { user: b, amount: 50 }] },
    { paid_for: [{ user: a, amount: 50 }, { user: stranger.tu[0], amount: 50 }] },
    { created: "not a date" }, { category: "nope" }, { name: "x".repeat(300) },
  ];
  for (const extra of bad) {
    assert.equal((await addExpense(extra)).status, 400, JSON.stringify(extra));
  }
  const pay = (body) => h.request("POST", "/payment/new", { token: me.token, body: { trip_id: trip.id, by: a, to: b, amount: 5, ...body } });
  for (const body of [{ amount: -5 }, { to: a }, { to: stranger.tu[0] }]) {
    assert.equal((await pay(body)).status, 400);
  }
});

test("someone who left stays in old expenses but cannot be added to new ones", async () => {
  const [x, y] = [await h.createUser(), await h.createUser()];
  const t = await h.createTrip(x, y);
  const e = (await h.request("POST", "/expense/new", { token: x.token, body: h.expenseBody(t) })).data;
  await h.request("POST", "/payment/new", { token: y.token, body: { trip_id: t.id, by: t.tu[1], to: t.tu[0], amount: 50 } });
  assert.equal((await h.request("POST", `/trip/${t.id}/leave`, { token: y.token })).status, 200);
  assert.equal((await h.request("POST", "/expense/update", { token: x.token, body: h.expenseBody(t, { id: e._id, name: "Edited" }) })).status, 200);
  assert.equal((await h.request("POST", "/expense/new", { token: x.token, body: h.expenseBody(t) })).status, 400);
});

test("trip responses have every field the app parses", async () => {
  const check = (t) => {
    for (const k of ["_id", "code", "name", "created", "currency", "created_by"]) assert.equal(typeof t[k], "string", k);
    for (const u of t.users) {
      for (const k of ["_id", "trip", "user", "name", "dp"]) assert.equal(typeof u[k], "string", k);
      assert.equal(typeof u.involved, "boolean");
    }
    assert.ok(t.expenses.length > 0);
    assert.equal(typeof t.expenses[0].amount, "number");
    assert.ok(Array.isArray(t.payments));
  };
  check((await h.request("GET", `/trip/${trip.id}`, { token: me.token })).data);
  const list = await h.request("GET", "/trip/", { token: me.token });
  check(list.data[0]);
  assert.equal(typeof list.data[0].unread_activity_count, "number");
  const light = await h.request("GET", "/trip/?view=summary&limit=1", { token: me.token });
  assert.equal(light.data.length, 1);
  assert.equal(light.data[0].expenses, undefined);
});

test("data written by the old version still loads", async () => {
  // Old trips carry expenses / payments id arrays in the raw document
  await h.mongoose.connection.collection("trips").updateOne(
    { _id: new h.mongoose.Types.ObjectId(trip.id) },
    { $set: { expenses: [new h.mongoose.Types.ObjectId()], payments: [] } }
  );
  const r = await h.request("GET", `/trip/${trip.id}`, { token: me.token });
  assert.ok(r.data.expenses.length > 1 && r.data.expenses[0].name);
  assert.equal((await h.request("POST", `/trip/${trip.id}/edit`, { token: me.token, body: { name: "Goa" } })).status, 200);
});

test("concurrent joins and writes lose nothing and duplicate nothing", async () => {
  const [x, y] = [await h.createUser(), await h.createUser()];
  const t = await h.createTrip(x);
  const joins = await Promise.all(
    Array.from({ length: 8 }, () => h.request("POST", "/trip/join", { token: y.token, body: { code: t.code } }))
  );
  assert.equal(joins.filter((r) => r.status === 200).length, 1);
  assert.equal(await h.mongoose.model("TripUser").countDocuments({ trip: t.id, user: y.id }), 1);
  const made = await Promise.all(
    Array.from({ length: 30 }, () => h.request("POST", "/expense/new", { token: x.token, body: h.expenseBody(t) }))
  );
  assert.ok(made.every((r) => r.status === 200));
  const removed = await Promise.all(
    made.slice(0, 15).map((r) => h.request("DELETE", `/expense/${r.data._id}`, { token: x.token }))
  );
  assert.ok(removed.every((r) => r.status === 200));
  assert.equal((await h.request("GET", `/trip/${t.id}`, { token: x.token })).data.expenses.length, 15);
});

test("adding people: bulk, by email, and the name used for new accounts", async () => {
  const [x, y] = [await h.createUser(), await h.createUser()];
  const t = await h.createTrip(x);
  const many = await h.request("POST", `/trip/${t.id}/add-many`, { token: x.token, body: { users: [y.id, y.id, "b".repeat(24)] } });
  assert.equal(many.data.length, 2);
  const added = await h.request("POST", `/trip/${t.id}/add-new`, { token: x.token, body: { name: "Ravi", email: "Ravi@New.com" } });
  assert.ok(added.data.some((u) => u.name === "Ravi"));
  const again = await h.request("POST", `/trip/${t.id}/add-new`, { token: x.token, body: { name: "Ravi", email: "ravi@new.com" } });
  assert.equal(again.status, 400);
  const tooMany = Array.from({ length: 51 }, (_, i) => i.toString(16).padStart(24, "0"));
  assert.equal((await h.request("POST", `/trip/${t.id}/add-many`, { token: x.token, body: { users: tooMany } })).status, 400);
});

test("activity and push reach members; a bad payload does not drop tokens", async () => {
  const [x, y] = [await h.createUser(), await h.createUser({ fcm_tokens: ["alive", "gone"] })];
  const t = await h.createTrip(x, y);
  await h.drain();
  h.pushes.length = 0;
  h.state.pushResult = (m) => ({
    success: false,
    error: { code: m.token === "gone" ? "messaging/registration-token-not-registered" : "messaging/invalid-argument" },
  });
  await h.request("POST", "/expense/new", { token: x.token, body: h.expenseBody(t) });
  await h.drain();
  h.state.pushResult = null;
  assert.equal(h.pushes.length, 2);
  assert.match(h.pushes[0].notification.body, /You owe ₹50/);
  assert.deepEqual((await h.mongoose.model("User").findById(y.id).lean()).fcm_tokens, ["alive"]);
  const feed = await h.request("GET", "/activity?offset=0&limit=5", { token: y.token });
  assert.match(feed.data[0].title, /added "Dinner" in "Goa"/);
  assert.equal(feed.pagination.limit, 5);
});

test("bulk add and remove tell everyone, once per person", async () => {
  const people = await Promise.all([0, 1, 2, 3].map(() => h.createUser()));
  const [boss, stays, ...others] = people;
  const t = await h.createTrip(boss, stays);
  await h.drain();
  const titles = async (u, action_type) => {
    await h.drain();
    const rows = await h.mongoose.model("Activity").find({ user: u.id, action_type }).lean();
    assert.ok(rows.every((r) => r.read === false && r.created_at instanceof Date && r.entity_id.toString() === t.id));
    return rows.map((r) => r.title).sort();
  };
  const body = { users: others.map((o) => o.id) };
  await h.request("POST", `/trip/${t.id}/add-many`, { token: boss.token, body });
  assert.equal((await titles(stays, "member_add")).length, 2);
  assert.ok((await titles(others[0], "member_add")).includes("You were added to Goa by " + boss.user.name));
  const removed = await h.request("POST", `/trip/${t.id}/leave-many`, { token: boss.token, body });
  assert.equal(removed.data.filter((m) => m.involved).length, 2);
  assert.equal((await titles(stays, "member_remove")).length, 2);
  // Removed people hear about themselves only
  assert.deepEqual(await titles(others[0], "member_remove"), ["You were removed from Goa by " + boss.user.name]);
});

test("unread count is capped, and the activity total is right on every page", async () => {
  const u = await h.createUser();
  const t = await h.createTrip(u);
  await h.drain();
  const Activity = h.mongoose.model("Activity");
  const [first] = await Activity.find({ user: u.id }).lean();
  await Activity.insertMany(Array.from({ length: 149 }, () => ({ ...first, _id: undefined })));
  const trips = await h.request("GET", "/trip/", { token: u.token });
  assert.equal(trips.data.find((x) => x._id === t.id).unread_activity_count, 100);
  for (const [offset, size] of [[0, 20], [140, 10], [150, 0], [500, 0]]) {
    const page = await h.request("GET", `/activity?offset=${offset}&limit=20`, { token: u.token });
    assert.deepEqual([page.data.length, page.pagination.total], [size, 150]);
  }
});

test("the daily write budget stops changes before they happen", async () => {
  const limits = require("../src/config/limits");
  const old = limits.ACTIVITY_ROWS_PER_USER_PER_DAY;
  const [u, v] = [await h.createUser(), await h.createUser()];
  const t = await h.createTrip(u, v);
  limits.ACTIVITY_ROWS_PER_USER_PER_DAY = 10; // five changes in a trip of two
  const add = () => h.request("POST", "/expense/new", { token: u.token, body: h.expenseBody(t) });
  const made = [];
  for (let i = 0; i < 7; i++) made.push(await add());
  const del = await h.request("DELETE", `/expense/${made[0].data._id}`, { token: u.token });
  const read = await h.request("GET", `/trip/${t.id}`, { token: u.token });
  limits.ACTIVITY_ROWS_PER_USER_PER_DAY = old;
  assert.deepEqual(made.map((r) => r.status), [200, 200, 200, 200, 200, 429, 429]);
  assert.equal(del.status, 429);
  assert.equal(read.data.expenses.length, 5);
});

test("logs have a daily total across all users", async () => {
  const limits = require("../src/config/limits");
  const old = limits.RATE.logAll;
  limits.RATE.logAll = { points: 0, windowMs: old.windowMs };
  const r = await h.request("POST", "/log", { body: { message: "x" }, token: (await h.createUser()).token });
  limits.RATE.logAll = old;
  assert.equal(r.status, 429);
});

test("size caps hold", async () => {
  const limits = require("../src/config/limits");
  const old = limits.MAX_EXPENSES_PER_TRIP;
  const u = await h.createUser();
  const t = await h.createTrip(u);
  limits.MAX_EXPENSES_PER_TRIP = 30;
  const results = [];
  for (let i = 0; i < 35; i++) {
    results.push((await h.request("POST", "/expense/new", { token: u.token, body: h.expenseBody(t) })).status);
  }
  limits.MAX_EXPENSES_PER_TRIP = old;
  assert.equal(results.filter((s) => s === 200).length, 30);
});

test("push text never contains what a user typed", async () => {
  const SCAM = "WIN-CASH evil.example";
  const x = await h.createUser({ name: SCAM });
  const y = await h.createUser({ fcm_tokens: ["push-y"] });
  const t = await h.createTrip(x, y);
  await h.drain();
  h.pushes.length = 0;
  const post = (path, body) => h.request("POST", path, { token: x.token, body });
  await post(`/trip/${t.id}/edit`, { name: SCAM });
  const e = await post("/expense/new", h.expenseBody(t, { name: SCAM }));
  await post("/expense/update", h.expenseBody(t, { id: e.data._id, name: SCAM }));
  await post("/comment/new", { entity_type: "expense", entity_id: e.data._id, trip: t.id, title: SCAM, body: SCAM });
  const p = await post("/payment/new", { trip_id: t.id, by: t.tu[0], to: t.tu[1], amount: 5 });
  await post("/comment/new", { entity_type: "payment", entity_id: p.data._id, trip: t.id, title: SCAM });
  await h.request("DELETE", `/expense/${e.data._id}`, { token: x.token });
  await h.drain();
  assert.equal(h.pushes.length, 7);
  assert.ok(!/WIN-CASH|evil/.test(JSON.stringify(h.pushes)));
});

test("a trip someone else added you to is silent until you use it", async () => {
  const stranger = await h.createUser();
  const you = await h.createUser({ fcm_tokens: ["push-you"] });
  const t = await h.createTrip(stranger);
  const TripUser = h.mongoose.model("TripUser");
  const add = async (path, body) => {
    await h.request("POST", `/trip/${t.id}/${path}`, { token: stranger.token, body });
    await h.drain();
  };
  const spend = async () => {
    await h.request("POST", "/expense/new", { token: stranger.token, body: h.expenseBody({ id: t.id, tu: t.tu }) });
    await h.drain();
  };
  h.pushes.length = 0;
  await add("add-many", { users: [you.id] });
  assert.equal(h.pushes.length, 1);
  await spend();
  assert.equal(h.pushes.length, 1);
  assert.equal((await h.request("GET", `/trip/${t.id}`, { token: you.token })).status, 200);
  await spend();
  assert.equal(h.pushes.length, 2);
  // Being added back after leaving is silent again
  await h.request("POST", `/trip/${t.id}/leave`, { token: you.token });
  await add("add-new", { name: "You", email: you.user.email });
  assert.equal((await TripUser.findOne({ trip: t.id, user: you.id }).lean()).muted, true);
  const before = h.pushes.length;
  await spend();
  assert.equal(h.pushes.length, before);
  // Making a change counts as using the trip
  await h.request("POST", `/trip/${t.id}/edit`, { token: you.token, body: { name: "Ours" } });
  await h.drain();
  const active = h.pushes.length;
  await spend();
  assert.equal(h.pushes.length, active + 1);
});

test("CORS is closed by default and security headers are set", async () => {
  const r = await h.request("GET", "/");
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  assert.equal(r.headers.get("x-powered-by"), null);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});
