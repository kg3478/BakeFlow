# BakeFlow — Future Enhancements Roadmap

**Purpose.** This is the single parking lot for everything deliberately left out of the launch programme — every deferred feature, parked fix and set-aside idea, recorded at the moment it was deferred, with its reason and the trigger that should bring it back. If an item is not written here, it was not deferred — it was forgotten, and that is the failure this document exists to prevent.

**Ground rules (owner, 3 Dec 2026) — these govern every build, including everything in this document when its turn comes:**

- **Scalable.** Nothing is built in a way that needs rebuilding to grow. Foundations are laid ring-ready even when the ring itself is not built yet.
- **Full security checks.** Every build passes a security review and the attack battery before it ships — the Round 11/12 standard, not a lighter one.
- **Clean repo, no duplicity.** One source of truth for every rule, price, limit and document. Nothing is implemented or written twice.
- **Updated everywhere, in the same pass.** Code, GitHub, local copies and every affected document move together. A change that leaves a document stale is not finished.

---

## 1. Phase 2 rings — build in the order real customers ask

The launch programme (see `14_product_tiers_and_roadmap.md`) ships the tier engine, Ready Stock and subscription billing. These rings widen the product afterwards; none of them blocks a launch, and several need post-launch data to be built well.

- **Collections ring** — a payment link on each invoice via the bakery's **own** Razorpay account (their revenue, their KYC); a webhook flips the invoice to **Paid**; pending / part-paid states give **dues tracking** with email reminders. *Why deferred:* it needs every bakery to complete its own Razorpay onboarding — a business process per bakery — and the owner scoped launch Razorpay to platform subscriptions only (3 Dec 2026). *Trigger:* bakeries asking "can my customer pay the invoice directly?" *Foundation already in place:* in-app invoice payment-status handling; the email channel for links and reminders.
- **Buying ring** — supplier directory, per-supplier price history, one-tap reorder lists generated from low-stock alerts. *Foundation:* invoice scans already store supplier names and rates, so the price history starts accumulating from the first scan.
- **Production ring** — tomorrow's bake list (custom orders + counter stock), recipe scaling, sub-recipes. *Foundation:* the cost calculator and saved orders.
- **People ring** — attendance and payroll. *Foundation:* Labour Settings already holds every employee's salary.
- **Money follow-ons** — expense ledger, GST-ready sales export for the bakery's CA.
- **Insight ring** — production vs sales vs wastage reports. *Foundation:* Ready Stock records every write-off **with its cost value** from day one, so this ring is a reporting layer, not a rebuild.

## 2. Deferred fixes and infrastructure

- **WhatsApp production fix.** The current Twilio arrangement runs on short-lived credentials the owner regenerates every few days, so email replaced WhatsApp as the launch channel (3 Dec 2026). Paths when picked up: **Twilio production sender** (least code change) · **Meta WhatsApp Cloud API direct** (lowest running cost) · **a BSP — Interakt / AiSensy / Gupshup** (fastest onboarding) — plus one pre-approved invoice message template on any path (business-initiated messages outside the 24-hour customer window require templates). *Trigger:* customers asking for WhatsApp delivery, or the owner funding a production sender.
- **Password-reset OTP by email.** Resets currently ride the WhatsApp OTP channel; the Resend mailer now exists, so reset OTPs can move to email on the same single mailer. *Trigger:* with the WhatsApp fix, or sooner if resets cause support pain.
- **Render cold starts.** The free tier sleeps after ~15 minutes idle (~1 minute wake). Parked by the owner on 1 Dec 2026. Options already priced: keep-alive pinger · Render Starter $7/mo · Railway Hobby $5/mo · Fly.io ~$2.19/mo. *Trigger:* first paying bakeries, or prospects hitting slow first loads.
- **Backup automation.** A manual full-backup script exists (`BakeFlow_Backups/backup.mjs` on the owner's machine — dumps every table to a timestamped JSON, keeps the newest 12); the owner decided on 3 Dec 2026 not to run it for now. Neon Free point-in-time recovery is only **6 hours**. Future state: scheduled automated backups with retention, and/or a Neon plan upgrade (Launch: up to 7 days PITR; Scale: up to 30 days). *Trigger:* the first paying bakery's data becoming irreplaceable — arguably the moment the first subscription is sold.
- **A human mailbox on bakeflow.in.** Sending needs no mailbox (Resend + DNS records only — no GoDaddy email purchase required). An inbox such as `support@bakeflow.in` (GoDaddy/Microsoft 365, Google Workspace, or Zoho) matters only when the owner wants to read and reply at a domain address. *Trigger:* customers replying to invoice emails, or support volume justifying it.
- **Invoice PDF attached to the email.** The launch email carries the rendered invoice in HTML; attaching the printable PDF is a later nicety.

## 3. Product polish backlog (from verified audits)

- **GST-aware price suggestion** in the calculator — needs the verified GST treatment for bakery products established first; never guess a tax rate into a pricing tool.
- **Delivery-charge line** on invoices.
- **Automatic re-costing** of catalog products when ingredient rates move — always with a review step, never silent repricing.
- **Saleable-yield costing** in the calculator (cost against what can actually be sold, not what was produced).
- **Planned-vs-actual variance** for larger bakeries.
- **Cosmetics noted in audits:** invoice-delete confirmation prompt, toast colour consistency, and the one observed ~85-second invoice scan (Gemini-side variance, 2 Dec 2026 — investigate only if it recurs).
- **Returns and customer lifetime totals** (Build 3, 3 Dec 2026): a recorded return does not yet adjust the customer's `totalOrders`/`totalValue` — Build 3 deliberately keeps the original invoice intact for audit and records the refund on the return. Trigger: the Money ring, or the first bakery asking for customer-level refund reporting.

## 4. Considered and set aside

- **Restaurant / bakery-café tier** (tables, reservations, dine-in POS) — considered and **dropped by the owner on 3 Dec 2026** as too big an ask. Recorded so the reasoning survives; reviving it is a fresh decision, not a continuation of this one.
- **Multi-outlet stock** — Ready Stock launches single-outlet; multi-outlet is a Phase 2 question at the earliest.

## 5. How this document stays alive

Every deliberate deferral — in any build, audit or planning conversation — is added here **in the same pass** as the decision, with its reason and its trigger. When an item is built, it leaves this document and lands in the module documentation. Review this list whenever a build is planned: the trigger conditions, not enthusiasm, decide what gets built next.
