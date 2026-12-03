# BakeFlow ERP — Product Tiers & Roadmap

> **Decision record — 3 December 2026 (final model).** BakeFlow is sold in three pricing tiers. The free tier is a genuine pilot: **every feature is unlocked for one month**, so a bakery discovers from real use what it actually needs — then it either stops, or subscribes to the tier that fits. One engine underneath; depth is a dial, never a different product.

---

## The Three Tiers (pricing)

| | **Tier 1 — Free Trial** | **Tier 2 — Base** (paid) | **Tier 3 — Advanced** (paid) |
|---|---|---|---|
| **Price** | **₹1 validation payment** for 1 month | **₹999/month** (launch pricing, shown struck through from ₹2,999) | **₹1,999/month** (launch pricing, shown struck through from ₹4,999) |
| **Features** | **ALL features — Tier 2 + Tier 3** | The complete current product | Tier 2 + Ready Stock and the Tier 3 rings |
| **Purpose** | Pilot-test the ERP with zero risk and learn what you need | For made-to-order / home bakeries | For bakeries with a counter and ready-to-sell stock |
| **After the term** | Must choose Tier 2 or Tier 3, or stop using BakeFlow | Recharges — prepaid, 30 days at a time | Recharges — prepaid, 30 days at a time |

**Why the pilot includes everything:** a home baker cannot know on day 1 whether live finished-goods stock is worth paying for. After a month of actually using it — cutting cakes into pastries, watching expiry dates — the Tier 2 vs Tier 3 choice makes itself. The pilot is the sales pitch.

**Owner free-mode override (owner, 3 Dec 2026):** from the admin panel only, the owner can keep any chosen bakery on **free mode** indefinitely — plan set to `free`, no period end, never expiry-gated, running on the free-plan quotas (30 scans / 50 WhatsApp / 50 emails a month). It is a deliberate per-bakery decision (family, friends, strategic accounts), reversible at any time from the same panel, and never something a bakery can choose for itself.

### Pilot mechanics
- **30 days** from the ₹1 payment — activation is instant at payment (Build 6), replacing both the earlier 60-day free-beta rule and the approval-triggered clock.
- Full feature access and top-level usage quotas during the pilot (AI scans at the highest plan's limits).
- On expiry, access stops at a **plan-choice screen** (the bakery's data is retained; subscribing reactivates it instantly). No silent downgrade — the owner chooses.
- The old platform-wide cap of 5 free bakeries was a beta safety valve; under a public pilot model it would block the 6th pilot signup. **Owner decision (3 Dec 2026): LIFTED** — it is removed in the tier-engine build.
- The pilot clock starts at the **₹1 payment** (Build 6 — auto-activation; there is no approval step).
- Plans are billed through **Razorpay into the platform owner's account** (see below); plan state is driven by signature-verified payments and webhooks, not by hand.
- Prices live in **one plans config** on the server (name, price, struck-through anchor price, features, quotas) that every screen reads — pricing is never hard-coded in two places.

### Onboarding verification (added 3 Dec 2026)
Onboarding runs three gates, in order, before a human spends a minute on a signup:
1. **Email OTP** — the bakery's signup email is verified with a **6-digit email OTP**. OTP rules follow the platform's existing OTP precedent, done stricter: 6 digits, 10-minute expiry, **stored hashed**, attempt-capped, resend-cooled-down, covered by the auth rate limiter. The mailer is **Resend** with the `bakeflow.in` domain verified (SPF/DKIM records on GoDaddy DNS), sender `verify@bakeflow.in`, key configured by env (`RESEND_API_KEY`).
2. **₹1 Razorpay validation payment** — a real ₹1 charge (owner's decision: "to validate everything"). It proves the bakery's payment method works and exercises the entire billing pipeline (checkout → webhook → plan state) before the pilot starts. It is disclosed to the bakery as a ₹1 validation payment. (Technical honesty: a one-off ₹1 payment validates the method and the pipeline; it does not create any auto-debit — BakeFlow plans are prepaid recharges, each period paid at its own checkout. The subscription/auto-debit model was removed entirely at the owner's direction, 3 Dec 2026.)
3. **Instant activation** — a verified + paid submission activates the bakery on the spot and starts the 30-day Free Trial clock; the platform admin approves nothing (Build 6).

**Credential handling (owner's standing rule):** no key, secret or password is ever given to the assistant — not in chat, not on a secure card. The owner enters every credential himself, directly into the target system (Render environment variables, provider dashboards), following written steps. The codebase only ever reads them from env.

---

## Feature Sets

### Tier 2 — Base (the complete current product, live today)
Ingredient & packaging inventory with low-stock alerts · cost calculator (Simple hands-on minutes + Advanced active-time labour, overhead allocation, true margin & food-cost %) · product catalog · custom orders · GST invoices with email delivery · AI supplier-invoice scanning (pack-size aware) · CRM with self-healing stats · team accounts & sessions · audit log with named, role-stamped actors · reports · CSV exports · public API + website widget · platform admin console · one-click public demo.

**Tier 1 improvement already built (3 Dec 2026):** the calculator now speaks plain words — "Batch Size" is **"How many pieces does this batch make?"** and servings moved into the cost breakdown as **"Serves how many people?"** above the per-serving cost. Labels and layout only; no formula or data changed.

### Tier 3 — Advanced (built 3 Dec 2026)
Everything in Tier 2, plus:

**Ready Stock — finished-goods inventory (Phase 1, built & tested 3 Dec 2026 — 34-check stock suite green; see docs/15)**
- **Batch-based stock**: every production creates a batch with **quantity, production date, and an expiry date** from the product's shelf-life default (pastries 2 days, cakes 3–4, breads 1–2, cookies 15; overridable per batch). Shelf life makes a single stock number meaningless — batches are the honest unit.
- **FEFO depletion** — invoices draw from the earliest-expiring batch first.
- **Cut / convert** — 1 whole cake → 6 pastries in one action; cost inherited proportionally; the new batch's expiry is the *earlier* of the source batch's remaining life and the target's shelf life — cutting never resets the clock.
- **Expiry states** on the Ready Stock board — fresh / expiring soon / expired; expired units unsellable; one-tap **Write Off** records wastage with its cost value.
- **Opt-in per product** (made-to-order items carry no stock); **overselling warns, never blocks**; **ingredients deplete at production, finished goods at sale**; every invoice line traceable to its batch and production date; a saved costing can be **"Marked as Produced"** to create the batch with its real cost.

**Retail items — non-food merchandise (owner, 3 Dec 2026)**
- A live bakery also stocks bought-and-resold items that are neither ingredients nor baked goods — **candles, party caps, poppers, toppers** and the like. They live in the same stock engine as a simple register: name, quantity in pieces, buy rate, sell price, low-stock threshold. No recipe, no production, no batches, no expiry.
- Sold as **add-on lines on any invoice** ("1 cake + 6 candles + 1 popper") or as standalone counter sales; stock depletes at sale, exactly like finished goods.

**Returns — a live-bakery flow (owner, 3 Dec 2026)**
- Counter sales come back; custom orders effectively do not — a home baker's goods are made to order, often personalised, and are not returnable in practice. That is why returns were deliberately deprioritised for Tier 2 and belong here in Tier 3.
- A return is recorded against its invoice, with the refund amount on the return record; the original invoice total is left intact for audit, and returned quantities are marked on its lines. The item's fate follows one rule: **sealed retail items restock; returned food never goes back on sale** — it is written off against its original batch with its cost recorded (the same wastage record the Insight ring will report on). A return never resets a batch's expiry, exactly as with cutting.

**Not in the launch builds (owner's correction, 3 Dec 2026): collecting payments from a bakery's customers.** No payment-link-on-invoice feature and no per-bakery Razorpay integration in the core programme — for now, Razorpay exists in this plan for exactly one purpose: **selling BakeFlow itself to bakeries** — the ₹1 validation payment and Tier 2 / Tier 3 plan recharges, all into the owner's own Razorpay account (registered under BakeFlow and his name). Invoices keep their existing in-app payment-status handling. The customer-payments idea is a good one, though — the owner has placed it in the **Phase 2 Collections ring** (below), to be built when bakeries ask for it.

**Later rings (Phase 2):** **Collections** — a payment link on each invoice via the bakery's *own* Razorpay account (their revenue, their KYC), a webhook flips the invoice to Paid, pending/part-paid states give dues tracking with email reminders · supplier directory + per-supplier price history + reorder lists · production planning (tomorrow's bake list, recipe scaling, sub-recipes) · attendance & payroll (Labour Settings already holds every salary) · production-vs-sales-vs-wastage reports · expense ledger + GST-ready sales export.

**Deliberately out of scope (decided 3 Dec 2026):** a restaurant / bakery-café tier (tables, reservations, dine-in POS) — a separate product category, dropped as too large an ask. Multi-outlet stock is also out.

---

## Razorpay Billing (platform) — built 3 Dec 2026 (Build 4; full detail in docs/16)

How bakeries pay — the ₹1 validation and Tier 2 / Tier 3 alike:
- Checkout happens on **Razorpay's hosted checkout** (card/UPI data never touches BakeFlow); the amount lands in the **platform owner's Razorpay account**.
- **The gate is absolute:** a self-serve bakery is created only with a **paid** ₹1 validation order behind it — verified email (OTP + signed token) → ₹1 payment → instant activation. Unpaid submissions are refused with `402 PAYMENT_REQUIRED` and create nothing.
- A plan activates only on a **signature-verified** payment (checkout verify, or the HMAC-verified webhook); application is **idempotent**, and purchases **stack** — 30 days added to the current period end, pilot remainder included.
- Billing is a **prepaid recharge** (Build 5, 3 Dec 2026): no auto-debit, no mandates — the subscription model was removed entirely at the owner's direction. From 3 days before expiry a countdown banner + popup in the app and two reminder emails (3-day, 1-day) prompt the recharge; the recharge modal offers both plans, and switching applies immediately with the 30 days stacked onto current validity. Lapse is automatic via `planExpiresAt`; data is never deleted.
- The admin console shows each tenant's plan and period state; `GET /api/billing/status` exposes plan, days remaining and payment history to the bakery.
- **Owner inputs:** the owner **has an activated Razorpay account in his own name, under BakeFlow** (confirmed 3 Dec 2026) and added the **live** `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` to Render himself. Remaining after the Build 4 deploy: register the webhook in the Razorpay dashboard (`https://bakeflow.in/api/billing/webhook`; events `payment.captured`, `order.paid`, `payment.failed`) and add `RAZORPAY_WEBHOOK_SECRET` to Render. Billing was developed and tested locally in mock mode only — the live keys are never exercised from the test rig; the first live charge is a real ₹1 validation. Mode is detected from the Key ID's own prefix (`rzp_live_` / `rzp_test_`), never from a label. Resend is done: `bakeflow.in` verified (DNS records at GoDaddy) and `RESEND_API_KEY` added to Render. Prices live only in the one plans config.

---

## Customer messaging — email (3 Dec 2026)

**Owner decision: invoice sending runs on email.** One mailer (Resend, `bakeflow.in` verified) powers both the onboarding OTP and invoice email — a single mailer module, no duplicated sending logic. The invoice gains `emailSent / emailSentAt / emailSentBy` tracking alongside its existing send tracking; the customer record already carries an optional `email`, and the send flow asks for one (and saves it) when missing. In the demo, invoice emails are simulated, never actually sent. Invoices remain printable/PDF-shareable as before.

---

## Demo — one demo, feature views

The public demo offers **both tiers on the login page** — two Try Demo buttons (Home Bakery · Base / Live Bakery · Advanced), each opening its own seeded demo tenant (built this way rather than as an in-app view dropdown: separate tenants keep the two datasets fully independent and reset cleanly per login). The Live Bakery demo is seeded with the reference scenario — **2 pineapple cakes produced today (dated batches, shelf life set), 1 cut into 6 pastries** — so a prospect can be walked through production → cut → two invoices → expiry board in about ninety seconds, and can feel the Tier 3 difference the Free Trial gives them for a month.

---

## Build Order (committed)

**Sequencing decision (owner, 3 Dec 2026): launch scope first, foundations ring-ready.** Everything below is built in this order; every launch build keeps the data and structure the Phase 2 rings will need (write-offs recorded with cost, scan history keeping supplier + rates, salaries already in Labour Settings), so no ring ever forces a rebuild. The rings follow afterwards, in the order real customers ask.

1. ✅ Calculator plain-words simplification — built & tested 3 Dec 2026.
2. ✅ Tier & subscription engine — built & tested 3 Dec 2026 (204 local checks green, incl. a new 32-check tier suite): 30-day all-features pilot from approval, plan-choice wall on expiry (with the launch pricing display), plan model rework, 5-bakery cap removed, admin plan controls (incl. the owner free-mode override), **email-OTP verification in onboarding**, and invoice sending by email. (The ₹1 validation step joined at Build 4 — item 4 below.)
3. ✅ Ready Stock Phase 1 (Tier 3 core) + the Live Bakery demo persona — built & tested 3 Dec 2026 (248 local checks green, incl. the new 34-check stock suite): batch stock with FEFO depletion and per-line batch trace on invoices, cut/convert, expiry states + write-off with cost, retail register, returns (retail restocks, food writes off), the Tier 3 gate for Core tenants, and the two-view demo (Home Bakery / Live Bakery) with the pineapple scenario seeded. Full detail in docs/15.
4. ✅ Razorpay billing — built & tested 3 Dec 2026 (282 local checks green, incl. the new 25-check billing suite): the ₹1 validation gate (no paid payment, no admin-queue entry — replay-proof), plan-wall checkout for Tier 2 / Tier 3 with signature-verified activation, HMAC-verified idempotent webhooks, fair renewal stacking, mock mode that hard-refuses in production. Full detail in docs/16. Remaining owner steps: `npx prisma db push` + deploy, then webhook registration + `RAZORPAY_WEBHOOK_SECRET` (steps in docs/16), then the first real ₹1 signup test.
5. ✅ Prepaid recharge model — built & tested 3 Dec 2026 (295 local checks green, incl. the new 13-check recharge suite): subscription framing removed end to end (orders are `recharge`, audit `PLAN_RECHARGED`), ≤3-day countdown banner + session popup, recharge modal with plan switching, 3-day/1-day reminder emails with stamp dedupe and automatic re-arming. Full detail in docs/16.
6. ✅ Launch surface (Build 6) — built & tested 3 Dec 2026 (309 local checks green, incl. the new 12-check email password-reset suite): public landing page at the site root, plan display names Free Trial / Base / Advanced with prices hidden on all customer surfaces (amounts stay server-side as the billing source of truth), **instant auto-activation at the ₹1 payment** (owner account + settings seeded at activation, activation email, welcome success screen — the approval step is gone), signup collects bakery name + phone + a self-set password (Google ID captured silently), and password reset moved from WhatsApp OTP to email codes.
7. Phase 2 rings, in the order real customers ask.

**Open items owned by Kartik (all do-it-himself, steps provided):** Razorpay webhook registration + `RAZORPAY_WEBHOOK_SECRET` on Render · first real ₹1 validation signup (his own payment method) · Resend account + `bakeflow.in` DNS verification + `RESEND_API_KEY` on Render (done).
