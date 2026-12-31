const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");
const {
  getActivities,
  markActivityAsRead,
} = require("../controllers/activity");

router.use(authMiddleware);

router.get(
  "/",
  validate({ query: schemas.page }),
  asyncHandler(getActivities)
);
router.post(
  "/:id/read",
  validate({ params: schemas.idParam }),
  asyncHandler(markActivityAsRead)
);

module.exports = router;
