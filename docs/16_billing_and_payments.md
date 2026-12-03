# 16. Billing & Payments (Razorpay)

How money reaches the platform. Built 3 Dec 2026 (Build 4). One service — `backend/services/billing.js` — is the only place payments are created, verified or applied; one table — `BillingOrder` — records every rupee; prices come only from `backend/config/plans.js`.

## What is charged

| Payment | Amount | When | Purpose on the order |
|---|---|---|---|
| Pilot validation | ₹1 (100 paise) | Self-serve onboarding, after email verification | `pilot_validation` |
| Core (Tier 2) | ₹999 / 30 days | Recharge — plan wall, banner or recharge modal | `recharge` |
| Live Bakery (Tier 3) | ₹1,999 / 30 days | Recharge — plan wall, banner or recharge modal | `recharge` |

## The model: prepaid recharge (owner decision, 3 Dec 2026)

BakeFlow plans work like an Indian mobile recharge, **not** a subscription. There is no auto-debit and no mandate: each payment buys 30 days of validity on Razorpay's hosted checkout (card/UPI data never touches BakeFlow), and the bakery recharges again when validity runs low. The subscription/auto-debit model was considered and **removed entirely** at the owner's direction — recharge is how the customers already think.

- **Countdown:** from 3 days before expiry, a banner sits atop the app with a live countdown (days / hours / minutes), and a once-per-session popup offers the recharge modal. The plan wall remains the 0-days state of the same system.
- **Recharge modal:** shows the current plan, the countdown, and both paid plans. Recharging the same plan or **switching** (Tier 2 ↔ Tier 3) is the same action: pay, and the new plan applies **immediately** with 30 days **added to the current validity** — remaining days always carry over.
- **Reminder emails:** the server sweeps every 6 hours and emails bakeries at the **3-day** and **1-day** marks (pilot bakeries are invited to pick a plan; paid bakeries to recharge/switch). At most one email per bakery per sweep — the most urgent unsent one. Dedupe is by stamp: `Tenant.reminder3dFor` / `reminder1dFor` hold the `planExpiresAt` value a reminder was sent for, so a recharge (new expiry) re-arms the reminders automatically. Free-plan, demo and system tenants are excluded. The sweep can also be run on demand: `POST /api/admin/plan-reminders/run`.
- **Lapse:** at expiry, access pauses at the plan wall; data is never deleted; a recharge resumes exactly where the bakery left off.

## The onboarding gate — no payment, no queue

Self-serve onboarding is four steps; the last one activates the bakery instantly (Build 6 — there is no approval step any more):

1. **Google sign-in** captures the owner identity.
2. **Email OTP** (`POST /api/auth/request-access/otp` → `verify-otp`) — a verified code marks the EmailOtp row `verifiedAt` and returns a signed 15-minute token binding the verification to the steps after it.
3. **₹1 payment** (`payment-order` → Razorpay checkout) — creates a `pilot_validation` BillingOrder; the token from step 2 is required to create it.
4. **Submission = activation** (`POST /api/auth/request-access`) — refuses with `402 PAYMENT_REQUIRED` unless the referenced order exists for that email, is unused, and is **paid**. On success it creates the tenant **already active** on the `pilot` (Free Trial) plan with `planExpiresAt` = payment + 30 days (the trial clock starts at payment), creates the owner account from the password set on the signup form, seeds the default settings (the shared `seedTenantDefaults` helper — the same seed the admin approve path uses), links the order so it can never be replayed, and sends the activation email. The admin console simply shows the new bakery, with its phone number.

The platform admin's own direct-onboard path is separate by design — it is the owner creating a bakery by hand, not a self-serve activation. The admin approve endpoint remains for legacy pending tenants and is an idempotent no-op on an already-active bakery.

## Recharge (purchase & switching)

- `POST /api/billing/checkout {planId}` (signed-in bakery; demo tenants are refused) creates the order with the amount from the plans config — never from the request.
- The browser opens Razorpay Checkout; on success it calls `POST /api/billing/verify`. The plan is applied **only** when the signature (`HMAC-SHA256` of `order_id|payment_id`, key secret) verifies.
- Independently, the **webhook** (`POST /api/billing/webhook`, raw body, HMAC-verified with `RAZORPAY_WEBHOOK_SECRET`) applies `payment.captured` / `order.paid` and records `payment.failed`. If the browser never comes back, the webhook still lands the recharge.
- **Stacking rule:** a recharge adds its 30 days to the tenant's current period end when that is in the future (pilot remainder included) — paid time never overlaps time already held, and early recharges are never shortened. Switching plans at recharge applies the new plan immediately on the same stacked validity.
- `GET /api/billing/status` returns the plan, expiry, days remaining and the last 10 orders. A `PLAN_RECHARGED` entry is written to the tenant's audit log on application.

## Idempotency & safety

- `applyPaidOrder()` applies a payment exactly once: an order already `paid` is a no-op, so Razorpay's webhook retries and a verify+webhook double-report cannot double-extend a plan.
- Webhook signatures are compared in constant time over the exact raw bytes (the route is mounted before the JSON parser for this reason).
- **Mode comes from the key itself**: `rzp_live_` → live, `rzp_test_` → test. No label env var is trusted.
- **Mock mode** (no keys configured) exists for local development and the test rig: orders are simulated and a `mock-pay` endpoint completes them. Mock mode **hard-refuses in production** (`NODE_ENV=production`): checkout endpoints return `503` and the mock-pay endpoints return `404`, so a misconfigured deploy can never fake a payment.

## Owner setup (one-time, do-it-himself)

1. `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` — already in Render (live keys, added by the owner 3 Dec 2026).
2. After the billing build is deployed: in the Razorpay dashboard create a webhook → URL `https://bakeflow.in/api/billing/webhook`, events `payment.captured`, `order.paid`, `payment.failed` → put the generated secret in Render as `RAZORPAY_WEBHOOK_SECRET`.
3. First live proof: a real self-serve signup paying the ₹1 (the first live charge is deliberate, never a test accident — the rig only ever runs mock mode).
