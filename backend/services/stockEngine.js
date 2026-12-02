// Ready Stock engine — the single source of truth for finished-goods
// batch mechanics (Tier 3): FEFO depletion, expiry states, production
// and availability. Routes and the sales flow call into here; nothing
// else re-implements batch maths.
//
// Model: a Product opts in with trackStock. Its sellable units live in
// StockBatch rows (one production run each; a retail item keeps one
// running batch with no expiry). Ingredients deplete at production
// (the produce endpoint's consume list); finished goods deplete here,
// at sale, earliest-expiry first (FEFO). Expired units never sell.
// Overselling warns via the returned shortfall — it never blocks.

const DAY_MS = 86400000;

// Default shelf lives (days) when neither the batch nor the product
// specifies one — the values agreed in the Ready Stock design.
function defaultShelfLifeDays(cat) {
  const c = String(cat || '').toLowerCase();
  if (c.includes('pastry') || c.includes('pastries')) return 2;
  if (c.includes('bread')) return 2;
  if (c.includes('cookie') || c.includes('biscuit')) return 15;
  if (c.includes('cake')) return 3;
  return 3;
}

function shelfLifeFor(product, override) {
  if (override != null && Number(override) > 0) return Number(override);
  if (product && product.shelfLifeDays != null && Number(product.shelfLifeDays) > 0) return Number(product.shelfLifeDays);
  return defaultShelfLifeDays(product && product.cat);
}

function batchState(batch, now = Date.now()) {
  if (batch.expiresAt == null) return 'fresh'; // retail: no expiry
  if (batch.expiresAt <= now) return 'expired';
  if (batch.expiresAt - now <= DAY_MS) return 'expiring';
  return 'fresh';
}

// Resolve an invoice line to its catalogue product: by productId when
// the line carries one, else by exact name within the tenant (the
// tenant extension scopes every query). Returns null when unmatched.
async function resolveLineProduct(prisma, line) {
  if (line.productId) {
    const p = await prisma.product.findUnique({ where: { id: line.productId } });
    if (p && !p.deleted) return p;
  }
  if (line.name) {
    const matches = await prisma.product.findMany({ where: { name: line.name, deleted: false } });
    if (matches.length === 1) return matches[0];
  }
  return null;
}

async function availableQty(prisma, productId, now = Date.now()) {
  const batches = await prisma.stockBatch.findMany({
    where: { productId, status: 'active', deleted: false, qty: { gt: 0 } },
  });
  return batches
    .filter(b => b.expiresAt == null || b.expiresAt > now)
    .reduce((sum, b) => sum + (Number(b.qty) || 0), 0);
}

// Deplete finished goods for an invoice's lines (FEFO). Mutates each
// tracked line to add `allocations: [{batchId, qty, expiresAt}]` — the
// permanent trace of which batches the sale drew from (returns and
// write-offs work against it). Returns one entry per tracked line:
// { index, productId, name, allocated, shortfall }.
async function depleteForSale(prisma, items, now = Date.now()) {
  const results = [];
  for (let i = 0; i < (items || []).length; i++) {
    const line = items[i];
    const product = await resolveLineProduct(prisma, line);
    if (!product || !product.trackStock) continue;
    let need = Number(line.qty) || 0;
    if (need <= 0) continue;

    const batches = await prisma.stockBatch.findMany({
      where: { productId: product.id, status: 'active', deleted: false, qty: { gt: 0 } },
      orderBy: [{ expiresAt: 'asc' }, { producedAt: 'asc' }],
    });
    const allocations = [];
    for (const batch of batches) {
      if (need <= 0) break;
      if (batch.expiresAt != null && batch.expiresAt <= now) continue; // expired never sells
      const take = Math.min(need, Number(batch.qty) || 0);
      if (take <= 0) continue;
      await prisma.stockBatch.update({ where: { id: batch.id }, data: { qty: (Number(batch.qty) || 0) - take } });
      allocations.push({ batchId: batch.id, qty: take, expiresAt: batch.expiresAt });
      need -= take;
    }
    line.allocations = allocations;
    results.push({
      index: i,
      productId: product.id,
      name: product.name,
      allocated: allocations.reduce((s, a) => s + a.qty, 0),
      shortfall: need,
    });
  }
  return results;
}

module.exports = { DAY_MS, batchState, resolveLineProduct, availableQty, depleteForSale, defaultShelfLifeDays, shelfLifeFor };
