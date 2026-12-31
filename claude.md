# Splittr Backend

Node.js + Express + MongoDB backend for a group expense splitting application.

---

## Tech Stack

- Node.js / Express.js
- MongoDB + Mongoose
- JWT Authentication
- zod (request validation)
- helmet, express-rate-limit
- CORS
- Firebase Admin SDK (FCM push notifications)

---

## Folder Structure

```
src/
├── config/         # Environment + app configuration
├── controllers/    # Route business logic
├── middlewares/    # auth, validate, rate_limit, error
├── models/         # Mongoose schemas
├── routes/         # Express routers
├── services/       # Trip access/membership, users, background queue, FCM
├── utilities/      # Shared helpers (activity, token, schemas, split, logging)
tools/              # check-data.js: read-only check to run before deploying
test/               # node:test suites (npm test), throwaway local MongoDB
index.js            # Startup / shutdown; the Express app is src/app.js
```

---

## Environment Variables

See `.env.example`. `JWT_SECRET` (32+ characters) is required; the server refuses to start without it. Size caps and rate limits live in `src/config/limits.js`.

---

## Running

```bash
npm install
node index.js          # or: npm run dev
npm test
npm run check-data     # read-only data check before deploying
```

---

## Core Domain Models

### User (`src/models/usermodel.js`)

```
email         String  required, unique
name          String
phone         String
country_code  String
dp            String  (1–24, maps to avatar asset)
verified      Boolean
fcm_tokens[]  String  (Firebase Cloud Messaging tokens, max 4)
token_version Number  (bump to revoke all JWTs)
created       Date
```

### Trip (`src/models/trip.js`)

```
code          String  unique 10-char alphanumeric join code
name          String
description   String
currency      String  default "INR"
created_by    ObjectId → User
created       Date
```

Members, expenses and payments are queried by their `trip` field. Older documents still carry unused `users` / `expenses` / `payments` arrays (and `trips` on User).

### TripUser (`src/models/trip_user.js`)

Junction between User and Trip. Stores a snapshot of the user's profile at join time.

```
trip                ObjectId → Trip   required
user                ObjectId → User
name                String
dp                  String
involved            Boolean           default true
muted               Boolean           added by someone else, trip not used yet: no pushes
```

`involved=false` is a soft-delete. Unique on `{ trip, user }`. This collection is the source of truth for who may access a trip.

### Expense (`src/models/expense.js`)

```
trip         ObjectId → Trip
name         String
amount       Double
category     String  enum (33 values, default "general")
split_type   String  enum: equal | unequal | percent | shares
description  String
paid_by[]    [{ user: ObjectId → TripUser, amount: Double }]
paid_for[]   [{ user: ObjectId → TripUser, share_or_percent: Double, amount: Double }]
created      Date
```

### Payment (`src/models/payment.js`)

Settlement between two trip members.

```
trip         ObjectId → Trip
by           ObjectId → TripUser
to           ObjectId → TripUser
amount       Double
description  String
created      Date
```

### Activity (`src/models/activity.js`)

One record **per recipient user** per event — fan-out model. Every event in a trip produces N Activity documents (one per involved member at the time of the event).

```
user          ObjectId → User       required  (the recipient)
trip          ObjectId → Trip       required
action_type   String  enum:
                trip_create, trip_name_edit,
                member_join, member_leave, member_add, member_remove,
                expense_create, expense_update, expense_delete,
                payment_create, payment_update, payment_delete,
                expense_comment, payment_comment
entity_type   String  enum: trip | expense | payment   required
entity_id     ObjectId  required
category      String  nullable  (expense category, for UI grouping)
title         String  required  human-readable summary (personalised per recipient)
subtitle      String  nullable  financial line, e.g. "You owe 50" or "You get back 100"
net           String  enum: "+" | "-" | "0"   required
read          Boolean default false
created_at    Date
```

Indexes: `{ user, created_at: -1 }`, `{ user, trip, read }`, `{ trip }`

### Comment (`src/models/comment.js`)

Attached to an expense or payment. System-generated on every mutation; users can also add their own.

```
entity_type       String  enum: expense | payment
entity_id         ObjectId  (dynamic ref via entity_type_model)
entity_type_model String  enum: Expense | Payment
trip              ObjectId → Trip
type              String  enum: system | user
created_by        ObjectId → TripUser
title             String
body              String
diff              Mixed   snapshot stored on system update comments
created_at        Date
```

### Log (`src/models/log.js`)

General-purpose server log.

```
user      String
category  String  enum: log | bug/feature | support | feedback
message   String  required
date      Date
```

---

## Entity Relationship

```
User
  └─> TripUser (per trip snapshot + membership periods)
        └─> Trip
              ├─> Expense   (paid_by/paid_for ref TripUser)
              ├─> Payment   (by/to ref TripUser)
              ├─> Activity  (user refs User; entity_id refs Expense|Payment|Trip)
              └─> Comment   (created_by ref TripUser, entity_id ref Expense|Payment)
```

**Critical**: Expenses, Payments, and Comments reference `TripUser`, NOT `User`. Activity records reference `User` directly (the recipient) but all other actor/target info is encoded in the rendered `title`/`subtitle`.

---

## Authentication

JWT in the `Authorization` header (raw, or with a `Bearer` prefix). It holds the user id and `token_version`, lasts `JWT_EXPIRES_IN` (30d), and is renewed through `GET /trip` for active users. `req.user` is a plain object without `trips` and `fcm_tokens`; update users with atomic operators, not `.save()`.

Google sign-in is the only login. `/auth/oauth-login` and `/auth/v1/oauth-login` both take a Firebase ID token from a Google sign-in with a verified email. New users then complete their profile with `/auth/oauth-register`.

### Response contract

The released app only parses HTTP 200, reads the real status from the body, and logs out on body status 401. Throw `new AppError(status, message)` for expected failures (sent as HTTP 200 with that body status). Unexpected errors are HTTP 500. The app also crashes on null for the fields of `UserModel`, `TripUser` and `TripModel`.

---

## API Reference

### Auth — `/auth`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/oauth-login`, `/v1/oauth-login` | — | Google login (Firebase ID token) |
| POST | `/oauth-register` | ✓ | Complete registration (name, phone) |
| POST | `/update-profile` | ✓ | Update profile fields |
| POST | `/get-friends` | ✓ | Find users by phone contacts (masked email) |
| POST | `/fcm-token` | ✓ | Add or remove FCM token `{ token, action: "add"\|"remove" }` |
| POST | `/logout-all` | ✓ | Revoke all tokens of this account |

### Trip — `/trip`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/new` | ✓ | Create trip |
| GET | `/` | ✓ | Get all user trips (includes `unread_activity_count`). `?view=summary&offset&limit` omits expenses and payments |
| GET | `/:id` | ✓ | Get single trip |
| POST | `/join` | ✓ | Join trip by code |
| POST, GET | `/:id/leave` | ✓ | Leave trip (settled balance only; GET is for the released app) |
| POST | `/:id/add` | ✓ | Add existing user by user_id |
| POST | `/:id/add-new` | ✓ | Add user by email (creates account if needed) |
| POST | `/:id/add-many` | ✓ | Batch add users by user_id[] |
| POST | `/:id/leave-many` | ✓ | Remove settled users by user_id[] (creator only, or any member once the creator left); rotates the join code |
| POST | `/:id/edit` | ✓ | Rename trip |
| DELETE | `/:id` | ✓ | Delete a fully settled trip (creator only; cascades) |

### Expense — `/expense`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/new` | ✓ | Create expense |
| POST | `/update` | ✓ | Update expense (body includes `id`) |
| DELETE | `/:id` | ✓ | Delete expense |

### Payment — `/payment`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/new` | ✓ | Create payment |
| POST | `/:id` | ✓ | Update payment |
| DELETE | `/:id` | ✓ | Delete payment |

### Comment — `/comment`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/:entity_type/:entity_id` | ✓ | Get comments for an expense or payment |
| POST | `/new` | ✓ | Add user comment `{ entity_type, entity_id, trip, title, body }` |
| DELETE | `/:id` | ✓ | Delete own comment (system comments cannot be deleted) |

### Activity — `/activity`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/` | ✓ | Get activities for the current user. Query params: `offset` (default 0), `limit` (default 20, max 100). Returns `{ status, data[], pagination: { offset, limit, total } }`. Each item has a `read` boolean, `net` (+/-/0), `title`, `subtitle`, `category`. |
| POST | `/:id/read` | ✓ | Mark activity as read |

---

## Activity System

### Fan-out model

Every mutation (create/update/delete expense or payment, join/leave/add/remove member, create/rename/delete trip, add comment) calls `queueActivity(...)`, which runs `recordActivity(...)` in the background, from `src/utilities/activity.js`.

`recordActivity` fans out one Activity document per involved trip member at the time of the event. Each document is personalised: `title` and `subtitle` use "You" when the recipient is the actor or payer. `net` signals whether the event is financially positive (`+`), negative (`-`), or neutral (`0`) for that recipient.

After inserting Activity rows, `recordActivity` calls `sendActivityNotifications` from `src/services/fcm.js`, which sends FCM push notifications and auto-prunes dead tokens from `User.fcm_tokens`.

Expense and payment mutations updates additionally call `safeSystemComment(...)` to leave an undeletable audit record on the entity.

### `queueActivity` arguments

```js
queueActivity({
  action_type,              // string — see Activity.action_type enum
  trip, members,            // from requireMember; members after the change
  actor_user_id,            // ObjectId (User)
  entity_id,
  entity_type,              // "trip" | "expense" | "payment"
  payload,                  // { expense?, payment?, entity?, before?, after?, body? }
  target_user_ids,          // member_add / member_remove: one event per person
  extra_recipient_user_ids, // include users who left but should still see the event
})
```

### Push text

Pushes use fixed titles from `src/services/fcm.js`. Never put user-typed text (names, titles, comments) in a push. Muted members only get the "added" push until they call `GET /trip/:id` or change something in the trip. The app opens trips from its cache, so today that means pull-to-refresh or a change.

### Row rendering

`src/utilities/activity_render.js` contains `renderActivityRows(ctx)`. It takes a context object (trip, actor, target, by, to, expense, payment, recipients, …) and returns an array of Activity-shaped objects ready for `insertMany`. Each `action_type` has its own render function that personalises `title`, `subtitle`, and `net` per recipient.

---

## Utilities & Services

| File | Purpose |
|------|---------|
| `src/utilities/activity.js` | `recordActivity`, `createSystemComment`, `snapshotExpense`, `snapshotPayment` |
| `src/utilities/activity_render.js` | `renderActivityRows` — builds personalised Activity rows per recipient |
| `src/services/trips.js` | `requireMember` (access check), membership changes, balances |
| `src/services/caps.js` | Size caps without a count on every write |
| `src/services/users.js` | Safe user views, email lookup |
| `src/services/queue.js` | Bounded in-process background queue, drained on shutdown |
| `src/utilities/schemas.js` | zod schemas for every route |
| `src/utilities/split.js` | Server-side split checks |
| `src/services/fcm.js` | `sendActivityNotifications` — sends FCM multicast, prunes dead tokens |
| `src/utilities/token.js` | JWT generation and verification |
| `src/utilities/logging.js` | Colour-coded console logger (info/warning/error/success/debug/verbose) |

---

## Known Limitations

- Phone numbers are not verified (no SMS provider), so a contact match does not prove identity.
- Anyone can be added to a trip without accepting an invitation.
- No multi-document transactions; writes are ordered so a crash leaves unreachable rows, not wrong balances.
- Queued activities and pushes are lost if the process is killed.
- `GET /trip` returns everything by default because the released app needs it.
- No per-IP limits in the app: every limit is per account. Login is the only route without one, so it depends on the per-IP rule at the proxy (Cloudflare); the origin must not be reachable around it.

---

## Development Conventions

- Controllers call utility functions; business logic lives in `src/utilities/`.
- Every route uses `validate(...)` and `asyncHandler(...)`. Handlers read `req.valid`, never `req.body` / `req.params` / `req.query`.
- Anything inside a trip calls `requireMember(tripId, req.user._id)` first. For an expense, payment or comment, use the trip id stored on that document.
- Never return a raw User document; use `publicUser` or `friendView`.
- Use `requireWriter` instead of `requireMember` in handlers that change something; it also charges the daily write budget (`src/services/write_budget.js`).
- `requireMember` returns `{ trip, members, member }` from one query. Reuse `members` instead of querying TripUser again, and pass both to `queueActivity`.
- Every new query needs an index. Lists need a cap.
- All activity creation goes through `queueActivity(...)` in `src/utilities/activity.js` — do not call `Activity.create()` or `Activity.insertMany()` directly in controllers.
- All system comment creation goes through `safeSystemComment(...)` — do not call `Comment.create()` directly in controllers.
- When adding any action that modifies a trip, call `queueActivity(...)` after the main mutation succeeds. Pass plain snapshots, not Mongoose documents.
- When an expense or payment is updated, also call `safeSystemComment(...)` for the audit trail.
- Use `.deleteOne()` / `findByIdAndDelete()` instead of the deprecated `.delete()` / `.remove()`.
- Prefer `for...of` over `forEach` for async iteration.

### Database

- Use `.lean()` for read-only queries.
- Indexes are declared in the models and built at startup (`index.js`).

---

## Notes For AI Coding Agents

### Critical relationships

```
User
  └─> TripUser  ← who may access the trip
        └─> Trip
              ├─> Expense   ← paid_by/paid_for reference TripUser IDs
              ├─> Payment   ← by/to reference TripUser IDs
              ├─> Activity  ← user field references User ID (recipient)
              └─> Comment   ← created_by references TripUser ID
```

Never reference `User` directly from Expense, Payment, or Comment. Always go through `TripUser`. Activity is the exception — its `user` field is the recipient `User._id`.

### Activity fan-out contract

`recordActivity` creates one Activity document per trip member who is currently `involved`. Activities are personalised at write time; there is no post-hoc filtering. Do not query activities for a user across trip membership windows — every Activity row already belongs to exactly one user.

### Adding a new action type

1. Add the string to `Activity.action_type` enum in `src/models/activity.js`.
2. Add a render function in `src/utilities/activity_render.js` and add a `case` in `renderActivityRows`.
3. Call `queueActivity(...)` from the relevant controller after the mutation.
4. If the action modifies an expense or payment, also call `safeSystemComment(...)`.

### `extra_recipient_user_ids`

Pass user IDs here when a user who just left a trip should still receive the activity (e.g. `member_leave`, `member_remove`). They are de-duplicated against the `involved` list automatically.
