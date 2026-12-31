const User = require("../models/usermodel");

/** The only user fields that may leave the server, and only to that user. */
const publicUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  country_code: user.country_code,
  phone: user.phone,
  // No longer stored. Older app builds crash if the field is missing.
  upi_id: "",
  dp: user.dp,
  verified: user.verified,
});

const maskEmail = (email) => {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, 1)}***${email.slice(at)}`;
};

/**
 * What a contact match reveals. The app needs every field to be a string;
 * `upi_id` is no longer stored and stays empty for older app builds.
 */
const friendView = (user) => ({
  _id: user._id,
  name: user.name || "",
  email: maskEmail(user.email),
  country_code: user.country_code || "",
  phone: user.phone || "",
  upi_id: "",
  dp: user.dp || "1",
});

/** Finds an account by email, including old accounts stored in mixed case. */
const findUserByEmail = async (email) => {
  const matches = await User.find({ email })
    .collation({ locale: "en", strength: 2 })
    .select("-trips -fcm_tokens")
    .sort({ _id: 1 })
    .limit(10)
    .lean();
  const same = matches.filter((u) => u.email.toLowerCase() === email);
  return same.find((u) => u.email === email) || same[0] || null;
};

const getOrCreateUser = async (email, fields = {}) => {
  const existing = await findUserByEmail(email);
  if (existing) return existing;
  try {
    return (await User.create({ ...fields, email })).toObject();
  } catch (err) {
    if (err.code !== 11000) throw err; // created by a parallel request
    return findUserByEmail(email);
  }
};

module.exports = { publicUser, friendView, findUserByEmail, getOrCreateUser };
