const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");
const {
  createPayment,
  deletePayment,
  updatePayment,
} = require("../controllers/payment");

router.use(authMiddleware);

router.post(
  "/new",
  validate({ body: schemas.paymentCreate }),
  asyncHandler(createPayment)
);
router.delete(
  "/:id",
  validate({ params: schemas.idParam }),
  asyncHandler(deletePayment)
);
router.post(
  "/:id",
  validate({ params: schemas.idParam, body: schemas.paymentUpdate }),
  asyncHandler(updatePayment)
);

module.exports = router;
