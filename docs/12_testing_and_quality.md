# BakeFlow ERP — Testing and Quality Notes

## 1. Automated Verification

The legacy in-repo test scripts (`test-admin.js`, `test-integration.js`, `test-isolation.js`) were retired in the December 2026 repository cleanup. Verification is now done with external end-to-end suites run against a local instance and against the live production deployment:

| Suite | Scope | Latest result (Dec 2026) |
|-------|-------|--------------------------|
| Demo journey simulation | Demo login, seed integrity, CRUD across all modules, WhatsApp simulation | 31/31 |
| Onboarding simulation | Admin onboard/approve, email-OTP + ₹1 payment gate, settings seeds, tenant lifecycle, pilot-expiry gate + grandfathering | 39/39 |
| Tier engine suite | Plans catalogue, 5-bakery cap removal, admin plan controls incl. owner free mode, OTP cooldown/expiry, invoice email (real + demo-simulated) | 32/32 |
| Billing suite | Key-mode derivation + payment-signature HMAC, the signup payment gate (unpaid never reaches the admin queue, replay refused), recharge checkout → plan applied, validity stacking, webhook HMAC + idempotent application, demo refused | 25/25 |
| Recharge suite | Reminder sweep (3-day + 1-day emails, one per tenant per sweep, pilot vs paid copy, free plan excluded), stamp dedupe, re-arm after recharge, plan switch at recharge applies immediately with stacking | 13/13 |
| Edge-case simulation | Quotas, trial expiry, suspension, validation errors | 22/22 |
| Audit suite | Actor attribution ("Name (Role)"), coverage across routes, audit page rendering | 30/30 |
| Logic + DOM suites | Calculator maths (both labour methods, overheads, conversions), UI rendering incl. XSS payloads | 46/46 |
| Security suite (local) | Legacy-login backdoor closed, token forgery, per-IP rate limiting | 8/8 |
| Live functional suite | Full API journey against bakeflow.in (demo tenant, self-cleaning) | 57/57 |
| Live attack battery | Default-password attempts, forged/expired/alg-none tokens, CORS reflection, admin access with a demo token, scan upload abuse | 24/24 blocked |

Local total: **309 automated checks, 0 failures** (including the 39-check Ready Stock suite — FEFO, cut maths, expiry, write-off cost, retail blending, returns, returns-net customer lifetime totals, tier gate — the 40-check onboarding suite (Build 6 auto-activation: active-at-payment, ~30-day expiry, owner created, settings seeded), the 33-check tier suite (public plans hide prices; server-side amounts verified), the 25-check billing suite, the 13-check recharge suite, the 12-check email password-reset suite (enumeration-safe request, hashed single-use codes, old WhatsApp endpoints gone), and the 10-check admin-panel render test), plus a full 16-page browser sweep of the live demo. The billing and recharge suites run entirely in mock mode: the owner's live Razorpay keys are never exercised from the test rig.

---

## 2. Health Check Endpoints

### GET /api/health
Returns server and database connectivity status:
```json
{
  "status": "ok",
  "time": "2026-09-26T10:45:00.000Z",
  "db": "connected"
}
```

### GET /api/gemini-status
Diagnostic endpoint for Gemini model availability. **Platform-admin only** — anonymous callers get 401 and other roles 403, and the response never contains key material:
```json
{
  "configured": true,
  "testResults": {
    "gemini-1.5-flash": { "status": 200, "success": true, "text": "pixel" },
    "gemini-2.0-flash": { "status": 404, "success": false, "error": "..." }
  }
}
```

---

## 3. Manual Testing Checklist

### Authentication
- [ ] Owner login with valid Google token + password succeeds
- [ ] Owner login with invalid password returns 401
- [ ] Employee login with valid username/password succeeds
- [ ] Employee login with wrong password returns 401
- [ ] Suspended tenant login returns 403
- [ ] Expired pilot tenant returns 403 PLAN_EXPIRED; grandfathered tenant (no planExpiresAt) is never gated
- [ ] Rate limiter triggers after 20 auth requests

### Inventory
- [ ] Add ingredient persists to DB
- [ ] Rate update creates rateHistory entry
- [ ] Stock increment/decrement is atomic
- [ ] Soft delete hides from GET list
- [ ] Restore makes item visible again
- [ ] Low-stock alert shows when stockQty <= minAlert

### Sales
- [ ] Create invoice with all required fields
- [ ] Invoice number is sequential and unique per tenant
- [ ] Customer stats updated on invoice creation
- [ ] Customer stats rolled back on invoice deletion
- [ ] WhatsApp send records in AuditLog
- [ ] WhatsApp quota enforced at plan limit

### AI Scanner
- [ ] Valid image returns parsed JSON items
- [ ] Quota enforced at monthly limit
- [ ] Graceful fallback when preferred model is unavailable
- [ ] Empty/invalid image returns appropriate error

### Tenant Isolation
- [ ] Tenant A cannot access Tenant B's ingredients
- [ ] Tenant A cannot access Tenant B's invoices
- [ ] Tenant A cannot access Tenant B's customers
- [ ] Tenant A cannot see Tenant B's API keys

### Platform Admin
- [ ] Non-platform-admin cannot access /api/admin
- [ ] Platform admin can list all tenants
- [ ] Approved tenant can login immediately
- [ ] Suspended tenant is locked out immediately

---

## 4. Known Issues and Limitations

| Issue | Severity | Details |
|-------|---------|---------|
| OTP stored in plaintext | Medium | User.otpCode stores raw 6-digit OTP. Should be hashed. |
| In-memory rate limiter | Low | Rate limit state lost on server restart. Acceptable for single-instance Render deployment. |
| No JWT revocation | Low | Issued JWTs valid until expiry even after account suspension (auth middleware re-checks status though). |
| Customer stats not real-time | Low | Stats recalculated on GET; not updated atomically with invoice operations (relies on self-healing). |
| Report module | Low | Frontend reports rely on client-side aggregation of invoice data. For large datasets, server-side aggregation would be more efficient. |

---

## 5. Code Quality

### Backend
- **No TypeScript** — Plain Node.js. Type safety enforced via Prisma's generated client.
- **Error handling** — All routes wrapped in try/catch; global error handler as fallback.
- **Consistent response format** — Success: `{ success: true, ...data }`, Error: `{ error: message }` or `{ success: false, error: message }`
- **Audit logging** — All state-changing operations log to AuditLog automatically.
- **Soft deletes** — Consistent pattern across all entities; no data is permanently lost by default.

### Frontend
- **~4,500 lines** in app.js — Monolithic by design (zero build step goal)
- **No framework** — Vanilla DOM manipulation
- **LocalStorage** for JWT + user state
- **Hash routing** — URL-based navigation within the SPA

---

## 6. Performance Considerations

| Area | Current Approach | Consideration |
|------|-----------------|---------------|
| Database | Neon serverless PostgreSQL | Cold starts may add ~500ms on first request |
| Images | Base64 in request body (~10 MB cap, MIME allowlist) | Large invoice images may slow scanning |
| Customer stats | Recalculated on every GET | Acceptable for small datasets; may slow with 1000+ invoices per customer |
| Rate limiter | In-memory Map | Does not scale horizontally |
| Prisma | Query extension on every query | Negligible overhead for tenant ID injection |

---

## 7. Suggested Future Enhancements

| Feature | Priority | Description |
|---------|---------|-------------|
| Unit tests | High | Jest + Supertest for route-level tests |
| TypeScript | Medium | Add type safety to backend codebase |
| Redis rate limiter | Medium | Replace in-memory limiter for horizontal scaling |
| JWT blocklist | Medium | Redis-backed JWT revocation for instant account lockout |
| Email notifications | Medium | Email invoice copies alongside WhatsApp |
| PDF invoice generation | Medium | Generate PDF invoices in-browser or server-side |
| OTP hashing | Medium | Hash OTP before storing in database |
| Analytics dashboard | Low | Enhanced reporting with charts (Chart.js) |
| Mobile app | Low | React Native companion app for on-the-go access |
| Barcode scanner | Low | Scan ingredient barcodes for faster inventory entry |
