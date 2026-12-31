const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");
const {
  getComments,
  createComment,
  deleteComment,
} = require("../controllers/comment");

router.use(authMiddleware);

router.get(
  "/:entity_type/:entity_id",
  validate({ params: schemas.commentTarget }),
  asyncHandler(getComments)
);
router.post(
  "/new",
  validate({ body: schemas.commentCreate }),
  asyncHandler(createComment)
);
router.delete(
  "/:id",
  validate({ params: schemas.idParam }),
  asyncHandler(deleteComment)
);

module.exports = router;
