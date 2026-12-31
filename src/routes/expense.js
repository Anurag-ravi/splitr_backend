const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");
const {
  createExpense,
  deleteExpense,
  updateExpense,
} = require("../controllers/expense");

router.use(authMiddleware);

router.post(
  "/new",
  validate({ body: schemas.expenseCreate }),
  asyncHandler(createExpense)
);
router.post(
  "/update",
  validate({ body: schemas.expenseUpdate }),
  asyncHandler(updateExpense)
);
router.delete(
  "/:id",
  validate({ params: schemas.idParam }),
  asyncHandler(deleteExpense)
);

module.exports = router;
