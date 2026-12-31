const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const h = require("./helpers");

before(h.start);
after(h.stop);
beforeEach(async () => {
  await h.mongoose.model("RateLimit").deleteMany({});
  h.state.firebaseUser = null;
});

const google = (email, extra = {}) => {
  h.state.firebaseUser = {
    email,
    email_verified: true,
    firebase: { sign_in_provider: "google.com" },
    ...extra,
  };
  return h.request("POST", "/auth/v1/oauth-login", { body: { token: "t" } });
};

test("a new Google user is created, then completes their profile", async () => {
  const r = await google("New.Person@Gmail.com");
  assert.equal(r.status, 200);
  assert.equal(r.registered_now, true);
  assert.equal(r.user.email, "new.person@gmail.com");
  const body = { name: "New", country_code: "+91", number: "9123456780" };
  assert.equal((await h.request("POST", "/auth/oauth-register", { token: r.token, body })).status, 200);
  const again = await google("new.person@gmail.com");
  assert.equal(again.registered_now, false);
  assert.equal(again.user._id, r.user._id);
});

test("parallel first logins create one account", async () => {
  const all = await Promise.all(Array.from({ length: 5 }, () => google("race@gmail.com")));
  assert.equal(new Set(all.map((r) => r.user._id)).size, 1);
});

test("someone added to a trip by email gets that account when they sign in", async () => {
  const owner = await h.createUser();
  const trip = await h.createTrip(owner);
  await h.request("POST", `/trip/${trip.id}/add-new`, { token: owner.token, body: { name: "Ravi", email: "Ravi@gmail.com" } });
  const { token, registered_now } = await google("ravi@gmail.com");
  assert.equal(registered_now, true);
  assert.equal((await h.request("GET", "/trip/", { token })).data[0]._id, trip.id);
});

test("old mixed-case accounts are found, not duplicated", async () => {
  const old = await h.createUser({ email: "Old.User@Gmail.com" });
  assert.equal((await google("old.user@gmail.com")).user._id, old.id);
});

test("OTP login is gone", async () => {
  for (const path of ["/auth/otp-login", "/auth/otp-verify"]) {
    const r = await h.request("POST", path, { body: { email: "a@gmail.com", otp: "123456", hash: "a".repeat(64) } });
    assert.equal(r.http, 404);
  }
});

test("the /auth/token backdoor is gone", async () => {
  assert.equal((await h.request("GET", "/auth/token")).http, 404);
});

test("only verified Google sign-ins are accepted, on both paths", async () => {
  await h.createUser({ email: "fb@gmail.com" });
  const good = { email: "fb@gmail.com", email_verified: true, firebase: { sign_in_provider: "google.com" } };
  const cases = [
    [null, 401],
    [{ ...good, email_verified: false }, 401],
    [{ ...good, email: undefined }, 401],
    [{ ...good, firebase: { sign_in_provider: "password" } }, 401],
    [{ ...good, firebase: undefined }, 401],
    [good, 200],
  ];
  for (const path of ["/auth/oauth-login", "/auth/v1/oauth-login"]) {
    for (const [user, status] of cases) {
      h.state.firebaseUser = user;
      assert.equal((await h.request("POST", path, { body: { token: "t" } })).status, status);
    }
  }
});

test("app tokens cannot be exchanged through oauth-login", async () => {
  const { token } = await h.createUser();
  const r = await h.request("POST", "/auth/oauth-login", { body: { token } });
  assert.equal(r.status, 401);
});

test("bad tokens get HTTP 200 with body status 401, which logs the app out", async () => {
  const { user } = await h.createUser();
  const secret = process.env.JWT_SECRET;
  const claims = { subject: user._id.toString(), issuer: "splittr", audience: "splittr-app" };
  const bad = [
    undefined,
    "garbage",
    jwt.sign({ email: user.email }, secret), // old format
    jwt.sign({ tv: 0 }, "x".repeat(40), claims),
    jwt.sign({ tv: 0 }, secret, { ...claims, expiresIn: -1 }),
    jwt.sign({ tv: 0 }, "", { ...claims, algorithm: "none" }),
  ];
  for (const token of bad) {
    const r = await h.request("GET", "/trip/", { token });
    assert.deepEqual([r.http, r.status], [200, 401]);
  }
  const good = jwt.sign({ tv: 0 }, secret, claims);
  assert.equal((await h.request("GET", "/trip/", { token: `Bearer ${good}` })).status, 200);
});

test("logout-all revokes tokens; old tokens are renewed for active users", async () => {
  const { user, token } = await h.createUser();
  assert.equal((await h.request("GET", "/trip/", { token })).token, undefined);
  const iat = Math.floor(Date.now() / 1000) - 8 * 86400;
  const old = jwt.sign({ tv: 0, iat }, process.env.JWT_SECRET, {
    subject: user._id.toString(), issuer: "splittr", audience: "splittr-app", expiresIn: "30d",
  });
  const renewed = (await h.request("GET", "/trip/", { token: old })).token;
  assert.ok(renewed);
  await h.request("POST", "/auth/logout-all", { token });
  for (const t of [token, old, renewed]) {
    assert.equal((await h.request("GET", "/trip/", { token: t })).status, 401);
  }
});

test("profile update works and cannot set other fields", async () => {
  const { id, token } = await h.createUser({ verified: false });
  const body = {
    name: "Asha", country_code: "+91", number: "9876543210",
    email: "victim@gmail.com", token_version: 9,
  };
  const r = await h.request("POST", "/auth/oauth-register", { token, body });
  assert.equal(r.status, 200);
  assert.equal(r.user.verified, true);
  const saved = await h.mongoose.model("User").findById(id).lean();
  assert.notEqual(saved.email, "victim@gmail.com");
  assert.equal(saved.token_version, 0);
});

test("get-friends returns string fields and no sensitive data", async () => {
  const me = await h.createUser();
  const friend = await h.createUser({ fcm_tokens: ["secret-token"] });
  await h.createUser({ phone: undefined });
  const r = await h.request("POST", "/auth/get-friends", {
    token: me.token,
    body: { contacts: [friend.user.phone, null, { a: 1 }, "junk", me.user.phone] },
  });
  assert.equal(r.friends.length, 1);
  const [f] = r.friends;
  assert.deepEqual(Object.keys(f).sort(), ["_id", "country_code", "dp", "email", "name", "phone", "upi_id"]);
  assert.ok(Object.values(f).every((v) => typeof v === "string"));
  assert.equal(f.upi_id, "");
  assert.match(f.email, /^u\*\*\*@example\.com$/);
  const nulls = await h.request("POST", "/auth/get-friends", { token: me.token, body: { contacts: [null] } });
  assert.deepEqual(nulls.friends, []);
  // Own number missing from contacts used to drop the last friend
  const only = await h.request("POST", "/auth/get-friends", { token: me.token, body: { contacts: [friend.user.phone] } });
  assert.equal(only.friends.length, 1);
});

test("number lookups have a daily budget", async () => {
  const me = await h.createUser();
  const contacts = Array.from({ length: 5000 }, (_, i) => String(8000000000 + i));
  let last;
  for (let i = 0; i < 11; i++) {
    last = await h.request("POST", "/auth/get-friends", { token: me.token, body: { contacts } });
  }
  assert.equal(last.status, 429);
});

test("a device token moves to the latest user and the list is capped", async () => {
  const [a, b] = [await h.createUser(), await h.createUser()];
  const set = (u, token, action = "add") =>
    h.request("POST", "/auth/fcm-token", { token: u.token, body: { token, action } });
  await set(a, "device");
  await set(b, "device");
  const tokens = async (u) => (await h.mongoose.model("User").findById(u.id).lean()).fcm_tokens;
  assert.deepEqual(await tokens(a), []);
  assert.deepEqual(await tokens(b), ["device"]);
  for (let i = 0; i < 12; i++) await set(a, `t${i}`);
  assert.equal((await tokens(a)).length, 4);
  await set(b, "device", "remove");
  assert.deepEqual(await tokens(b), []);
});
