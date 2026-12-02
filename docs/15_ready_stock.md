# 15 — Ready Stock (Tier 3): Finished-Goods Batches, Retail Register & Returns

**Status: built & tested 3 Dec 2026** (34-check suite `stock_test.mjs`, full local battery 248/248). This is the Tier 3 (Live Bakery) core from docs/14. Ready Stock gives a bakery a live shelf: what was produced, when it expires, what sold from which batch, and what came back.

## The model

A single stock number per product is a lie for perishables — shelf life differs by batch. The unit of stock is therefore the **batch**:

- A **Product** opts in with `trackStock` (made-to-order products stay untracked and keep the legacy flow untouched). `shelfLifeDays` is the product's default life; `lowStockAt` drives the low-stock alert; `isRetail` marks bought-in merchandise.
- A **StockBatch** is one production run: `qty` remaining of `qtyInitial`, `unitCost`, `producedAt`, `expiresAt` (ms epoch; `null` = no expiry, retail only), `kind` (`produced` | `cut` | `retail`), `sourceBatchId` for cut batches, `status` (`active` | `written_off`), and `writtenOffQty` / `writtenOffCost` — every write-off keeps its cost on the batch, which is the data the Phase 2 Insight ring will report on.
- A **SaleReturn** records a return against an invoice: per-line product, qty, rate, `disposition` (`restock` | `writeoff`) and the batch involved, plus the total `refundAmount`.

All batch maths lives in **one place**: `backend/services/stockEngine.js` (FEFO depletion, expiry states, availability, shelf-life defaults — pastries 2d, breads 2d, cakes 3d, cookies 15d). Routes (`backend/routes/stock.js`) do HTTP, validation and audit only.

## The rules (as designed with the owner)

- **Ingredients deplete at production; finished goods deplete at sale.** Producing can consume a recipe's ingredients + packaging in the same step (clamped at what's on hand, and reported). Selling depletes batches.
- **FEFO** — an invoice draws from the earliest-expiring batch first. The stored invoice line gains `allocations: [{batchId, qty, expiresAt}]` — the permanent trace that returns and write-offs work against.
- **Expired units never sell.** They stay visible on the board as Expired until written off.
- **Overselling warns, never blocks.** The sale completes; the create-invoice response reports the shortfall and the UI warns the baker.
- **Cut / convert** — part or all of a batch becomes another product (1 cake → 6 pastries). Cost splits proportionally; the new batch's expiry is the *earlier* of the source's remaining life and the target's shelf life. **Cutting never resets the clock.**
- **Write Off** — everything left in a batch is written off in one tap, with qty and ₹ cost recorded (audit `WRITE_OFF_STOCK`).
- **Retail register** — retail items keep one running batch with no expiry. Stock-in blends the buy rate across what's on the shelf (weighted average, like ingredient rates) and updates the product's cost to the latest buy rate.
- **Returns** — recorded against the invoice, clamped to the returnable remainder per line. **Sealed retail items restock; returned food is never resold** — it is written off against the batch it was sold from, cost recorded. A return never touches a batch's expiry. The original invoice total is not mutated (audit integrity); returned quantities are marked on its lines.
- **Tier gate** — Ready Stock is Tier 3. A tenant on Tier 2 (Core) gets `403 {code: 'TIER3_REQUIRED'}` from every `/api/stock` route. Pilots (all features) and grandfathered free tenants pass.

## API (`/api/stock`, JWT + tenant scope, Tier 3 gate)

| Method | Path | Purpose |
|---|---|---|
| GET | `/` | The board: every tracked product with batches, availability, expiry states, low-stock flags + an expiring/expired summary |
| POST | `/produce` | New batch `{productId, qty, unitCost?, producedDate?, shelfLifeDays?, consume?: [{ingredientId, amount}], consumePackaging?: [{packagingId, amount}]}` |
| POST | `/:batchId/cut` | `{targetProductId, qty, piecesPerUnit}` → new batch |
| POST | `/:batchId/write-off` | Write off the batch remainder (cost recorded) |
| POST | `/retail/stock-in` | `{productId, qty, buyRate?}` — add pieces, blend buy rate |
| GET | `/returns` | Recent returns (latest 100) |
| POST | `/returns` | `{invoiceId, lines: [{productId?/name, qty}]}` → SaleReturn + refund total |

Related changes: `POST /api/sales` depletes tracked lines server-side at creation and returns `stock: {lines, shortfalls}`; `POST /api/products` accepts the stock fields and `PATCH /api/products/:id` updates them (the catalog Edit dialog).

## In the app

- **Ready Stock page** (sidebar): summary strip (expiring / expired ₹ at risk), one card per tracked product — on-shelf count, low-stock and expired chips, batch table with state chips (Fresh / Expiring soon / Expired / Written off) and **Produce / Stock in / Cut… / Write off** actions.
- **Product Catalog**: Add/Edit dialogs carry the Ready Stock fields; cards show a 📦 Ready Stock / 🛍️ Retail chip.
- **Saved Orders**: a costing whose name matches a tracked product gets **Mark as Produced** — creates the batch at the costing's real per-piece cost and deducts its recipe.
- **New Invoice**: tracked lines show a shortfall warning toast when the shelf can't cover the sale; ingredient auto-deduction skips tracked lines (their ingredients were consumed at production).
- **All Invoices**: invoices that sold tracked stock get a **Returns** button (retail restocks, food writes off, refund totalled). Customer lifetime value is net of refunds — the Customers list recomputes `totalValue` as invoice totals minus recorded SaleReturn refunds; the invoice itself is never mutated, and a return does not change the order count.

## The two demo views

The login page offers both tiers as separate demo tenants, each resetting on login:

- **Home Bakery · Tier 2** — the original demo (`demo@bakeflow.app`).
- **Live Bakery · Tier 3** — a counter bakery (`demo-live@bakeflow.app`) seeded with the pineapple scenario: 2 pineapple cakes produced today, 1 already cut into 6 pastries; cookies from yesterday; a retail register (48 candles, 25 poppers, 4 toppers — toppers already low); plus a saved Pineapple Cake costing so Mark as Produced works end to end.

Both demo tenants (and the default tenant) are grouped under **System Tenants** in the admin panel, out of the customer list.

## Known limits (deliberate, logged in the roadmap)

- There is no wastage *report screen* yet — write-offs are recorded with cost; reporting is the Phase 2 Insight ring.
- Multi-outlet stock is out of scope (Phase 2 at the earliest).
