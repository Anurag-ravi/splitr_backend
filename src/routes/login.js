const express = require("express");
const router = express.Router();
const {
  oauthLogin,
  oauthRegister,
  updateProfile,
  getFriends,
  updateFcmToken,
  logoutAll,
} = require("../controllers/login");
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { limitByUser } = require("../middlewares/rate_limit");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");

// Both paths take a Firebase ID token. The first used to accept tokens signed
// with a secret that shipped inside old app builds; that is gone for good.
// The only route without an account to count against: its rate limit is the
// per-IP rule at the proxy (Cloudflare), so the origin must not be reachable
// around it.
router.post(
  ["/oauth-login", "/v1/oauth-login"],
  validate({ body: schemas.oauth }),
  asyncHandler(oauthLogin)
);
router.post(
  "/oauth-register",
  authMiddleware,
  validate({ body: schemas.profile }),
  asyncHandler(oauthRegister)
);
router.post(
  "/update-profile",
  authMiddleware,
  validate({ body: schemas.profile }),
  asyncHandler(updateProfile)
);
router.post(
  "/get-friends",
  authMiddleware,
  limitByUser("contactLookups"),
  validate({ body: schemas.contacts }),
  asyncHandler(getFriends)
);
router.post(
  "/fcm-token",
  authMiddleware,
  validate({ body: schemas.fcmToken }),
  asyncHandler(updateFcmToken)
);
router.post("/logout-all", authMiddleware, asyncHandler(logoutAll));

module.exports = router;
