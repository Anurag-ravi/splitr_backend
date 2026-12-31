const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getMessaging } = require("firebase-admin/messaging");
const config = require("../config/config");
const Logging = require("./logging");

const app = initializeApp({ credential: cert(config.FIREBASE_SERVICE_ACCOUNT) });

Logging.info("Firebase Admin initialized successfully.");

module.exports = {
  verifyIdToken: (token) => getAuth(app).verifyIdToken(token),
  sendEach: (messages) => getMessaging(app).sendEach(messages),
};
