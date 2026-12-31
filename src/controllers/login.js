const User = require("../models/usermodel");
const limits = require("../config/limits");
const { verifyIdToken } = require("../utilities/firebase_admin");
const { generateToken } = require("../utilities/token");
const { AppError } = require("../utilities/http");
const { consume } = require("../middlewares/rate_limit");
const { publicUser, friendView, getOrCreateUser } = require("../services/users");
const schemas = require("../utilities/schemas");

const oauthLogin = async (req, res) => {
  let decoded;
  try {
    decoded = await verifyIdToken(req.valid.body.token);
  } catch {
    throw new AppError(401, "Invalid OAuth token");
  }
  // Google is the only way in, even if other providers get enabled in Firebase.
  // An unverified address proves nothing about who owns the mailbox.
  const email = schemas.email.safeParse(decoded.email);
  if (
    decoded.firebase?.sign_in_provider !== "google.com" ||
    decoded.email_verified !== true ||
    !email.success
  ) {
    throw new AppError(401, "Invalid OAuth token");
  }
  const user = await getOrCreateUser(email.data);
  return res.json({
    status: 200,
    token: generateToken(user),
    registered_now: !user.verified,
    user: publicUser(user),
  });
};

const saveProfile = async (req, res, extra) => {
  const { name, country_code, number } = req.valid.body;
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { name, country_code, phone: number, ...extra } },
    { returnDocument: "after" }
  ).lean();
  if (!user) throw new AppError(401, "Unauthorized");
  return res.json({
    status: 200,
    user: publicUser(user),
    token: generateToken(user),
  });
};

const oauthRegister = (req, res) => saveProfile(req, res, { verified: true });
const updateProfile = (req, res) => saveProfile(req, res, {});

const getFriends = async (req, res) => {
  const contacts = req.valid.body.contacts.filter((c) => c !== req.user.phone);
  if (contacts.length === 0) return res.json({ status: 200, friends: [] });
  // Counted per number, so the endpoint cannot be used to walk all numbers.
  await consume("contactNumbersDaily", req.user._id, contacts.length);
  const friends = await User.find({
    phone: { $in: contacts },
    verified: true,
    _id: { $ne: req.user._id },
  })
    .select("name email country_code phone dp")
    .sort({ name: 1 })
    .limit(limits.MAX_CONTACTS)
    .lean();
  return res.json({ status: 200, friends: friends.map(friendView) });
};

const updateFcmToken = async (req, res) => {
  const { token, action } = req.valid.body;
  // A device token belongs to whoever is signed in on that device now.
  const steps = [
    {
      updateMany: {
        filter: { fcm_tokens: token },
        update: { $pull: { fcm_tokens: token } },
      },
    },
  ];
  if (action === "add") {
    const push = { $each: [token], $slice: -limits.MAX_FCM_TOKENS };
    steps.push({
      updateOne: {
        filter: { _id: req.user._id },
        update: { $push: { fcm_tokens: push } },
      },
    });
  }
  await User.bulkWrite(steps); // ordered, in one round trip
  return res.json({ status: 200, message: "FCM token updated" });
};

/** Invalidates every token of this account and stops its notifications. */
const logoutAll = async (req, res) => {
  await User.updateOne(
    { _id: req.user._id },
    { $inc: { token_version: 1 }, $set: { fcm_tokens: [] } }
  );
  return res.json({ status: 200, message: "Logged out on all devices" });
};

module.exports = {
  oauthLogin,
  oauthRegister,
  updateProfile,
  getFriends,
  updateFcmToken,
  logoutAll,
};
