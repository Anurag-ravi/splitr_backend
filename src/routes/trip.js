const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/auth");
const { validate } = require("../middlewares/validate");
const { limitByUser, tripLoadLimiter } = require("../middlewares/rate_limit");
const { asyncHandler } = require("../utilities/http");
const schemas = require("../utilities/schemas");
const {
  createTrip,
  getTrips,
  joinTrips,
  getTrip,
  leaveTrip,
  addToTrip,
  addNewUserToTrip,
  editTripName,
  deleteTrip,
  addMultipleUsersToTrip,
  removeMultipleUsersFromTrip,
} = require("../controllers/trip");

const params = schemas.idParam;

router.use(authMiddleware);

router.post(
  "/new",
  limitByUser("tripCreate"),
  validate({ body: schemas.tripName }),
  asyncHandler(createTrip)
);
router.get(
  "/",
  tripLoadLimiter,
  validate({ query: schemas.tripList }),
  asyncHandler(getTrips)
);
router.get(
  "/:id",
  tripLoadLimiter,
  validate({ params }),
  asyncHandler(getTrip)
);
router.post(
  "/join",
  limitByUser("tripJoin"),
  validate({ body: schemas.tripJoin }),
  asyncHandler(joinTrips)
);
// The released app leaves with GET. New clients should use POST.
router
  .route("/:id/leave")
  .all(validate({ params }))
  .get(asyncHandler(leaveTrip))
  .post(asyncHandler(leaveTrip));
router.post(
  "/:id/leave-many",
  validate({ params, body: schemas.userList }),
  asyncHandler(removeMultipleUsersFromTrip)
);
router.post(
  "/:id/add",
  limitByUser("memberAdd"),
  validate({ params, body: schemas.addUser }),
  asyncHandler(addToTrip)
);
router.post(
  "/:id/add-many",
  limitByUser("memberAdd"),
  validate({ params, body: schemas.userList }),
  asyncHandler(addMultipleUsersToTrip)
);
router.post(
  "/:id/add-new",
  limitByUser("memberAdd"),
  validate({ params, body: schemas.addNewUser }),
  asyncHandler(addNewUserToTrip)
);
router.post(
  "/:id/edit",
  validate({ params, body: schemas.tripName }),
  asyncHandler(editTripName)
);
router.delete("/:id", validate({ params }), asyncHandler(deleteTrip));

module.exports = router;
