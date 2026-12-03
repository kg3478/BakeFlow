# BakeFlow ERP — Security Design

## 1. Security Overview

BakeFlow implements a defense-in-depth approach with multiple independent security layers. No single failure can compromise tenant data or system integrity.

---

## 2. Authentication Architecture

### Dual Authentication Paths

| User Type | Method | Token |
|-----------|--------|-------|
| Bakery Owner | Google OAuth 2.0 ID Token + Password | JWT (7 days) |
| Employee | Username + bcrypt password | JWT (7 days) |
| Platform Admin | Google OAuth 2.0 ID Token + ADMIN_PASSWORD | JWT (7 days) |
| Public API | SHA-256 API Key | No session token |

### JWT Token Payload
```json
{
  "role": "owner | admin | employee | platform_admin",
  "name": "User Name",
  "email": "user@example.com",
  "tenantId": "uuid",
  "userId": "uuid",
  "iat": 1234567890,
  "exp": 1234567890
}
```

### Password Security
- bcrypt with cost factor 12 (industry standard)
- Production environment validates JWT_SECRET is 32+ characters
- Production environment blocks default/insecure ADMIN_PASSWORD values
- Password reset is by **email code** (Build 6 — the WhatsApp OTP reset was removed end to end): 6-digit, SHA-256 hashed at rest, 10-minute expiry, 5-attempt cap, 60-second resend cooldown, purpose-scoped (`password_reset`) so signup codes and reset codes can never cross. The request endpoint answers identically for known and unknown emails (no user enumeration).
- Self-serve activation gates (Build 6): a bakery is created only after Google identity + verified email + a paid ₹1 validation order; activation itself creates the owner account with the bcrypt-hashed password from the form and clears the tenant record's temporary copy.
- Legacy employee login fallback (default passwords derived from an employee index) was **removed** in December 2026 — employee login now succeeds only against a real database account, and fails closed otherwise
- `/api/gemini-status` requires a `platform_admin` token and returns no key material (previously public with a masked key fragment)
- Stored-XSS: every user-content render in the app and the admin console passes through an `esc()` escaping helper

---

## 3. Rate Limiting

Custom in-memory sliding-window rate limiter (no external package):

```
Auth endpoints: 20 requests per 15 minutes per IP address
```

Implementation: `Map<IP, timestamp[]>` cleaned every 5 minutes. Prevents brute-force login attacks without requiring Redis.

> **Proxy note:** the server sets `app.set('trust proxy', 1)` so `req.ip` is the real visitor IP behind Render's proxy. Without it, every visitor shared the proxy's single bucket and 20 failed logins anywhere locked out everyone (fixed December 2026).

> **Config exemption:** `GET /api/auth/config` is exempt from the auth limiter — it returns only the public Google client ID, and a tripped limiter otherwise silently removes the Google sign-in button itself (the pages fetch this config to render it). Both sign-in pages also retry the Google button initialisation for ~15 seconds and show a visible fallback message if Google's script cannot load, rather than failing silently (fixed December 2026).

---

## 4. Multi-Tenant Data Isolation

### Mechanism
Every database table (except PlatformAdmin) has a `tenantId` column (foreign key to Tenant).

A Prisma **query extension** in `sheetsClient.js` reads `tenantId` from `AsyncLocalStorage` and automatically appends `WHERE tenantId = X` to every:
- `findMany()`
- `findFirst()`
- `count()`
- `create()` (sets tenantId on the data)
- `update()`
- `deleteMany()`

### Why This Is Architecturally Secure
- **No route-level bypass**: No route manually passes tenantId — it's always injected automatically
- **Extension-level enforcement**: Cannot be accidentally skipped in a new route
- **Admin routes**: Platform admin endpoints require a `platform_admin` JWT; their cross-tenant operations use direct `db.prisma.*` calls with explicit tenant filters

---

## 5. Role-Based Access Control (RBAC)

| Role | Permissions |
|------|-------------|
| `owner` | Full access to all ERP modules + team management |
| `admin` | Same as owner except cannot manage other admins |
| `employee` | Inventory, billing, CRM — no team management, no export |
| `platform_admin` | Platform Admin console only; cannot access ERP modules |

Implementation via `requireRole.js` middleware:
```javascript
router.use(requireRole(['admin', 'owner'])); // Applied to /api/team, /api/export
```

---

## 6. Tenant Lifecycle Controls

### Suspended Tenants
Auth middleware checks `tenant.status === 'suspended'` on **every authenticated request** (not just login). A suspended bakery is locked out in real-time — no stale JWT sessions are valid.

### Plan-Period Enforcement
Auth middleware checks the tenant's `planExpiresAt` on every authenticated request. When a plan period end is recorded and has passed (an expired 30-day pilot, or a subscription that was not renewed), the request is rejected with `403` and code `PLAN_EXPIRED`, and the frontend shows the plan-choice wall. Tenants with `planExpiresAt = null` — every tenant onboarded before the Dec 2026 tier model — are never gated. (This replaced the old 60-day Free Beta rule, which keyed off `createdAt`.)

### Payment Gate & Billing Integrity
Self-serve onboarding reaches the admin approval queue only through a **paid** ₹1 validation order: the submission endpoint requires a signed verified-email token *and* a `BillingOrder` in `paid` state for that email, and links the order to the created tenant so it cannot be replayed. Plan activation is never taken on the browser's word — it happens only on a **signature-verified** path: the checkout callback's HMAC (`order_id|payment_id`, key secret) or the **webhook**, whose HMAC covers the exact raw request bytes (the route is mounted before the JSON parser) and is compared in constant time. Order application is **idempotent**, so webhook retries cannot double-extend a plan. Billing mode is derived from the key id's own prefix (`rzp_live_` / `rzp_test_`); the mock mode used for local testing **hard-refuses when `NODE_ENV=production`** (checkout `503`, mock-pay endpoints `404`), so a misconfigured deploy can never simulate a payment. Plans are prepaid recharges — no payment instrument is ever stored or auto-debited. The recharge-reminder sweep (docs/16) emails only the tenant's own owner address and excludes free-plan, demo and system tenants. Full design: docs/16.

### Tier Feature Gate (Ready Stock)
Feature-level gating sits on top of the plan-period gate: every `/api/stock` route resolves the tenant's plan through the single plans config (`backend/config/plans.js`) and rejects a tenant on Tier 2 (Core) with `403` and code `TIER3_REQUIRED` — Ready Stock is the Tier 3 feature set. Pilots include all features by design, and grandfathered free tenants are not feature-gated.

### Onboarding Email Verification
Self-serve onboarding requires an email OTP before a request can be submitted: 6-digit codes, 10-minute expiry, 5 attempts, 1-minute resend cooldown, stored SHA-256 hashed (code + email) and consumed on use — the approval queue therefore holds verified bakeries only.

### Pending Approval
Tenants in `status: 'pending'` (self-serve onboarding requests) cannot authenticate. They await platform admin approval.

---

## 7. API Key Security

- API keys are **never stored in plaintext**
- Raw key is generated with `crypto.randomBytes(32).toString('hex')` and shown **once** to the user
- Stored as SHA-256 hash: `crypto.createHash('sha256').update(rawKey).digest('hex')`
- On authentication: incoming key is hashed and matched against stored hash
- Compromise of the database reveals no usable API keys

---

## 8. Webhook Security

Outgoing webhook payloads are signed with HMAC-SHA256:

```javascript
const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
// Sent as: X-BakeFlow-Signature: sha256=<sig>
```

Receiving systems verify authenticity by computing the same HMAC with the shared secret. Protects against forged webhook events.

---

## 9. HTTP Security Headers

Applied globally to every response:

| Header | Value | Protection |
|--------|-------|-----------|
| X-Content-Type-Options | nosniff | MIME type sniffing attacks |
| X-Frame-Options | SAMEORIGIN | Clickjacking |
| X-XSS-Protection | 1; mode=block | XSS (legacy browsers) |
| Referrer-Policy | strict-origin-when-cross-origin | Referrer information leakage |
| Permissions-Policy | geolocation=(), camera=(self), microphone=() | Unnecessary capability access |
| Strict-Transport-Security | max-age=15552000; includeSubDomains | Forces HTTPS (HSTS) |

---

## 10. CORS Configuration

Configurable via `CORS_ORIGIN` environment variable:
- **When set**: exactly those domains (comma-separated list)
- **When unset (production)**: safe defaults — `https://bakeflow.in`, `https://www.bakeflow.in`, `https://bakeflow-6dpf.onrender.com` (localhost is added only outside production). Arbitrary origins are never reflected with credentials.

Allowed HTTP methods: `GET, POST, PUT, DELETE, OPTIONS`

Custom headers allowed: `Content-Type, Authorization, X-API-Key, X-Employee-Name, X-Employee-Email, X-Google-Token`

---

## 11. Quota Enforcement

Plan-based monthly limits enforced server-side for API-cost features:

| Feature | Free | Starter | Pro |
|---------|------|---------|-----|
| Gemini AI Scans | 30/mo | 200/mo | 1,000/mo |
| WhatsApp Messages | 50/mo | 500/mo | 2,000/mo |

Quota is calculated by counting `AuditLog` records with specific action types (`SCAN_INVOICE`, `SEND_WHATSAPP`) within the current calendar month. No separate counter — self-auditing by design.

Exceeded quota returns `HTTP 402 Payment Required` with a clear error message.

**Demo tenant protections:** the public demo is exempt from monthly plan quotas but is separately capped at 100 AI scans per day (in-memory counter), and WhatsApp sends from the demo are simulated — the invoice is marked sent and the action logged, but no message is ever transmitted.

---

## 12. Data Privacy Considerations

| Data Type | Handling |
|-----------|---------|
| Passwords | bcrypt(cost=12) — never stored or logged in plaintext |
| API Keys | SHA-256 hash only — raw key shown once, never retrievable |
| OTP codes | Stored temporarily in `User.otpCode`, cleared after verification |
| JWT secrets | Min 32 chars enforced in production |
| Session data | IP address + user agent stored for audit purposes |
| Audit logs | Immutable — no delete/update API; permanent record of all actions |

---

## 13. Known Limitations and Improvement Opportunities

| Item | Current State | Recommended Improvement |
|------|--------------|------------------------|
| OTP storage | Plaintext 6-digit code in DB | Hash the OTP before storing |
| Rate limiting | In-memory (lost on restart) | Use Redis for distributed rate limiting |
| JWT revocation | Not implemented (no blocklist) | Add Redis-backed JWT blocklist for instant revocation |
| Audit log mutability | No delete endpoint (relies on trust) | Add database-level trigger to prevent modification |
| Employee login fallback | Legacy env-based fallback passwords removed (fails closed when unset) | — (closed December 2026) |
