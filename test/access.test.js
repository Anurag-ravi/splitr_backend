const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");

let owner, member, outsider, trip, otherTrip, expense, payment, comment;

before(async () => {
  await h.start();
  [owner, member, outsider] = [await h.createUser(), await h.createUser(), await h.createUser()];
  trip = await h.createTrip(owner, member);
  otherTrip = await h.createTrip(outsider);
  expense = (await h.request("POST", "/expense/new", { token: owner.token, body: h.expenseBody(trip) })).data;
  payment = (await h.request("POST", "/payment/new", {
    token: member.token,
    body: { trip_id: trip.id, by: trip.tu[1], to: trip.tu[0], amount: 10 },
  })).data;
  comment = (await h.request("POST", "/comment/new", {
    token: member.token,
    body: { entity_type: "expense", entity_id: expense._id, trip: trip.id, title: "hi" },
  })).data;
  assert.ok(expense._id && payment._id && comment._id);
});
after(h.stop);

const attempts = () => {
  const id = trip.id;
  return [
    ["GET", `/trip/${id}`],
    ["GET", `/trip/${id}/leave`],
    ["POST", `/trip/${id}/leave`],
    ["POST", `/trip/${id}/edit`, { name: "pwned" }],
    ["POST", `/trip/${id}/add`, { user_id: outsider.id }],
    ["POST", `/trip/${id}/add-many`, { users: [outsider.id] }],
    ["POST", `/trip/${id}/add-new`, { name: "x", email: outsider.user.email }],
    ["POST", `/trip/${id}/leave-many`, { users: [member.id] }],
    ["DELETE", `/trip/${id}`],
    ["POST", "/expense/new", h.expenseBody(trip)],
    ["POST", "/expense/update", h.expenseBody(trip, { id: expense._id })],
    // Own trip id with someone else's expense id
    ["POST", "/expense/update", h.expenseBody(otherTrip, { id: expense._id })],
    ["DELETE", `/expense/${expense._id}`],
    ["POST", "/payment/new", { trip_id: id, by: trip.tu[0], to: trip.tu[1], amount: 5 }],
    ["POST", `/payment/${payment._id}`, { amount: 1 }],
    ["DELETE", `/payment/${payment._id}`],
    ["GET", `/comment/expense/${expense._id}`],
    ["GET", `/comment/payment/${payment._id}`],
    ["POST", "/comment/new", { entity_type: "expense", entity_id: expense._id, trip: id, title: "x" }],
    // Own trip id with someone else's expense, which used to leak its name
    ["POST", "/comment/new", { entity_type: "expense", entity_id: expense._id, trip: otherTrip.id, title: "x" }],
    ["DELETE", `/comment/${comment._id}`],
  ];
};

const snapshot = async () => {
  await h.drain();
  const names = ["Trip", "TripUser", "Expense", "Payment", "Comment", "Activity", "User"];
  return JSON.stringify(
    await Promise.all(names.map((n) => h.mongoose.model(n).find().sort({ _id: 1 }).lean()))
  );
};

test("an outsider can neither read nor change anything in a trip", async () => {
  const before = await snapshot();
  for (const [method, path, body] of attempts()) {
    const r = await h.request(method, path, { token: outsider.token, body });
    assert.ok([400, 403].includes(r.status), `${method} ${path} -> ${r.status}`);
    assert.equal(r.data, undefined);
  }
  assert.equal(await snapshot(), before);
});

test("every trip route needs a token", async () => {
  for (const [method, path, body] of [...attempts(), ["GET", "/activity"], ["POST", "/auth/get-friends", { contacts: [] }]]) {
    const r = await h.request(method, path, { body });
    assert.equal(r.status, 401, `${method} ${path}`);
  }
});

test("members only delete their own comments; system ones stay", async () => {
  const del = (u, id) => h.request("DELETE", `/comment/${id}`, { token: u.token });
  assert.equal((await del(owner, comment._id)).status, 403);
  await h.request("POST", "/expense/update", { token: owner.token, body: h.expenseBody(trip, { id: expense._id, name: "Lunch" }) });
  const list = await h.request("GET", `/comment/expense/${expense._id}`, { token: owner.token });
  const system = list.data.find((c) => c.type === "system");
  assert.equal(system.diff.before.name, "Dinner");
  assert.equal(system.diff.after.name, "Lunch");
  assert.equal((await del(owner, system._id)).status, 403);
  assert.equal((await del(member, comment._id)).status, 200);
});

test("activities are private to their recipient", async () => {
  await h.drain();
  const mine = await h.request("GET", "/activity", { token: owner.token });
  const id = mine.data[0].id;
  assert.equal((await h.request("POST", `/activity/${id}/read`, { token: outsider.token })).status, 400);
  assert.equal((await h.request("POST", `/activity/${id}/read`, { token: owner.token })).status, 200);
});

test("only the creator removes people or deletes; removed people are locked out", async () => {
  const [boss, a, b] = [await h.createUser(), await h.createUser(), await h.createUser()];
  const t = await h.createTrip(boss, a, b);
  const kick = (by, users) => h.request("POST", `/trip/${t.id}/leave-many`, { token: by.token, body: { users } });
  assert.equal((await kick(a, [boss.id])).status, 403);
  assert.equal((await h.request("DELETE", `/trip/${t.id}`, { token: a.token })).status, 403);
  assert.equal((await kick(boss, [a.id])).status, 200);

  assert.equal((await h.request("GET", `/trip/${t.id}`, { token: a.token })).status, 403);
  assert.equal((await h.request("POST", "/expense/new", { token: a.token, body: h.expenseBody(t) })).status, 403);
  // The old join code no longer works; a member can still bring them back
  assert.equal((await h.request("POST", "/trip/join", { token: a.token, body: { code: t.code } })).status, 400);
  assert.equal((await h.request("POST", `/trip/${t.id}/add`, { token: b.token, body: { user_id: a.id } })).status, 200);

  // With the creator gone, members can manage the trip
  assert.equal((await h.request("GET", `/trip/${t.id}/leave`, { token: boss.token })).status, 200);
  assert.equal((await kick(b, [a.id])).status, 200);
});

test("nobody leaves, is removed, or deletes the trip with open balances", async () => {
  const [boss, a] = [await h.createUser(), await h.createUser()];
  const t = await h.createTrip(boss, a);
  await h.request("POST", "/expense/new", { token: boss.token, body: h.expenseBody(t) });
  assert.equal((await h.request("GET", `/trip/${t.id}/leave`, { token: a.token })).status, 400);
  assert.equal((await h.request("POST", `/trip/${t.id}/leave-many`, { token: boss.token, body: { users: [a.id] } })).status, 400);
  assert.equal((await h.request("DELETE", `/trip/${t.id}`, { token: boss.token })).status, 400);
  await h.request("POST", "/payment/new", { token: a.token, body: { trip_id: t.id, by: t.tu[1], to: t.tu[0], amount: 50 } });
  assert.equal((await h.request("GET", `/trip/${t.id}/leave`, { token: a.token })).status, 200);
  await h.drain();
  assert.equal((await h.request("DELETE", `/trip/${t.id}`, { token: boss.token })).status, 200);
  for (const name of ["Expense", "Payment", "Comment", "Activity", "TripUser"]) {
    assert.equal(await h.mongoose.model(name).countDocuments({ trip: t.id }), 0, name);
  }
});
