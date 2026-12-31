const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

module.exports = {
  // Size caps. They stop one member from making a trip too big to load.
  MAX_TRIP_MEMBERS: 100,
  MAX_BULK_USERS: 50,
  MAX_TRIPS_PER_USER: 100,
  MAX_EXPENSES_PER_TRIP: 500,
  MAX_PAYMENTS_PER_TRIP: 500,
  MAX_COMMENTS_PER_ENTITY: 50,
  MAX_FCM_TOKENS: 4,
  MAX_CONTACTS: 5000,
  MAX_EXPENSES_PER_LIST: 20000, // all trips together in GET /trip
  MAX_AMOUNT: 1e9,

  // Shared across processes (stored in MongoDB): { points, windowMs }
  RATE: {
    logUser: { points: 20, windowMs: HOUR },
    logAll: { points: 1000, windowMs: DAY }, // everyone together
    contactLookups: { points: 60, windowMs: HOUR },
    contactNumbersDaily: { points: 50000, windowMs: DAY },
    tripCreate: { points: 5, windowMs: DAY },
    tripJoin: { points: 5, windowMs: HOUR },
    memberAdd: { points: 30, windowMs: DAY },
  },

  // Coarse per-process flood limits
  USER_REQUESTS_PER_MINUTE: 300,
  TRIP_LOADS_PER_MINUTE: 60,

  // Every change writes one activity row per member. This is how many rows one
  // user may cause per day and process: 4000 changes in a trip of five.
  ACTIVITY_ROWS_PER_USER_PER_DAY: 20000,
};
