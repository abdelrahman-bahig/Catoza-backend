# Flatmates API Documentation

Comprehensive REST API reference for the **Flatmates** backend engine.

- **Base URL (Local):** `http://localhost:3000/api/v1`
- **Base URL (Production/Vercel):** `https://<your-deployment-domain>.vercel.app/api/v1`
- **Default Content-Type:** `application/json`

---

## Table of Contents
1. [Core Principles & Data Formats](#1-core-principles--data-formats)
2. [Authentication & Authorization](#2-authentication--authorization)
3. [Standard Error Format](#3-standard-error-format)
4. [System & Health](#4-system--health)
5. [Authentication & Accounts](#5-authentication--accounts)
6. [Households & Memberships](#6-households--memberships)
7. [Expenses & Ledger](#7-expenses--ledger)
8. [Balances & Settlement Suggestions](#8-balances--settlement-suggestions)
9. [Settlements (Pay-back)](#9-settlements-pay-back)
10. [Household Life (Notes, Chores, Shopping, Polls, Away)](#10-household-life)
11. [Offline-First Sync Protocol](#11-offline-first-sync-protocol)
12. [Device & Push Notification Tokens](#12-device--push-notification-tokens)
13. [Receipt & File Uploads](#13-receipt--file-uploads)
14. [Internal Cron & Automation](#14-internal-cron--automation)

---

## 1. Core Principles & Data Formats

### 1.1 Integer Minor Money Units (`amountMinor`)
All currency quantities are handled strictly as **integer minor units** (e.g., piastres, cents, pence). Floating-point currency values are never used in database calculations.
- `100.00 EGP` $\rightarrow$ `10000`
- `15.50 USD` $\rightarrow$ `1550`

**Responses always return money as decimal strings** (`"amountMinor": "65000"`), including shares, balances and suggestions, so no client loses precision. Requests accept a whole number or a string of digits.

Each household has one currency. `currency` is optional on expenses, settlements and recurring expenses; sending a different one returns `400 CURRENCY_MISMATCH`.

### 1.2 Balance Invariant
Within any household, the sum of all members' net balances is strictly zero:
$$\sum_{u \in \text{Members}} \text{Balance}(u) = 0$$

Each person can only read their own balance, so clients can't check this themselves.

### 1.3 Timestamps & Identifiers
- **Timestamps:** ISO-8601 strings in UTC (e.g., `2026-10-29T21:00:00.000Z`).
- **IDs:** Canonical UUID v4 strings (e.g., `f47ac10b-58cc-4372-a567-0e02b2c3d479`).
- **Cache-Control:** All responses contain `Cache-Control: no-store` to prevent caching sensitive household ledger data on edge proxies or browsers.

---

## 2. Authentication & Authorization

### 2.1 Access Tokens (JWT)
Protected endpoints require a Bearer token in the `Authorization` header:
```http
Authorization: Bearer <accessToken>
```
- Access tokens expire in **15 minutes**.
- Refresh tokens are long-lived (30 days) and rotated upon each refresh call. Each one works exactly once.

### 2.2 Household Roles & Scopes
- **Public:** No token required (`/auth/register`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/health`, `/app/latest`).
- **Authenticated:** Valid JWT required.
- **Household Member:** Authenticated user must have an active membership in the target household (`memberships.status != 'left'`). Routes that take an entity id (such as `/expenses/:id`) return `404` to anyone outside its household.
- **Household Admin:** Authenticated member must possess `role: "admin"` in the target household.
- **Cron Service:** Internal routes require the `CRON_SECRET` sent via `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret: <CRON_SECRET>`.

### 2.3 Safe Retries (`Idempotency-Key`)
Send an `Idempotency-Key: <uuid>` header when creating an expense or settlement, or converting shopping items. Repeating the request with the same key returns the original result instead of creating a second record. Reusing a key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`. Keys are kept for 30 days.

### 2.4 Lists
List endpoints accept `limit` (default 100, maximum 200; expenses default to 50) and `offset`. Larger limits are capped at 200.

---

## 3. Standard Error Format

All error responses return an appropriate HTTP status code with JSON body:

```json
{
  "code": "ERROR_CODE_STRING",
  "message": "Human readable description of the error",
  "details": null
}
```

### Common Status & Error Codes:
| Status | Code | Meaning |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Request body, query, or path parameter failed schema validation (contains Zod issue details in `details`). |
| `400` | `BAD_REQUEST` | Semantic failure (e.g., file size limit exceeded, invalid participant split math). |
| `401` | `UNAUTHORIZED` | Missing, expired, or invalid Bearer token / cron secret. |
| `403` | `NOT_A_MEMBER` | User is not an active member of the specified household. |
| `403` | `ADMIN_REQUIRED` | Operation requires household admin role. |
| `404` | `NOT_FOUND` | Target resource does not exist. |
| `409` | `EMAIL_EXISTS` | Email address already taken during registration. |
| `409` | `VERSION_CONFLICT` | Optimistic concurrency conflict (supplied `baseVersion` does not match the server's version). |
| `413` | `PAYLOAD_TOO_LARGE` | Request body is too large. |
| `429` | `RATE_LIMITED` | Too many sign-in, registration or join attempts. Wait for the number of seconds in `Retry-After`. |
| `503` | `STORAGE_UNAVAILABLE` | File storage failed or is not configured. |
| `500` | `INTERNAL_SERVER_ERROR` | Unexpected unhandled server exception. |

---

## 4. System & Health

### `GET /health` or `GET /api/v1/health`
Checks every service the API depends on.

- **Auth Required:** None
- **Response `200 OK`:**
```json
{
  "status": "healthy",
  "database": { "status": "ok", "latencyMs": 8 },
  "services": {
    "database": { "status": "ok", "latencyMs": 8 },
    "schema": { "status": "ok", "latencyMs": 11 },
    "storage": { "status": "ok", "latencyMs": 95 },
    "push": { "status": "not_configured", "latencyMs": 0 }
  },
  "version": "1.0.0",
  "minSupportedAppVersion": "1.0.0",
  "timestamp": "2026-10-29T21:15:00.000Z"
}
```

| Service | What is checked |
|---|---|
| `database` | Postgres answers a query. |
| `schema` | The latest migrations have been applied. |
| `storage` | R2 accepts the credentials and the bucket can be read. |
| `push` | Google accepts the Firebase service account. |

- Each service is `"ok"`, `"error"` or `"not_configured"`. The reason for an error is only in the server log.
- `status` is `"degraded"` if any service has an error. The HTTP status is `503` only when `database` or `schema` fails, because the rest of the API still works without the others.
- `storage` and `push` results are reused for up to 60 seconds.

### `GET /health/:service` or `GET /api/v1/health/:service`
Checks one service, for example `/health/storage`. Returns `503` when that service has an error, so an uptime monitor can watch each one.
```json
{ "service": "storage", "status": "ok", "latencyMs": 95 }
```

---

### `GET /api/v1/app/latest`
The newest Android version, for the app's updater.

- **Auth Required:** None
- **Response `200 OK`:**
```json
{
  "version": "2.7",
  "versionCode": 9,
  "minVersionCode": 1,
  "url": "/app/catoza-2.7.apk",
  "bytes": 5215499,
  "sha256": "2dccd2b5..."
}
```
- An update is available when `versionCode` is higher than the installed one, and required when the installed one is lower than `minVersionCode`.
- `url` is relative to the server. Check the download's size and SHA-256 before installing it.
- Only the newest APK is kept. If the download returns `404`, a newer version has just replaced it, so ask again.

---

## 5. Authentication & Accounts

### `POST /api/v1/auth/register`
Creates a new user profile and returns access and refresh tokens.

- **Auth Required:** None
- **Body:**
```json
{
  "email": "user@example.com",
  "password": "Password123!",
  "displayName": "Ahmed Bahig",
  "avatarUrl": "https://example.com/avatar.png",
  "instapayLink": "https://ipn.eg/S/ahmed_bahig",
  "instapayUsername": "ahmed_bahig",
  "vodafoneNumber": "01012345678"
}
```
- **Response `201 Created`:**
```json
{
  "user": {
    "id": "e4b6c93d-422f-45b7-a3aa-173822d36391",
    "email": "user@example.com",
    "displayName": "Ahmed Bahig",
    "avatarUrl": "https://example.com/avatar.png",
    "instapayLink": "https://ipn.eg/S/ahmed_bahig",
    "instapayUsername": "ahmed_bahig",
    "vodafoneNumber": "01012345678",
    "createdAt": "2026-10-29T21:00:00.000Z"
  },
  "tokens": {
    "accessToken": "eyJhbGciOi...",
    "refreshToken": "48b3b429188..."
  }
}
```

---

### `POST /api/v1/auth/login`
Authenticates with email and password.

- **Auth Required:** None
- **Body:**
```json
{
  "email": "user@example.com",
  "password": "Password123!",
  "deviceName": "Ahmed's iPhone"
}
```
- **Response `200 OK`:** Same payload as register (`user` and `tokens`).

---

### `POST /api/v1/auth/google`
Signs in with a Google ID token, and creates the account the first time.

- **Auth Required:** None
- **Body:**
```json
{
  "idToken": "eyJhbGciOiJSUzI1NiIs...",
  "deviceName": "Ahmed's Pixel"
}
```
- **Response `200 OK`** (or `201 Created` for a new account): Same payload as register (`user` and `tokens`).
- **Errors:** `401 INVALID_GOOGLE_TOKEN`, `409 GOOGLE_ACCOUNT_MISMATCH`, `503 GOOGLE_NOT_CONFIGURED`.
- `avatarUrl` is set to the Google photo and updated at each Google sign-in, unless the user has set their own avatar.
- The server needs `GOOGLE_CLIENT_ID`, the web client id that the app requests its token for.
- The first time someone uses Google with an email that already has a password account, that account is linked to Google, its password stops working and its other devices are signed out. Registration doesn't verify email addresses, so this keeps out anyone who registered someone else's.

---

### `POST /api/v1/auth/refresh`
Rotates the session refresh token and issues a new access token.

- **Auth Required:** None
- **Body:**
```json
{
  "refreshToken": "48b3b429188..."
}
```
- **Response `200 OK`:**
```json
{
  "accessToken": "eyJhbGciOi...",
  "refreshToken": "c9284ba3041..."
}
```

---

### `POST /api/v1/auth/logout`
Revokes the refresh token session.

- **Auth Required:** None
- **Body:**
```json
{
  "refreshToken": "c9284ba3041..."
}
```
- **Response `200 OK`:**
```json
{
  "message": "Logged out successfully"
}
```

---

### `GET /api/v1/auth/me`
Retrieves the profile of the currently authenticated user.

- **Auth Required:** Bearer Token
- **Response `200 OK`:**
```json
{
  "id": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "email": "user@example.com",
  "displayName": "Ahmed Bahig",
  "avatarUrl": "https://example.com/avatar.png",
  "instapayLink": "https://ipn.eg/S/ahmed_bahig",
  "instapayUsername": "ahmed_bahig",
  "vodafoneNumber": "01012345678",
  "createdAt": "2026-10-29T21:00:00.000Z"
}
```

---

### `PATCH /api/v1/auth/me`
Updates user profile settings, including avatar URL and Egyptian InstaPay link / username and Vodafone Cash number. Other members of the household can see the payment details.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "displayName": "Ahmed Bahig",
  "avatarUrl": "https://blob.vercel-storage.com/avatars/user_1.jpg",
  "instapayLink": "https://ipn.eg/S/ahmed_bahig",
  "instapayUsername": "ahmed_bahig",
  "vodafoneNumber": "01012345678"
}
```
- **Response `200 OK`:** Updated user profile object.

---

### `POST /api/v1/auth/me/avatar`
Uploads a user avatar photo (under 500 KB) and directly binds it to `users.avatarUrl`.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQSkZJRg...",
  "filename": "my_profile_photo.jpg"
}
```
- **Response `201 Created`:**
```json
{
  "user": {
    "id": "e4b6c93d-422f-45b7-a3aa-173822d36391",
    "displayName": "Ahmed Bahig",
    "avatarUrl": "https://blob.vercel-storage.com/avatars/...",
    "instapayLink": "https://ipn.eg/S/ahmed_bahig"
  },
  "upload": {
    "url": "https://blob.vercel-storage.com/avatars/...",
    "fileKey": "avatars/7f918e...-my_profile_photo.jpg",
    "sizeBytes": 182400,
    "contentType": "image/jpeg"
  }
}
```

---

## 6. Households & Memberships

### `GET /api/v1/households/my`
Lists all active households the user belongs to.

- **Auth Required:** Bearer Token
- **Response `200 OK`:**
```json
[
  {
    "id": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
    "name": "Flat 402 Degla",
    "currency": "EGP",
    "timezone": "Africa/Cairo",
    "role": "admin",
    "memberStatus": "active",
    "joinedAt": "2026-10-29T21:00:00.000Z"
  }
]
```

---

### `POST /api/v1/households`
Creates a new household. The creating user automatically becomes an `admin`.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "name": "Flat 402 Degla",
  "currency": "EGP",
  "timezone": "Africa/Cairo"
}
```
- **Response `201 Created`:**
```json
{
  "id": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
  "name": "Flat 402 Degla",
  "currency": "EGP",
  "inviteCode": "FLAT402X",
  "timezone": "Africa/Cairo",
  "createdAt": "2026-10-29T21:00:00.000Z"
}
```

---

### `POST /api/v1/households/join`
Joins an existing household using an invite code.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "inviteCode": "FLAT402X"
}
```
- **Response `200 OK`:**
```json
{
  "membershipId": "91ab4ef1-0163-4411-9fa6-163e77840332",
  "householdId": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
  "name": "Flat 402 Degla",
  "role": "member",
  "currency": "EGP"
}
```

---

### `POST /api/v1/households/join/preview`
Says which household an invite code belongs to, without joining. Takes the same body as `/join`, fails with the same codes, and shares its limit.

- **Auth Required:** Bearer Token
- **Response `200 OK`:** `{ "householdId": "…", "name": "Flat 402 Degla", "alreadyMember": false }`

---

### `GET /`
The public landing page, in English or Arabic. It follows the browser's language, and `?lang=en` or `?lang=ar` overrides that.

### `GET /download`
Redirects to the newest Android APK. To publish a new one, build the release in the Android project, then run `npm run release:apk -- <android project>/app/build/outputs/apk/release` here. It copies the APK to `public/app` and updates `src/release.ts`; commit both and deploy. The new `versionCode` and `versionName` must differ from the published ones, and `versionCode` must be higher.

To make older versions update before they can be used, add `--min <versionCode>`. Without a folder, `npm run release:apk -- --min 9` only changes that requirement.

---

### `GET /join/:code`
The public web page behind an invite link, in English or Arabic. The Android app opens these links itself, which `GET /.well-known/assetlinks.json` allows. It never says whether a code works. When the app's signing key changes, add its SHA-256 in `src/routes/invite.routes.ts`.

---

### `GET /api/v1/households/:id/members`
Lists all members in the household.

- **Auth Required:** Bearer Token (Household Member)
- **Response `200 OK`:**
```json
[
  {
    "membershipId": "91ab4ef1-0163-4411-9fa6-163e77840332",
    "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
    "displayName": "Ahmed Bahig",
    "email": "user@example.com",
    "avatarUrl": "https://example.com/avatar.png",
    "role": "admin",
    "status": "active",
    "joinedAt": "2026-10-29T21:00:00.000Z"
  }
]
```

---

### `PATCH /api/v1/households/:id`
Changes the details everyone in the flat shares. Send only what changes; an empty string or `null` clears a detail.

- **Auth Required:** Bearer Token (Household Member)
- **Body:**
```json
{
  "address": "12 Taha Hussein St, Zamalek",
  "wifiName": "Flat 5",
  "wifiPassword": "secret",
  "doormanName": "Hassan",
  "doormanPhone": "01012345678"
}
```
- **Response `200 OK`:** The household, with these fields. They are also in `/households/my` and sync.

---

### `POST /api/v1/households/:id/invite-code`
Generates a new random invite code and invalidates the old one.

- **Auth Required:** Bearer Token (Household Admin)
- **Response `200 OK`:**
```json
{
  "inviteCode": "NEWCODE9"
}
```

---

### `PATCH /api/v1/households/memberships/:id`
Updates a member's role or status.

- Members can change their own `status`. Admins can also change roles and remove others (`status: "left"`).
- Someone who left can only return with an invite code, and returns as a regular member. Removing someone retires the current invite code.
- The last admin must promote someone else before stepping down or leaving (`409 LAST_ADMIN`).
- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "role": "member",
  "status": "away"
}
```
- **Response `200 OK`:** Updated membership record.

---

## 7. Expenses & Ledger

### Who sees what
Everyone in the household sees every expense and its total. What people owe is private:
- The payer, and whoever entered the expense, see every share.
- Everyone else gets only their own entry in `shares`, or an empty array if they are not part of it.
- `splitHidden` is `true` when `shares` is incomplete. Don't add those shares up, and don't send them back as `participants`.
- Only people who see the whole split can change `payerId`, `splitMethod` or `participants`. Others get `403 SPLIT_HIDDEN`, but can still edit the other fields.

The same applies to `events` and to sync. Clients that cached shares, balances or settlements from an earlier version should clear them and load a new snapshot.

### Split Methods
When creating an expense, four split methods are supported:
1. `"equal"`: Divides `amountMinor` equally across all participants. Any rounding remainder is distributed 1-minor-unit each to participants ordered by their `userId`.
2. `"percentage"`: Each participant specifies `percentage` (sum of percentages must equal `100.0`).
3. `"exact"`: Each participant specifies `exactMinor` (sum must equal total `amountMinor`).
4. `"shares"`: Weighted shares (e.g., person A has 2 shares, person B has 1 share).

---

### `POST /api/v1/households/:householdId/expenses`
Records a new shared expense.

- **Auth Required:** Bearer Token (Household Member)
- **Body:**
```json
{
  "payerId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "title": "Weekly Grocery Run",
  "notes": "Bought at Metro Supermarket",
  "amountMinor": 65000,
  "currency": "EGP",
  "category": "Groceries",
  "expenseDate": "2026-10-29T18:00:00.000Z",
  "splitMethod": "equal",
  "participants": [
    { "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391" },
    { "userId": "87c7bb92-05f3-421b-871c-3e2849b38d99" }
  ],
  "receiptUrl": "/uploads/receipts/7f91...-grocery.jpg?exp=...&sig=..."
}
```
- **Response `201 Created`:**
```json
{
  "id": "7ca641e7-fbcf-4a39-a78b-30eb8a2e70e9",
  "householdId": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
  "payerId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "title": "Weekly Grocery Run",
  "amountMinor": "65000",
  "currency": "EGP",
  "category": "Groceries",
  "splitMethod": "equal",
  "status": "active",
  "version": 1,
  "shares": [
    {
      "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
      "shareMinor": "32500"
    },
    {
      "userId": "87c7bb92-05f3-421b-871c-3e2849b38d99",
      "shareMinor": "32500"
    }
  ]
}
```

---

### `GET /api/v1/households/:householdId/expenses`
Lists expenses with filtering and pagination.

- **Auth Required:** Bearer Token (Household Member)
- **Query Parameters:**
  - `category` (optional string): Filter by category.
  - `status` (optional `"active"` | `"cancelled"` | `"disputed"`): Defaults to all.
  - `from` / `to` (optional date or timestamp): `from` is inclusive, `to` is exclusive.
  - `limit` (optional, default `50`, maximum `200`) and `offset`.
- **Response `200 OK`:** Array of expense objects with the `shares` the caller may see.

---

### `GET /api/v1/expenses/:id`
Retrieves full details of a single expense, including audit events and comments.

- **Auth Required:** Bearer Token
- **Response `200 OK`:** Full expense object with `shares`, `events`, and `comments`.

---

### `PATCH /api/v1/expenses/:id`
Edits an expense. **Requires Optimistic Concurrency Control.**

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "baseVersion": 1,
  "title": "Weekly Grocery Run (Corrected)",
  "amountMinor": 68000,
  "splitMethod": "equal",
  "participants": [
    { "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391" },
    { "userId": "87c7bb92-05f3-421b-871c-3e2849b38d99" }
  ]
}
```
- If `baseVersion` does not match the server's current version, returns `409 VERSION_CONFLICT` with the current record in `details.serverEntity`.
- Changing only `amountMinor` keeps an equal, percentage or weighted split. For an `exact` split, send `participants` too.
- A cancelled expense cannot be edited.
- On success, increments `version` and writes an entry to `expense_events` and `change_log`.

---

### `POST /api/v1/expenses/:id/cancel`
Cancels an expense (marks status as `cancelled`), zeroing out its impact on household balances.

- **Auth Required:** Bearer Token
- **Response `200 OK`:** `{ "id": "...", "status": "cancelled", "version": 2 }`

---

### `POST /api/v1/expenses/:id/dispute`
Marks an expense as `disputed` for household discussion.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "reason": "I did not consume the milk and eggs in this order"
}
```
- **Response `200 OK`:** `{ "id": "...", "status": "disputed" }`

---

### `POST /api/v1/expenses/:id/resolve`
Ends a dispute and returns the expense to `active`, so it counts in balances again. Disputed expenses are left out of balances. Only the person who raised the dispute or an admin can do this. Optional body: `{ "reason": "..." }`.

---

### `GET /api/v1/expenses/:id/receipt`
Returns `{ "url": "..." }`, a fresh link to the receipt. See section 13.2.

---

### `POST /api/v1/expenses/:id/comments`
Appends a discussion message to an expense.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "body": "Receipt uploaded; let me know if anyone wants to adjust."
}
```
- **Response `201 Created`:** Created comment record.

---

## 8. Balances & Settlement Suggestions

### `GET /api/v1/households/:householdId/balances`
Calculates the caller's own net balance from active expenses and confirmed settlements. `balances` holds only the caller, and `suggestions` only the transfers they would send or receive.

- **Auth Required:** Bearer Token (Household Member)
- **Response `200 OK`:**
```json
{
  "balances": [
    {
      "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
      "paidMinor": "65000",
      "owedSharesMinor": "32500",
      "settlementsSentMinor": "0",
      "settlementsReceivedMinor": "0",
      "netBalanceMinor": "32500",
      "user": { "userId": "e4b6c93d-...", "displayName": "Ahmed", "status": "active" }
    }
  ],
  "suggestions": [
    {
      "fromUser": "87c7bb92-05f3-421b-871c-3e2849b38d99",
      "fromUserName": "Karim",
      "toUser": "e4b6c93d-422f-45b7-a3aa-173822d36391",
      "toUserName": "Ahmed",
      "amountMinor": "32500",
      "toInstapayLink": null,
      "toInstapayUsername": null,
      "toVodafoneNumber": null
    }
  ]
}
```
*Note: A positive `netBalanceMinor` indicates the user is owed money (creditor). A negative `netBalanceMinor` indicates the user owes money (debtor).*

---

### `GET /api/v1/households/:householdId/balances/suggestions`
Returns only `suggestions`: the caller's part of the greedy minimum-transfer plan for settling the household's debts.

- **Auth Required:** Bearer Token (Household Member)
- **Response `200 OK`:** Array in the same format as `suggestions` above.

---

## 9. Settlements (Pay-back)

Settlements record real-world payments (cash, bank transfer, InstaPay) between members.
- When created, status is `"pending"`.
- Pending settlements **do not** affect balances.
- Once the recipient calls `/confirm`, status changes to `"confirmed"` and the ledger balance is updated.
- Confirming and rejecting are final. Changing the decision afterwards returns `409 SETTLEMENT_FINAL`.

---

### `POST /api/v1/households/:householdId/settlements`
Initiates a settlement payment.

- **Auth Required:** Bearer Token (Household Member)
- **Body:**
```json
{
  "fromUser": "87c7bb92-05f3-421b-871c-3e2849b38d99",
  "toUser": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "amountMinor": 32500,
  "currency": "EGP",
  "method": "instapay"
}
```
- `method` is optional and says how it was paid.
- **Response `201 Created`:** Created settlement with status `"pending"`.

---

### `GET /api/v1/households/:householdId/settlements`
Lists the settlements the caller sent, received or recorded. Sync returns the same ones.

- **Auth Required:** Bearer Token (Household Member)
- **Response `200 OK`:** Array of settlement objects.

---

### `PATCH /api/v1/settlements/:id`
Sets how a payment was made, for example `{ "method": "vodafone" }`. Only the person who recorded it can.

- **Response `200 OK`:** Updated settlement.

---

### `POST /api/v1/settlements/:id/confirm`
Recipient confirms receipt of payment.

- **Auth Required:** Bearer Token (Recipient of settlement)
- **Response `200 OK`:** `{ "id": "...", "status": "confirmed" }`

---

### `POST /api/v1/settlements/:id/reject`
Recipient or sender rejects the settlement.

- **Auth Required:** Bearer Token (Participant of settlement)
- **Response `200 OK`:** `{ "id": "...", "status": "rejected" }`

---

## 10. Household Life

### 10.1 Notes & Bulletin Board

#### `POST /api/v1/households/:householdId/notes`
- **Body:**
```json
{
  "title": "Wi-Fi Password",
  "body": "Network: Flat402, Pass: WelcomeHome2026",
  "pinned": true,
  "visibility": "all",
  "recipientId": null
}
```
- `visibility`: `"all"` or `"private"`. If `"private"`, only `recipientId` and the author can view the note.

#### `GET /api/v1/households/:householdId/notes`
Lists notes accessible to the requesting user (filtered server-side for private notes).

#### `PATCH /api/v1/notes/:id`
Edits `title`, `body` or `pinned` (author only). Send `baseVersion` to detect conflicting edits.

#### `POST /api/v1/notes/:id/read`
Records a read-receipt (`note_reads`).

#### `DELETE /api/v1/notes/:id`
Deletes note (author or admin only).

---

### 10.2 Chores & Automatic Rotation

#### `POST /api/v1/households/:householdId/chores`
Creates a recurring chore with an ordered rotation list.
- **Body:**
```json
{
  "title": "Take out trash & recycling",
  "description": "Sunday and Wednesday night",
  "frequency": "weekly",
  "rotationUserIds": [
    "e4b6c93d-422f-45b7-a3aa-173822d36391",
    "87c7bb92-05f3-421b-871c-3e2849b38d99"
  ],
  "firstDueOn": "2026-11-01T20:00:00.000Z"
}
```
- `frequency`: `"daily"`, `"weekly"` (default), `"biweekly"` or `"monthly"`.

#### `GET /api/v1/households/:householdId/chores`
Lists chores configured for the household.

#### `GET /api/v1/households/:householdId/chores/assignments`
Lists active and past chore assignments.

#### `PATCH /api/v1/chores/assignments/:id`
Marks assignment as `"completed"` or `"skipped"`. Either way, the next assignment goes to the next person in the rotation who still lives there, due on the next date by `frequency` that is not already past. Repeating the call changes nothing.
- **Body:**
```json
{
  "status": "completed"
}
```

---

### 10.3 Shopping List & Conversion to Expenses

#### `POST /api/v1/households/:householdId/shopping`
Adds an item to the household shopping list.
- **Body:**
```json
{
  "name": "Dishwasher pods",
  "qty": "1 pack"
}
```

#### `GET /api/v1/households/:householdId/shopping`
Lists shopping items.

#### `PATCH /api/v1/shopping/:id`
Updates `name`, `qty` or `isBought` (`{ "isBought": true }`). Send `baseVersion` to detect conflicting edits; marking an item bought always succeeds.

#### `DELETE /api/v1/shopping/:id`
Removes an item from the list.

#### `POST /api/v1/households/:householdId/shopping/to-expense`
Converts shopping items into a single active split expense and takes them off the list, in one atomic transaction. If any item was already converted or removed, nothing happens and it returns `409 ITEMS_UNAVAILABLE`.
- **Body:**
```json
{
  "itemIds": [
    "4d88e40f-7b0b-46e3-82a0-4ff66a4ef314",
    "d0e6538d-0453-4886-9a2c-aef649be2df9"
  ],
  "payerId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "amountMinor": 24000,
  "participantIds": [
    "e4b6c93d-422f-45b7-a3aa-173822d36391",
    "87c7bb92-05f3-421b-871c-3e2849b38d99"
  ]
}
```

---

### 10.4 Polls & Voting

#### `POST /api/v1/households/:householdId/polls`
- **Body:**
```json
{
  "question": "Which internet speed upgrade should we get?",
  "options": ["100 Mbps (500 EGP)", "200 Mbps (800 EGP)"],
  "closesAt": "2026-11-05T23:59:59.000Z"
}
```

#### `GET /api/v1/households/:householdId/polls`
Lists polls, options, and vote counts.

#### `POST /api/v1/polls/:id/vote`
Casts or updates the user's vote (single-vote enforcement).
- **Body:**
```json
{
  "pollOptionId": "7c980332-9c3a-4efb-8664-df8491c49ae1"
}
```

---

#### `POST /api/v1/polls/:id/close`
Closes a poll now (creator or admin). Voting after a poll closes, here or at `closesAt`, returns `409 POLL_CLOSED`.

---

### 10.5 Away Periods

#### `POST /api/v1/households/:householdId/away-periods`
Records dates when a member will be away (used by clients to exempt members from splits or pause chore assignments).
- **Body:**
```json
{
  "startsOn": "2026-12-01T00:00:00.000Z",
  "endsOn": "2026-12-15T00:00:00.000Z"
}
```

#### `GET /api/v1/households/:householdId/away-periods`
Lists away periods for the household.

---

### 10.6 Recurring Expenses

#### `POST /api/v1/households/:householdId/recurring`
Creates an expense automatically on a schedule. The daily job adds each one on its date in the household's time zone.
- **Body:** the same fields as an expense, plus:
```json
{
  "title": "Rent",
  "amountMinor": "900000",
  "payerId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
  "participants": [{ "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391" }],
  "rrule": "FREQ=MONTHLY;BYMONTHDAY=1",
  "startsOn": "2027-01-01"
}
```
- `rrule` supports `FREQ` (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`), `INTERVAL`, `BYDAY` (weekly) and `BYMONTHDAY` (`1`-`31`, or `-1` for the last day). In a shorter month, the expense falls on the last day.
- If the payer leaves, or anyone in a percentage or exact split does, the template is paused (`active: false`).

#### `GET /api/v1/households/:householdId/recurring`
Lists templates, soonest first. Only the payer sees every entry in `participants`; others see their own, with `splitHidden: true`, and can't change the payer or split (`403 SPLIT_HIDDEN`).

#### `PATCH /api/v1/recurring/:id`
Edits a template. `{ "active": false }` pauses it; resuming skips the dates missed while paused.

#### `DELETE /api/v1/recurring/:id`
Deletes a template. Expenses it already created stay.

---

## 11. Offline-First Sync Protocol

The sync engine uses an idempotent operation queue for writes (`push`) and an append-only change log cursor for reads (`pull`).

### `POST /api/v1/sync/push`
Pushes a batch of up to 50 offline operations created by the client.
- **Idempotency:** Each operation has an `operationId`. The server stores a SHA-256 hash of the payload in `sync_operations`. Re-sending an identical operation returns `status: "duplicate"`.
- **Operations:** `create`, `update` and `delete` for `expense`, `settlement`, `note` and `shopping_item`, with the same fields and rules as the REST routes.
  - Deleting an `expense` cancels it, because the ledger keeps its history.
  - Update a `settlement` with `{ "status": "confirmed" }` or `{ "status": "rejected" }`.
- **Failures:** `rejected` results carry `code` and `error`. If `retryable` is `true`, the server failed: keep the operation and send it again.
- **Conflict Handling:** Updates check `baseVersion`. Stale updates return `status: "conflict"` alongside the current server state without failing the rest of the batch.

- **Body:**
```json
{
  "operations": [
    {
      "operationId": "651639d1-03ec-4903-8d59-57ef9a5ae310",
      "householdId": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
      "entityType": "expense",
      "entityId": "7ca641e7-fbcf-4a39-a78b-30eb8a2e70e9",
      "op": "create",
      "baseVersion": 0,
      "payload": {
        "title": "Milk",
        "amountMinor": 3500,
        "payerId": "e4b6c93d-422f-45b7-a3aa-173822d36391",
        "participants": [
          { "userId": "e4b6c93d-422f-45b7-a3aa-173822d36391" }
        ]
      }
    }
  ]
}
```

- **Response `200 OK`:**
```json
{
  "results": [
    {
      "operationId": "651639d1-03ec-4903-8d59-57ef9a5ae310",
      "status": "applied",
      "version": 1
    }
  ]
}
```

---

### `GET /api/v1/sync/pull?cursor=N`
Fetches incremental changes from the household `change_log`.

- **Query Parameters:**
  - `cursor` (optional string): `nextCursor` from the previous response. Omit it to start from the beginning.
- **Response `200 OK`:**
```json
{
  "changes": [
    {
      "seq": "1042",
      "householdId": "2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3",
      "entityType": "shopping_item",
      "entityId": "7ca641e7-fbcf-4a39-a78b-30eb8a2e70e9",
      "op": "upsert",
      "version": 1,
      "createdAt": "2026-10-29T21:20:00.000Z",
      "data": { "id": "7ca641e7-...", "name": "Milk", "version": 1 }
    }
  ],
  "nextCursor": "1042",
  "hasMore": false,
  "householdIds": ["2d1c6762-b91c-4ce1-a3f2-cbe8a3a242f3"],
  "resyncRequired": false
}
```
- `data` is the entity's current state, or `null` when `op` is `"delete"`. Several changes to one entity are combined.
- Pull again while `hasMore` is `true`.
- `householdIds` lists the user's current households. Drop local data for any other.
- When `resyncRequired` is `true`, the log can't bring this client up to date: it was offline for over 90 days, or the user just joined a household. Load a snapshot of every household.

### `GET /api/v1/sync/snapshot/:householdId`
Returns everything in one household: `household`, `members`, `expenses`, `settlements`, `notes`, `shoppingItems`, `chores`, `choreAssignments`, `polls`, `awayPeriods`, `recurringExpenses` and a `cursor`.
- Expenses come 500 at a time. While `nextExpenseId` is not `null`, request `?afterExpenseId=<nextExpenseId>`; those pages contain only expenses.
- Then continue pulling from `cursor`. With several households, use the lowest one.

---

## 12. Device & Push Notification Tokens

### `POST /api/v1/devices`
Registers or refreshes a Firebase Cloud Messaging (FCM) token for push notifications.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "fcmToken": "fcm_token_string_here_min_10_chars",
  "platform": "android",
  "language": "ar"
}
```
- Supported `platform` values: `"android"`, `"ios"`, `"web"`.
- `language` is what notifications on this phone are written in: `"en"` or `"ar"`. When it is missing, a new phone gets English and a known one keeps its language. Register again when the person changes it.
- **Response `201 Created` or `200 OK`:**
```json
{
  "message": "Device registered",
  "id": "2bc8ec10-2b99-4d6b-b4a1-054593856230"
}
```

### `DELETE /api/v1/devices`
Removes a token. Call it on sign-out with `{ "fcmToken": "..." }`.

#### What is sent
Nobody is notified about their own actions, and repeating a request that changes nothing sends nothing. The server needs `FCM_SERVICE_ACCOUNT_JSON`; without it nothing is sent.

| Event | Who is told |
|---|---|
| Expense added, cancelled, or changed in a way that moves money | Its payer, creator and participants. After a change, also those it no longer includes. |
| Expense disputed | Its payer and creator |
| Dispute resolved | Payer, creator, participants and whoever disputed it |
| Comment added | Payer, creator, participants and earlier commenters. The text is not included. |
| Recurring expense created | Its payer and participants, once per bill even when several missed runs are caught up |
| Payment recorded | The recipient is asked to confirm it. The payer is told if someone else recorded it. |
| Payment confirmed, rejected or withdrawn | The other party |
| Note addressed to someone | That person. The text is not included. |
| Chore assigned | The assignee, with the due date |
| Chore due today | The assignee, from the daily job |
| Poll created | Everyone else in the household |
| Someone joined, or came back | Everyone else in the household. `id` is the new member's user id. |

Except for disputes, expense notifications skip people who have left the household. `data` always holds `type` (`expense`, `settlement`, `note`, `chore_assignment`, `poll` or `member`), `id` and `householdId`.

---

## 13. Receipt & File Uploads

### 13.1 Built-in Camera Capture Web Tool
A mobile-friendly camera capture tool is available at:
`GET /camera`

Features:
- Accesses rear camera (`facingMode: "environment"`) for receipts and front camera for avatars.
- Client-side auto-compresses photos to JPEG (0.75 quality) on HTML `<canvas>` to guarantee size $\le 500$ KB.
- Uploads directly via `/api/v1/uploads/direct` or `/api/v1/auth/me/avatar`.

For native Android Jetpack Compose camera capture code, see [`docs/android-camera-integration.md`](file:///home/abdo-bahig/Desktop/Catoza%20Backend/Catoza%20Backend/docs/android-camera-integration.md).

---

### 13.2 Private Receipts
Receipts are private. Every `receiptUrl` in a response is a link that works for 15 minutes without a token, and may redirect to storage. If a cached link has expired (`403 INVALID_LINK`), get a new one from `GET /expenses/:id/receipt`. Links can be sent back unchanged when creating or editing an expense. Avatars are public.

---

### `POST /api/v1/uploads/direct`
Directly receives a base64-encoded image captured by a camera or image picker.
- Size limit: `RECEIPT_MAX_BYTES`, **500 KB** by default. The file must really be a JPEG, PNG or WebP image.
- Storage: Uploads to Cloudflare R2 (S3-compatible bucket `catoza`) when credentials are set; falls back to local disk (`/uploads/...`) in development.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQSkZJRg...",
  "type": "receipts",
  "filename": "receipt_camera_snap.jpg"
}
```
- Supported `type` values: `"receipts"`, `"avatars"`.
- **Response `201 Created`:**
```json
{
  "url": "/uploads/receipts/f8a1...-receipt_camera_snap.jpg?exp=...&sig=...",
  "fileKey": "receipts/f8a1...-receipt_camera_snap.jpg",
  "sizeBytes": 215400,
  "contentType": "image/jpeg"
}
```

---

### `POST /api/v1/uploads/receipt`
Requests an upload target URL / metadata for receipt images. Generates an S3 pre-signed upload URL for Cloudflare R2. Enforces a **500 KB limit** to keep storage within free-tier quotas.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "filename": "receipt_oct29.jpg",
  "contentType": "image/jpeg",
  "sizeBytes": 245100
}
```
- Allowed types: `image/jpeg`, `image/png`, `image/webp`.
- `sizeBytes` is required. The upload must be a `PUT` with exactly that size and `Content-Type`, within 10 minutes, or storage refuses it.
- Set the expense's `receiptUrl` to the returned `publicUrl`.
- **Response `200 OK`:**
```json
{
  "uploadUrl": "https://002a043468f0003307e86563ada4b83e.r2.cloudflarestorage.com/catoza/receipts/...?...X-Amz-Signature=...",
  "fileKey": "receipts/7f918e...-receipt_oct29.jpg",
  "publicUrl": "/uploads/receipts/...?exp=...&sig=...",
  "maxSizeBytes": 524288,
  "allowedTypes": ["image/jpeg", "image/png", "image/webp"]
}
```

---

### `POST /api/v1/uploads/avatar`
Requests upload target metadata for a profile picture.

- **Auth Required:** Bearer Token
- **Body:**
```json
{
  "filename": "profile.jpg",
  "contentType": "image/jpeg",
  "sizeBytes": 150000
}
```
- **Response `200 OK`:** Same schema as receipt upload with `avatars/` path.

---

## 14. Internal Cron & Automation

### `GET` or `POST /api/v1/internal/cron/daily`
Triggered automatically once daily by Vercel Cron (schedule: `0 4 * * *`). Performs database maintenance:
1. Creates recurring expenses that are due, including any missed, and advances `nextRunOn`. Running it twice never creates one twice.
2. Reminds people about chores due today in the household's time zone. Running it twice never reminds twice.
3. Prunes `sync_operations` records older than 30 days.
4. Prunes `change_log` entries older than 90 days, expired sessions and old rate-limit counters.

- **Auth Required:** `Authorization: Bearer <CRON_SECRET>` or `x-cron-secret: <CRON_SECRET>`
- **Response `200 OK`:**
```json
{
  "success": true,
  "timestamp": "2026-10-30T04:00:00.000Z",
  "results": {
    "recurringProcessed": 2,
    "recurringFailed": 0,
    "choreReminders": 3,
    "sessionsPruned": 4,
    "syncOperationsPruned": 145,
    "changeLogPruned": 320
  }
}
```
