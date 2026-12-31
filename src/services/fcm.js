const { sendEach } = require("../utilities/firebase_admin");
const User = require("../models/usermodel");
const Logging = require("../utilities/logging");
const { MAX_FCM_TOKENS } = require("../config/limits");

// Only codes that are about the token itself. "invalid-argument" is also returned
// for a bad payload, and treating it as dead would unsubscribe a whole trip.
const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);
const BATCH_SIZE = 500; // FCM limit per call

// Push text never contains anything a user typed (names, trip or expense titles,
// comments). It shows on a lock screen under the app's name, so free text there
// would let anyone send scam messages. The details are in the activity feed.
const PUSH_TITLES = {
  trip_create: "Your trip is ready",
  trip_name_edit: "A trip was renamed",
  member_join: "Someone joined your trip",
  member_leave: "Someone left your trip",
  member_add: "New member in a trip",
  member_remove: "A member was removed from a trip",
  expense_create: "New expense added",
  expense_update: "An expense was updated",
  expense_delete: "An expense was deleted",
  payment_create: "New payment recorded",
  payment_update: "A payment was updated",
  payment_delete: "A payment was deleted",
  expense_comment: "New comment on an expense",
  payment_comment: "New comment on a payment",
};
const DEFAULT_BODY = "Open Splittr to see the details";

// For these the subtitle is built by the server from amounts only.
const hasSafeSubtitle = (action_type) =>
  /^(expense|payment)_(create|update|delete)$/.test(action_type);

const buildMessage = (row, token) => ({
  token,
  notification: {
    title: PUSH_TITLES[row.action_type] || "New activity in a trip",
    body: (hasSafeSubtitle(row.action_type) && row.subtitle) || DEFAULT_BODY,
  },
  data: {
    activity_id: row._id.toString(),
    trip_id: row.trip.toString(),
    entity_id: row.entity_id.toString(),
    entity_type: row.entity_type,
    action_type: row.action_type,
  },
  android: { priority: "high" },
  apns: { headers: { "apns-priority": "10" } },
});

const sendActivityNotifications = async (rows) => {
  try {
    if (!rows || rows.length === 0) return;
    const rowsByUser = new Map();
    for (const row of rows) {
      const key = row.user.toString();
      if (!rowsByUser.has(key)) rowsByUser.set(key, []);
      rowsByUser.get(key).push(row);
    }
    const users = await User.find({
      _id: { $in: [...rowsByUser.keys()] },
      "fcm_tokens.0": { $exists: true },
    })
      .select("fcm_tokens")
      .lean();
    const messages = users.flatMap((u) =>
      u.fcm_tokens
        .slice(-MAX_FCM_TOKENS)
        .flatMap((token) =>
          rowsByUser.get(u._id.toString()).map((row) => buildMessage(row, token))
        )
    );

    const dead = [];
    for (let i = 0; i < messages.length; i += BATCH_SIZE) {
      const batch = messages.slice(i, i + BATCH_SIZE);
      const { responses } = await sendEach(batch);
      responses.forEach((r, j) => {
        if (r.success) return;
        const code = r.error && r.error.code;
        if (DEAD_TOKEN_CODES.has(code)) dead.push(batch[j].token);
        else Logging.warning(`FCM send error: ${code}`);
      });
    }
    if (dead.length > 0) {
      await User.updateMany(
        { fcm_tokens: { $in: dead } },
        { $pull: { fcm_tokens: { $in: dead } } }
      );
      Logging.info(`Pruned ${dead.length} dead FCM token(s)`);
    }
  } catch (err) {
    Logging.error(`FCM dispatch failed: ${err.message}`);
  }
};

module.exports = { sendActivityNotifications };
