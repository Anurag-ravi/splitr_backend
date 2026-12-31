const { z } = require("zod");
const { categories } = require("../models/expense");
const limits = require("../config/limits");

const objectId = z
  .string()
  .regex(/^[a-f\d]{24}$/i, "not a valid id")
  .transform((id) => id.toLowerCase());

const text = (max) => z.string().trim().min(1, "required").max(max);

// ASCII only and no quotes, so an address means the same thing here, in MongoDB
// and to the mail server.
const email = z
  .string()
  .trim()
  .max(254)
  .regex(
    /^[A-Za-z0-9_+-](?:[A-Za-z0-9._+'-]{0,62}[A-Za-z0-9_+-])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/,
    "not a valid email"
  )
  .transform((value) => value.toLowerCase());

const amount = z.number().positive().max(limits.MAX_AMOUNT);
const partAmount = z.number().min(0).max(limits.MAX_AMOUNT);

const date = z
  .string()
  .max(40)
  .transform((value) => new Date(value))
  .refine(
    (d) => d.getFullYear() >= 1970 && d.getFullYear() <= 2100,
    "not a valid date"
  );

const profile = z.object({
  name: text(100),
  country_code: z.string().trim().regex(/^\+?\d{1,6}$/, "not valid"),
  number: z.string().trim().regex(/^\d{4,15}$/, "not valid"),
});

const expense = z.object({
  trip: objectId,
  name: text(200),
  amount,
  category: z.enum(categories),
  split_type: z.enum(["equal", "unequal", "percent", "shares"]),
  paid_by: z
    .array(z.object({ user: objectId, amount: partAmount }))
    .min(1)
    .max(limits.MAX_TRIP_MEMBERS),
  paid_for: z
    .array(
      z.object({
        user: objectId,
        amount: partAmount,
        share_or_percent: partAmount.default(0),
      })
    )
    .min(1)
    .max(limits.MAX_TRIP_MEMBERS),
  created: date.nullish(),
});

const entityType = z.enum(["expense", "payment"]);
const userList = z.object({
  users: z.array(objectId).min(1, "select someone").max(limits.MAX_BULK_USERS),
});
const queryInt = (min, max, fallback) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

module.exports = {
  idParam: z.object({ id: objectId }),
  email,
  oauth: z.object({ token: z.string().min(1).max(8192) }),
  profile,
  // Odd entries in a phone book are dropped rather than failing the request.
  contacts: z.object({
    contacts: z
      .array(z.unknown())
      .max(limits.MAX_CONTACTS)
      .transform((list) => [
        ...new Set(
          list.filter((c) => typeof c === "string" && /^\+?\d{4,15}$/.test(c))
        ),
      ]),
  }),
  fcmToken: z.object({
    token: z.string().min(1).max(4096),
    action: z.enum(["add", "remove"]),
  }),
  tripName: z.object({ name: text(100) }),
  tripJoin: z.object({
    code: z.string().regex(/^[A-Za-z0-9]{10}$/, "not a valid code"),
  }),
  tripList: z.object({
    view: z.enum(["full", "summary"]).default("full"),
    offset: queryInt(0, limits.MAX_TRIPS_PER_USER, 0),
    limit: queryInt(1, limits.MAX_TRIPS_PER_USER, limits.MAX_TRIPS_PER_USER),
  }),
  addUser: z.object({ user_id: objectId }),
  addNewUser: z.object({ name: text(100), email }),
  userList,
  expenseCreate: expense,
  expenseUpdate: expense.extend({ id: objectId }),
  paymentCreate: z.object({
    trip_id: objectId,
    by: objectId,
    to: objectId,
    amount,
    created: date.nullish(),
  }),
  paymentUpdate: z.object({ amount, created: date.nullish() }),
  commentTarget: z.object({ entity_type: entityType, entity_id: objectId }),
  commentCreate: z.object({
    entity_type: entityType,
    entity_id: objectId,
    trip: objectId,
    title: text(200),
    body: z.string().trim().max(2000).nullish(),
  }),
  page: z.object({
    offset: queryInt(0, 10000, 0),
    limit: queryInt(1, 100, 20),
  }),
  log: z.object({
    message: z
      .string()
      .min(1)
      .transform((m) => m.slice(0, 2000)),
    user: z
      .string()
      .transform((u) => u.slice(0, 200))
      .nullish(),
    category: z.enum(["log", "bug/feature", "support", "feedback"]).default("log"),
  }),
};
