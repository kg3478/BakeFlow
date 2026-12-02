# BakeFlow — Future Enhancements Roadmap

**Purpose.** This is the single list of everything still left to work on — the next committed build, the Phase 2 expansion rings, deferred fixes and the polish backlog — each item with its reason and the trigger that should bring it back. When an item is built, it leaves this document and lands in the module documentation. If work is not written here, it is not planned.

**Ground rules (owner, 3 Dec 2026) — these govern every build, including everything in this document when its turn comes:**

- **Scalable.** Nothing is built in a way that needs rebuilding to grow. Foundations are laid ring-ready even when the ring itself is not built yet.
- **Full security checks.** Every build passes a security review and the attack battery before it ships — the Round 11/12 standard, not a lighter one.
- **Clean repo, no duplicity.** One source of truth for every rule, price, limit and document. Nothing is implemented or written twice.
- **Updated everywhere, in the same pass.** Code, GitHub, local copies and every affected document move together. A change that leaves a document stale is not finished.

---

## 1. Next refinement — auto-debit subscriptions (Razorpay Subscriptions)

Billing v1 is live (Build 4, 3 Dec 2026 — see `docs/16_billing_and_payments.md`): the ₹1 validation gate, plan-wall checkouts, signature-verified activation, idempotent webhooks. What v1 deliberately does **not** do is auto-debit: each period is a fresh checkout, so a bakery that forgets to renew lapses at period end.

- Move Tier 2 / Tier 3 to **Razorpay Subscriptions** (mandate-based auto-debit: UPI AutoPay / card standing instructions), with the checkout-order flow kept as the fallback for a failed mandate.
- *Why deferred:* it needs plan objects created in the owner's Razorpay account and a first live mandate authorised with the owner present — it cannot be verified end-to-end from the test rig, and v1 already makes every payment real, verified and automatic in effect.
- *Trigger:* the first paying bakeries renewing — or the first lapse of a bakery that meant to stay.

## 2. Phase 2 rings — build in the order real customers ask

These widen the product after launch; none of them blocks it, and several need post-launch data to be built well.

- **Collections ring** — a payment link on each invoice via the bakery's **own** Razorpay account (their revenue, their KYC); a webhook flips the invoice to **Paid**; pending / part-paid states give **dues tracking** with email reminders. *Why deferred:* it needs every bakery to complete its own Razorpay onboarding — a business process per bakery — and the owner scoped launch Razorpay to platform subscriptions only (3 Dec 2026). *Trigger:* bakeries asking "can my customer pay the invoice directly?" *Foundation already in place:* in-app invoice payment-status handling; the email channel for links and reminders.
- **Buying ring** — supplier directory, per-supplier price history, one-tap reorder lists generated from low-stock alerts. *Foundation:* invoice scans already store supplier names and rates, so the price history starts accumulating from the first scan.
- **Production ring** — tomorrow's bake list (custom orders + counter stock), recipe scaling, sub-recipes. *Foundation:* the cost calculator and saved orders.
- **People ring** — attendance and payroll. *Foundation:* Labour Settings already holds every employee's salary.
- **Money follow-ons** — expense ledger, GST-ready sales export for the bakery's CA.
- **Insight ring** — production vs sales vs wastage reports. *Foundation:* Ready Stock records every write-off **with its cost value** from day one, so this ring is a reporting layer, not a rebuild.

## 3. Deferred fixes and infrastructure

- **WhatsApp production fix.** The current Twilio arrangement runs on short-lived credentials the owner regenerates every few days, so email replaced WhatsApp as the launch channel (3 Dec 2026). Paths when picked up: **Twilio production sender** (least code change) · **Meta WhatsApp Cloud API direct** (lowest running cost) · **a BSP — Interakt / AiSensy / Gupshup** (fastest onboarding) — plus one pre-approved invoice message template on any path (business-initiated messages outside the 24-hour customer window require templates). *Trigger:* customers asking for WhatsApp delivery, or the owner funding a production sender.
- **Password-reset OTP by email.** Resets currently ride the WhatsApp OTP channel; the Resend mailer now exists, so reset OTPs can move to email on the same single mailer. *Trigger:* with the WhatsApp fix, or sooner if resets cause support pain.
- **Render cold starts.** The free tier sleeps after ~15 minutes idle (~1 minute wake). Parked by the owner on 1 Dec 2026. Options already priced: keep-alive pinger · Render Starter $7/mo · Railway Hobby $5/mo · Fly.io ~$2.19/mo. *Trigger:* first paying bakeries, or prospects hitting slow first loads.
- **Backup automation.** A manual full-backup script exists (`BakeFlow_Backups/backup.mjs` on the owner's machine — dumps every table to a timestamped JSON, keeps the newest 12); the owner decided on 3 Dec 2026 not to run it for now. Neon Free point-in-time recovery is only **6 hours**. Future state: scheduled automated backups with retention, and/or a Neon plan upgrade (Launch: up to 7 days PITR; Scale: up to 30 days). *Trigger:* the first paying bakery's data becoming irreplaceable — arguably the moment the first subscription is sold.
- **A human mailbox on bakeflow.in.** Sending needs no mailbox (Resend + DNS records only — no GoDaddy email purchase required). An inbox such as `support@bakeflow.in` (GoDaddy/Microsoft 365, Google Workspace, or Zoho) matters only when the owner wants to read and reply at a domain address. *Trigger:* customers replying to invoice emails, or support volume justifying it.
- **Invoice PDF attached to the email.** The launch email carries the rendered invoice in HTML; attaching the printable PDF is a later nicety.

## 4. Product polish backlog (from verified audits)

- **GST-aware price suggestion** in the calculator — needs the verified GST treatment for bakery products established first; never guess a tax rate into a pricing tool.
- **Delivery-charge line** on invoices.
- **Automatic re-costing** of catalog products when ingredient rates move — always with a review step, never silent repricing.
- **Saleable-yield costing** in the calculator (cost against what can actually be sold, not what was produced).
- **Planned-vs-actual variance** for larger bakeries.
- **Cosmetics noted in audits:** invoice-delete confirmation prompt, toast colour consistency, and the one observed ~85-second invoice scan (Gemini-side variance, 2 Dec 2026 — investigate only if it recurs).

---

*Deliberate deferrals are added here in the same pass as the decision, with reason and trigger; built items leave this document for the module docs. (Ideas considered and set aside — e.g. the restaurant / bakery-café tier, dropped 3 Dec 2026 — are recorded in `docs/14_product_tiers_and_roadmap.md`, not here: this file lists only work still to do.)*
