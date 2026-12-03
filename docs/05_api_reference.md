# BakeFlow ERP — API Reference

## Authentication

All protected endpoints require a `Bearer JWT` token in the `Authorization` header.
- Owner/Admin: Google OAuth + password
- Employee: username + password (bcrypt)
- Platform Admin: Google OAuth + ADMIN_PASSWORD
- Public API: `X-API-Key` header (SHA-256 verified)

---

## Authentication Endpoints (/api/auth)

> Rate limited: 20 requests per 15 minutes per IP

### POST /api/auth/google
Owner login via Google OAuth + password.

**Request:**
```json
{ "token": "<Google ID Token>", "password": "<bakery password>" }
```
**Response:**
```json
{
  "success": true,
  "token": "<JWT>",
  "user": { "role": "owner", "name": "...", "email": "...", "tenantId": "..." },
  "sessionId": "<UUID>"
}
```

---

### POST /api/auth/employee
Employee login via username + password.

**Request:**
```json
{ "username": "emp1", "password": "pass", "tenantId": "optional-uuid" }
```
**Response:** Same structure as /google login.

---

### GET /api/auth/employees
List all employee names for the login page (DB-first, .env fallback).

**Headers:** `X-Google-Token: <owner Google ID token>`

---

### GET /api/auth/config
Returns public config for the frontend (no auth required).

**Response:**
```json
{ "googleClientId": "...", "businessName": "BakeFlow", "businessPhone": "..." }
```

---

### POST /api/auth/request-access/otp
Onboarding step 1: email a 6-digit verification code (Resend). Codes are stored SHA-256 hashed, expire in 10 minutes, allow 5 attempts, and a resend is rate-limited to one per minute per email. An email that already has a bakery or a pending request gets `409`.

**Request:** `{ "email": "owner@gmail.com" }`
**Response:** `{ "success": true, "message": "..." }` · `503` when email is not configured on the server.

---

### POST /api/auth/request-access/verify-otp
Onboarding step 2: check the code. On success the code row is marked `verifiedAt` and the response carries a signed `otpToken` (15 minutes) binding the verification to the payment and submission steps. The code is consumed only when the request is created.

**Request:** `{ "email": "owner@gmail.com", "otp": "123456" }`
**Response:** `{ "success": true, "otpToken": "..." }` · `400` for an incorrect, expired or attempt-capped code.

---

### POST /api/auth/request-access/payment-order
Onboarding step 3: create the ₹1 validation payment (amount from the plans config). Requires the `otpToken` from step 2. Returns everything the checkout needs; `mock: true` means the server has no payment keys and the payment is simulated (never in production).

**Request:** `{ "email": "owner@gmail.com", "otpToken": "..." }`
**Response:** `{ "success": true, "orderId": "...", "razorpayOrderId": "...", "amount": 100, "currency": "INR", "keyId": "rzp_live_...", "mock": false }`

---

### POST /api/auth/request-access
Onboarding step 4 — the only step that creates anything, gated on BOTH the verified-email token AND a completed ₹1 validation payment. An unpaid or replayed payment creates nothing. On success the bakery is created **active** on the `pilot` (Free Trial) plan with `planExpiresAt` = payment + 30 days, its owner account is created from the form password, default settings are seeded, and an activation email is sent (Build 6 auto-activation — no approval step).

**Request:**
```json
{ "name": "My Bakery", "email": "owner@gmail.com", "googleId": "...", "phone": "9876543210", "password": "secure123", "otpToken": "...", "paymentOrderId": "..." }
```
**Response:** `{ "success": true, "activated": true, "planExpiresAt": "...", "message": "..." }` · `402 { code: "PAYMENT_REQUIRED" }` when the payment is missing or incomplete · `400` for an invalid verification · `409` when the bakery or the payment was already used.

---

### POST /api/auth/demo
One-click public demo login. No password, no sign-up. Issues a JWT for the dedicated demo tenant; the demo tenant's sample data is wiped and reseeded on every demo login, so demo activity can never touch a real bakery. Demo logins are not written to the audit log. Demo AI scans are capped (100/day) and demo WhatsApp sends are simulated, never transmitted.

---

### POST /api/auth/password-reset/request
Password reset by email (Build 6 — replaces the removed WhatsApp OTP endpoints `/otp-request` and `/otp-verify`). Creates a purpose-scoped (`password_reset`) EmailOtp row — 6-digit code, SHA-256 hashed, 10-minute expiry, 60-second resend cooldown — and emails it via the single mailer. The response is deliberately identical whether or not the email belongs to an account, so the endpoint cannot enumerate users.

**Request:** `{ "email": "owner@gmail.com" }`
**Response:** always `{ "success": true, "message": "If an account exists for this email, a reset code has been sent." }` for a well-formed email.

### POST /api/auth/password-reset/confirm
Verifies the emailed code (attempt-capped at 5) and sets the new password (minimum 8 characters, bcrypt cost 12) on the account holding that email. The code is consumed on success and cannot be reused.

**Request:** `{ "email": "owner@gmail.com", "code": "123456", "newPassword": "..." }`
**Response:** `{ "success": true }` · `400` for an expired, incorrect or reused code, or a short password.

---

### POST /api/auth/otp-verify
Verify OTP and set new password.

**Request:** `{ "email": "...", "otp": "123456", "password": "newpass" }`

---

## Ingredients (/api/ingredients)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all active ingredients |
| POST | / | Add new ingredient |
| PUT | /:id/rate | Update ingredient rate (with history) |
| PUT | /:id/stock | Update stock quantity and min alert |
| DELETE | /:id | Soft delete ingredient |
| POST | /:id/restore | Restore soft-deleted ingredient |
| DELETE | /:id/hard | Permanently delete |
| POST | /:id/increment | Atomically add to stock quantity |
| POST | /:id/decrement | Atomically subtract from stock quantity |

**POST / Body:**
```json
{ "name": "All-Purpose Flour", "cat": "Dry", "unit": "kg", "rate": 48 }
```

---

## Packaging (/api/packaging)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all active packaging |
| POST | / | Add new packaging item |
| PUT | /:id/rate | Update rate |
| PUT | /:id/stock | Update stock + min alert |
| DELETE | /:id | Soft delete |
| POST | /:id/restore | Restore deleted |
| DELETE | /:id/hard | Hard delete |
| POST | /:id/increment | Increment stock |
| POST | /:id/decrement | Decrement stock |

---

## Products (/api/products)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all active products |
| POST | / | Add product (auto-calculates margin) |
| DELETE | /:id | Soft delete |
| POST | /:id/restore | Restore deleted |
| DELETE | /:id/hard | Hard delete |

**POST / Body:**
```json
{ "name": "Rasmalai Cake", "cat": "Fusion Cake", "emoji": "🎂", "cost": 520, "sell": 950 }
```

---

## Custom Orders (/api/orders)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all orders |
| POST | / | Create order |
| PUT | /:id | Update order |
| DELETE | /:id | Soft delete |
| POST | /:id/restore | Restore |

---

## Sales / Invoices (/api/sales)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all invoices (newest first) |
| POST | / | Create GST invoice |
| DELETE | /:id | Soft delete invoice |
| POST | /:id/send-whatsapp | Send invoice via Twilio WhatsApp (quota-enforced) |
| POST | /:id/send-email | Email the invoice via Resend — the primary invoice channel (quota-enforced). Body `{ "email": "..." }` optional; falls back to the customer record's email, else `400 no_email`. Demo sends are simulated. Sets `emailSent/emailSentAt/emailSentBy` and audit-logs `SEND_INVOICE_EMAIL` |
| POST | /:id/deduct-inventory | Mark inventory as deducted |

**POST / Body:**
```json
{
  "customerName": "Priya Sharma",
  "customerPhone": "9876543210",
  "customerCity": "Mumbai",
  "customerId": "cust-uuid",
  "items": [{ "name": "Rasmalai Cake", "qty": 1, "unitPrice": 950 }],
  "subtotal": 950,
  "discountAmt": 50,
  "gstPct": 5,
  "gstAmt": 45,
  "totalAmount": 945,
  "paymentMethod": "UPI",
  "notes": "Birthday cake"
}
```

---

## AI Invoice Scanner (/api/invoice)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /models | List available Gemini models (debug) |
| POST | /scan | Scan supplier invoice image with Gemini Vision (quota-enforced) |

**POST /scan Body:**
```json
{ "image": "<base64-encoded-image>", "mimeType": "image/jpeg" }
```

**Response:**
```json
{
  "items": [
    { "name": "Amul Butter Unsalted", "quantity": 2, "unit": "pack", "unitPrice": 170, "totalPrice": 340, "packSize": 500, "packUnit": "g" }
  ],
  "count": 1
}
```

---

## Customers / CRM (/api/customers)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all customers (with self-healing stats recalculation) |
| POST | / | Add customer |
| PUT | /:id | Update customer details |
| DELETE | /:id | Soft delete customer |

**POST / Body:**
```json
{
  "name": "Priya Sharma",
  "phone": "9876543210",
  "email": "priya@example.com",
  "city": "Mumbai",
  "address": "...",
  "notes": "Prefers eggless cakes"
}
```

---

## Team Management (/api/team)

> Requires owner or admin role

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all users (employees + owner) |
| POST | / | Create employee account |
| PUT | /:id | Update employee (name, role, active, password reset) |
| DELETE | /:id | Soft delete employee |
| GET | /sessions | All login sessions (last 90 days) |
| GET | /sessions/:userId | Sessions for a specific employee |
| POST | /logout | Record logout time for session |
| POST | /change-own-password | Change own password |

---

## Audit Log (/api/audit)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | Get all audit log entries for tenant |

---

## Settings (/api/settings)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | Get all settings for tenant |
| POST | / | Upsert a setting (key + value JSON) |

**Known setting keys:** `labour`, `overhead`, `webhook`

**Labour setting value:**
```json
{
  "roles": [
    { "role": "Baker", "staffCount": 2, "monthlySalary": 30000 },
    { "role": "Cake Decorator", "staffCount": 1, "monthlySalary": 35000 },
    { "role": "Production Helper", "staffCount": 2, "monthlySalary": 18000 }
  ],
  "workingDays": 26,
  "workingHours": 8,
  "productiveTimePct": 75
}
```
The calculator derives one blended hourly rate from this: total monthly labour cost ÷ (total staff × working days × hours/day × productive %). See Module 14 in the Module Specifications for the full costing model.

---

## API Keys (/api/api-keys)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | / | List all API keys (masked) |
| POST | / | Generate new API key (returned raw once only) |
| DELETE | /:id | Revoke API key |

---

## Data Export (/api/export)

> Requires owner or admin role. Returns CSV files.

| Method | Endpoint | Output File |
|--------|----------|-------------|
| GET | /ingredients | ingredients_export.csv |
| GET | /packaging | packaging_export.csv |
| GET | /products | products_export.csv |
| GET | /sales | sales_export.csv |
| GET | /customers | customers_export.csv |

---

## Platform Admin (/api/admin)

> Requires platform_admin role (Google account matching PLATFORM_ADMIN_EMAIL)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /tenants | List all bakery tenants with stats |
| POST | /tenants | Onboard a new bakery tenant |
| PUT | /tenants/:id/suspend | Suspend bakery |
| PUT | /tenants/:id/reactivate | Reactivate bakery |
| PUT | /tenants/:id/approve | Approve pending onboarding request (idempotent). Approval starts the tenant's plan period: the 30-day all-features pilot by default, or a paid plan when the body names one (`{ "plan": "tier2" }`) |
| PATCH | /tenants/:id/plan | Set a tenant's plan and/or period end — comps, extensions, manual renewals. Body (any of): `{ "plan": "tier2" }`, `{ "extendDays": 30 }`, `{ "planExpiresAt": "<ISO date>" }`. `{ "plan": "free" }` keeps the bakery on **free mode** — free-plan quotas, period end cleared, never expiry-gated (owner override for chosen bakeries; admin-only, never self-serve). Audit-logged as `ADMIN_PLAN_CHANGE` |
| PUT | /tenants/:id/reset-password | Reset a bakery owner's password (bcrypt-hashed; passwords can never be read back) |
| DELETE | /tenants/:id | Permanently delete a tenant and all its data (admin UI requires typing the exact bakery name) |
| GET | /metrics | Platform totals (tenant count, invoice count, etc.) |
| GET | /stats | Full platform usage stats + per-bakery API cost estimates |

---

## Public REST API (/v1)

> Authenticated via `X-API-Key` header. No JWT required.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /products | Product catalog for this bakery (cost and margin are deliberately NOT exposed) |
| GET | /stock | Ingredient + packaging stock levels |
| POST | /orders | Place an order (creates SalesInvoice + fires webhook) |
| GET | /orders/:invoiceNumber/status | Check order status |

**POST /orders Body:**
```json
{
  "customerName": "Priya Sharma",
  "customerPhone": "9876543210",
  "customerCity": "Mumbai",
  "items": [{ "name": "Rasmalai Cake", "unitPrice": 950, "qty": 1 }],
  "notes": "Birthday order"
}
```

---

## Plans (/api/plans)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/plans | Public plan catalogue — pilot, Tier 2 (Core, ₹999/mo, launch anchor ₹2,999) and Tier 3 (Live Bakery, ₹1,999/mo, anchor ₹4,999) with quotas and feature lists. Read from the single plans config (`backend/config/plans.js`); the signup page and the plan-choice wall render from it |

**Plan-period gate:** when a tenant's `planExpiresAt` has passed, every authenticated `/api` request answers `403` with `{ "code": "PLAN_EXPIRED", "planExpired": true, "plan": "...", "planExpiresAt": "..." }`. The frontend turns this into the plan-choice wall. Tenants with no `planExpiresAt` (grandfathered) are never gated.

---

## Health Check

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | /api/health | Server + DB status check |
| GET | /api/gemini-status | Gemini diagnostic — **platform_admin only**; returns model test results and never any key material |

---

## Webhook Events

BakeFlow fires `POST` requests to the tenant's configured webhook URL.

**Event: order.placed**
```json
{
  "event": "order.placed",
  "tenantId": "uuid",
  "timestamp": 1234567890,
  "data": {
    "invoiceNumber": "INV-0042",
    "customerName": "Priya Sharma",
    "totalAmount": 950,
    "items": [...]
  }
}
```

**Verification:** Check `X-BakeFlow-Signature: sha256=<hmac>` using the webhook secret.

## Ready Stock (/api/stock) — Tier 3

Finished-goods batches, the retail register and returns (full design: docs/15). Every route is behind the Tier 3 gate: a tenant on Tier 2 (Core) receives `403 {success: false, code: 'TIER3_REQUIRED'}`; pilots and grandfathered free tenants pass.

| Method | Path | Purpose |
|---|---|---|
| GET | /stock | Board: tracked products with batches, availability, expiry states, low-stock flags, expiring/expired summary |
| POST | /stock/produce | Create a batch `{productId, qty, unitCost?, producedDate?, shelfLifeDays?, consume?, consumePackaging?}` — consume lists deplete ingredients/packaging at production, clamped at on-hand and reported |
| POST | /stock/:batchId/cut | `{targetProductId, qty, piecesPerUnit}` — convert units into another product; cost splits proportionally; expiry is the earlier of source life and target shelf life |
| POST | /stock/:batchId/write-off | Write off the batch remainder; qty + ₹ cost recorded on the batch and in the audit log |
| POST | /stock/retail/stock-in | `{productId, qty, buyRate?}` — top up a retail item's register, blending the buy rate |
| GET | /stock/returns | Recent returns (latest 100) |
| POST | /stock/returns | `{invoiceId, lines: [{productId? \| name, qty}]}` — retail restocks; food writes off against its original batch; returns the refund total |

Related: `POST /api/sales` depletes stock-tracked lines FEFO at creation, stores `allocations` on each such line, and returns `stock: {lines, shortfalls}` (oversell warns, never blocks). `POST /api/products` accepts `trackStock`, `shelfLifeDays`, `isRetail`, `lowStockAt`; `PATCH /api/products/:id` updates any product field. `POST /api/auth/demo` accepts `{view: 'live'}` for the Tier 3 demo tenant (default `'core'`).

## Billing (/api/billing) — Razorpay

Full design: docs/16. Amounts always come from the plans config (`backend/config/plans.js`), never from the request. An order is applied exactly once, and only through a signature-verified path.

| Method | Path | Purpose |
|---|---|---|
| POST | /billing/checkout | `{planId: 'tier2' \| 'tier3'}` → BillingOrder + Razorpay order for the signed-in bakery (demo tenants refused; `mock: true` when the server has no payment keys) |
| POST | /billing/verify | `{razorpay_order_id, razorpay_payment_id, razorpay_signature}` — applies the plan only when the HMAC signature verifies |
| POST | /billing/mock-pay | Test-rig only (mock mode + non-production): simulates a completed payment; `404` in production |
| GET | /billing/status | The tenant's plan, expiry, days remaining, billing mode and last 10 orders |
| POST | /billing/webhook | Razorpay server-to-server events (`payment.captured`, `order.paid`, `payment.failed`); raw-body HMAC verified with `RAZORPAY_WEBHOOK_SECRET`; mounted before the JSON parser and outside JWT auth by design — the signature is the authentication |

## Recharge reminders

Plans are prepaid (docs/16): a sweep in `backend/services/reminders.js` runs every 6 hours (and 5 minutes after boot) emailing bakeries at the 3-day and 1-day marks before `planExpiresAt`. It can also be run on demand:

| Method | Path | Purpose |
|---|---|---|
| POST | /admin/plan-reminders/run | Platform admin only. Runs the reminder sweep now; returns `{ scanned, sent3, sent1, skipped }`. Dedupe is by per-tenant expiry stamps, so repeat runs send nothing twice |
