// Ready Stock (Tier 3) — finished-goods batches, retail register and
// returns. All batch maths lives in services/stockEngine.js; this file
// is HTTP + validation + audit only.
//
// Tier gate: Ready Stock is the Tier 3 (Live Bakery) feature set. The
// pilot includes everything and legacy free tenants are grandfathered,
// so only a tenant actually on Tier 2 (Core) is turned away.
const express = require('express');
const router = express.Router();
const db = require('../sheets/sheetsClient');
const engine = require('../services/stockEngine');
const { resolvePlan } = require('../config/plans');

const DAY_MS = engine.DAY_MS;

async function requireTier3(req, res, next) {
  try {
    if (!req.user || !req.user.tenantId) return next(); // platform admin etc.
    const tenant = await db.prisma.tenant.findUnique({ where: { id: req.user.tenantId } });
    if (tenant && resolvePlan(tenant.plan).id === 'tier2') {
      return res.status(403).json({
        success: false,
        code: 'TIER3_REQUIRED',
        error: 'Ready Stock is part of Tier 3 (Live Bakery). Upgrade to use live finished-goods stock.',
      });
    }
    next();
  } catch (err) { res.status(500).json({ error: err.message }); }
}
router.use(requireTier3);

function emp(req) { return db.actorFromReq(req); }
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

// GET / — the Ready Stock board: every stock-tracked product with its
// batches, availability and expiry states.
router.get('/', async (req, res) => {
  try {
    const now = Date.now();
    const products = await db.prisma.product.findMany({
      where: { trackStock: true, deleted: false },
      orderBy: { name: 'asc' },
    });
    const batches = await db.prisma.stockBatch.findMany({
      where: { deleted: false },
      orderBy: [{ expiresAt: 'asc' }, { producedAt: 'asc' }],
    });
    const byProduct = new Map();
    for (const b of batches) {
      if (!byProduct.has(b.productId)) byProduct.set(b.productId, []);
      byProduct.get(b.productId).push({ ...b, state: b.status === 'written_off' ? 'written_off' : engine.batchState(b, now) });
    }
    let expiringCount = 0, expiredCount = 0, expiredCost = 0;
    const board = products.map(p => {
      const list = byProduct.get(p.id) || [];
      const live = list.filter(b => b.status === 'active' && b.qty > 0);
      const available = live.filter(b => b.expiresAt == null || b.expiresAt > now).reduce((s, b) => s + b.qty, 0);
      const expiredQty = live.filter(b => b.expiresAt != null && b.expiresAt <= now).reduce((s, b) => s + b.qty, 0);
      expiringCount += live.filter(b => engine.batchState(b, now) === 'expiring').length;
      expiredCount += live.filter(b => engine.batchState(b, now) === 'expired').length;
      expiredCost += live.filter(b => b.expiresAt != null && b.expiresAt <= now).reduce((s, b) => s + b.qty * b.unitCost, 0);
      return {
        product: p,
        batches: list,
        available,
        expiredQty,
        lowStock: p.lowStockAt != null && available <= p.lowStockAt,
      };
    });
    res.json({
      success: true,
      products: board,
      summary: { expiringCount, expiredCount, expiredCost: round2(expiredCost) },
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /produce — record a production run as a new batch. Optionally
// consume ingredients in the same step (ingredients deplete at
// production; finished goods deplete at sale).
router.post('/produce', async (req, res) => {
  try {
    const { productId, qty, unitCost, producedDate, shelfLifeDays, consume } = req.body || {};
    const product = await db.prisma.product.findUnique({ where: { id: productId || '' } });
    if (!product || product.deleted) return res.status(404).json({ error: 'Product not found' });
    if (!product.trackStock) return res.status(400).json({ error: 'Product is not stock-tracked. Turn on Ready Stock for it first.' });
    if (product.isRetail) return res.status(400).json({ error: 'Retail items are stocked with stock-in, not production.' });
    const nQty = Number(qty) || 0;
    if (nQty <= 0) return res.status(400).json({ error: 'Quantity must be greater than zero.' });

    let producedAt = Date.now();
    if (producedDate) {
      const parsed = Date.parse(producedDate);
      if (!Number.isNaN(parsed)) producedAt = parsed;
    }
    const life = engine.shelfLifeFor(product, shelfLifeDays);
    const batch = await db.prisma.stockBatch.create({
      data: {
        tenantId: req.user.tenantId,
        productId: product.id,
        qty: nQty,
        qtyInitial: nQty,
        unitCost: unitCost != null ? Number(unitCost) || 0 : (Number(product.cost) || 0),
        producedDate: new Date(producedAt).toLocaleDateString('en-IN'),
        producedAt,
        expiresAt: producedAt + life * DAY_MS,
        kind: 'produced',
      },
    });

    const consumed = [];
    if (Array.isArray(consume)) {
      for (const c of consume) {
        const ing = await db.prisma.ingredient.findUnique({ where: { id: c.ingredientId || '' } });
        if (!ing) continue;
        const stock = Number(ing.stockQty) || 0;
        const after = Math.max(0, stock - (Number(c.amount) || 0));
        await db.prisma.ingredient.update({ where: { id: ing.id }, data: { stockQty: after } });
        consumed.push({ ingredientId: ing.id, name: ing.name, applied: round4(stock - after), clamped: after === 0 && stock < (Number(c.amount) || 0) });
      }
    }
    if (Array.isArray(req.body.consumePackaging)) {
      for (const c of req.body.consumePackaging) {
        const pack = await db.prisma.packaging.findUnique({ where: { id: c.packagingId || '' } });
        if (!pack) continue;
        const stock = Number(pack.stockQty) || 0;
        const after = Math.max(0, stock - (Number(c.amount) || 0));
        await db.prisma.packaging.update({ where: { id: pack.id }, data: { stockQty: after } });
        consumed.push({ packagingId: pack.id, name: pack.name, applied: round4(stock - after), clamped: after === 0 && stock < (Number(c.amount) || 0) });
      }
    }

    const e = emp(req);
    await db.addLog('PRODUCE_STOCK', `${product.name} ×${nQty} (expires ${new Date(batch.expiresAt).toLocaleDateString('en-IN')})`, e.name, e.email, 'StockBatch', batch.id);
    res.json({ success: true, batch, consumed });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /:batchId/cut — convert units of one batch into another product
// (1 cake → 6 pastries). The new batch inherits cost proportionally and
// its expiry is the earlier of the source's remaining life and the
// target's own shelf life — cutting never resets the clock.
router.post('/:batchId/cut', async (req, res) => {
  try {
    const { targetProductId, qty, piecesPerUnit } = req.body || {};
    const source = await db.prisma.stockBatch.findUnique({ where: { id: req.params.batchId } });
    if (!source || source.deleted) return res.status(404).json({ error: 'Batch not found' });
    if (source.kind === 'retail' || source.expiresAt == null) return res.status(400).json({ error: 'Retail stock cannot be cut.' });
    if (source.status !== 'active') return res.status(400).json({ error: 'Batch is not active.' });
    const nQty = Number(qty) || 0;
    const per = Number(piecesPerUnit) || 0;
    if (nQty <= 0 || nQty > source.qty) return res.status(400).json({ error: 'Cut quantity must be between 1 and the batch quantity.' });
    if (per < 1) return res.status(400).json({ error: 'Pieces per unit must be at least 1.' });
    const target = await db.prisma.product.findUnique({ where: { id: targetProductId || '' } });
    if (!target || target.deleted || !target.trackStock || target.isRetail) {
      return res.status(400).json({ error: 'Target must be a stock-tracked bakery product.' });
    }

    const now = Date.now();
    const targetExpiry = now + engine.shelfLifeFor(target) * DAY_MS;
    const newBatch = await db.prisma.stockBatch.create({
      data: {
        tenantId: req.user.tenantId,
        productId: target.id,
        qty: nQty * per,
        qtyInitial: nQty * per,
        unitCost: round4((Number(source.unitCost) || 0) / per),
        producedDate: new Date(now).toLocaleDateString('en-IN'),
        producedAt: now,
        expiresAt: Math.min(source.expiresAt, targetExpiry),
        kind: 'cut',
        sourceBatchId: source.id,
      },
    });
    await db.prisma.stockBatch.update({ where: { id: source.id }, data: { qty: source.qty - nQty } });

    const sourceProduct = await db.prisma.product.findUnique({ where: { id: source.productId } });
    const e = emp(req);
    await db.addLog('CUT_STOCK', `${nQty} × ${sourceProduct ? sourceProduct.name : 'batch'} → ${nQty * per} × ${target.name}`, e.name, e.email, 'StockBatch', newBatch.id);
    res.json({ success: true, batch: newBatch, sourceQtyLeft: source.qty - nQty });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /:batchId/write-off — write off everything left in a batch
// (expired or spoiled), recording the cost of the waste.
router.post('/:batchId/write-off', async (req, res) => {
  try {
    const batch = await db.prisma.stockBatch.findUnique({ where: { id: req.params.batchId } });
    if (!batch || batch.deleted) return res.status(404).json({ error: 'Batch not found' });
    if (batch.status !== 'active' || batch.qty <= 0) return res.status(400).json({ error: 'Nothing left to write off in this batch.' });
    const cost = round2(batch.qty * (Number(batch.unitCost) || 0));
    const updated = await db.prisma.stockBatch.update({
      where: { id: batch.id },
      data: {
        writtenOffQty: (Number(batch.writtenOffQty) || 0) + batch.qty,
        writtenOffCost: (Number(batch.writtenOffCost) || 0) + cost,
        qty: 0,
        status: 'written_off',
      },
    });
    const product = await db.prisma.product.findUnique({ where: { id: batch.productId } });
    const e = emp(req);
    await db.addLog('WRITE_OFF_STOCK', `${product ? product.name : 'batch'}: ${batch.qty} units, ₹${cost} wasted`, e.name, e.email, 'StockBatch', batch.id);
    res.json({ success: true, batch: updated, writtenOffQty: batch.qty, writtenOffCost: cost });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /retail/stock-in — add pieces to a retail item's register,
// blending the buy rate across what is already on the shelf.
router.post('/retail/stock-in', async (req, res) => {
  try {
    const { productId, qty, buyRate } = req.body || {};
    const product = await db.prisma.product.findUnique({ where: { id: productId || '' } });
    if (!product || product.deleted) return res.status(404).json({ error: 'Product not found' });
    if (!product.isRetail) return res.status(400).json({ error: 'Stock-in is for retail items only.' });
    const nQty = Number(qty) || 0;
    if (nQty <= 0) return res.status(400).json({ error: 'Quantity must be greater than zero.' });
    const rate = buyRate != null ? Number(buyRate) || 0 : (Number(product.cost) || 0);

    let batch = await db.prisma.stockBatch.findFirst({
      where: { productId: product.id, kind: 'retail', status: 'active', deleted: false },
    });
    if (batch) {
      const totalQty = batch.qty + nQty;
      const blended = totalQty > 0 ? round4(((batch.qty * batch.unitCost) + (nQty * rate)) / totalQty) : rate;
      batch = await db.prisma.stockBatch.update({
        where: { id: batch.id },
        data: { qty: totalQty, qtyInitial: (Number(batch.qtyInitial) || 0) + nQty, unitCost: blended },
      });
    } else {
      const now = Date.now();
      batch = await db.prisma.stockBatch.create({
        data: {
          tenantId: req.user.tenantId,
          productId: product.id,
          qty: nQty,
          qtyInitial: nQty,
          unitCost: rate,
          producedDate: new Date(now).toLocaleDateString('en-IN'),
          producedAt: now,
          expiresAt: null,
          kind: 'retail',
        },
      });
    }
    if (buyRate != null) {
      await db.prisma.product.update({ where: { id: product.id }, data: { cost: rate } });
    }
    const e = emp(req);
    await db.addLog('RETAIL_STOCK_IN', `${product.name} +${nQty} @ ₹${rate}`, e.name, e.email, 'StockBatch', batch.id);
    res.json({ success: true, batch });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /returns — recent returns for this bakery.
router.get('/returns', async (req, res) => {
  try {
    const rows = await db.prisma.saleReturn.findMany({ orderBy: { timestamp: 'desc' }, take: 100 });
    res.json({ success: true, returns: rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /returns — record a return against an invoice. Sealed retail
// items go back on the shelf; returned food is NEVER resold — it is
// written off against the batch it was sold from, with its cost
// recorded. A return never touches a batch's expiry.
router.post('/returns', async (req, res) => {
  try {
    const { invoiceId, lines } = req.body || {};
    if (!Array.isArray(lines) || lines.length === 0) return res.status(400).json({ error: 'No return lines supplied.' });
    const invoice = await db.prisma.salesInvoice.findUnique({ where: { id: invoiceId || '' } });
    if (!invoice || invoice.deleted) return res.status(404).json({ error: 'Invoice not found' });
    const items = Array.isArray(invoice.items) ? invoice.items : [];

    const returnItems = [];
    let refund = 0;
    for (const rl of lines) {
      const want = Number(rl.qty) || 0;
      if (want <= 0) continue;
      // Find the invoice line: by product (id or name), with returnable qty left.
      let lineIdx = -1, product = null;
      for (let i = 0; i < items.length; i++) {
        const remaining = (Number(items[i].qty) || 0) - (Number(items[i].returnedQty) || 0);
        if (remaining <= 0) continue;
        const p = await engine.resolveLineProduct(db.prisma, items[i]);
        const matches = (rl.productId && p && p.id === rl.productId) || (rl.name && items[i].name === rl.name) || (rl.productId && items[i].productId === rl.productId);
        if (matches) { lineIdx = i; product = p; break; }
      }
      if (lineIdx < 0) continue;
      const line = items[lineIdx];
      const remaining = (Number(line.qty) || 0) - (Number(line.returnedQty) || 0);
      const qty = Math.min(want, remaining);
      if (qty <= 0) continue;
      const rate = Number(line.rate ?? line.price ?? line.unitPrice ?? 0) || (product ? Number(product.sell) || 0 : 0);

      let disposition = 'writeoff';
      let batchId = null;
      if (product && product.isRetail) {
        disposition = 'restock';
        let batch = await db.prisma.stockBatch.findFirst({
          where: { productId: product.id, kind: 'retail', status: 'active', deleted: false },
        });
        if (batch) {
          await db.prisma.stockBatch.update({ where: { id: batch.id }, data: { qty: batch.qty + qty } });
        } else {
          const now = Date.now();
          batch = await db.prisma.stockBatch.create({
            data: {
              tenantId: req.user.tenantId, productId: product.id, qty, qtyInitial: qty,
              unitCost: Number(product.cost) || 0, producedDate: new Date(now).toLocaleDateString('en-IN'),
              producedAt: now, expiresAt: null, kind: 'retail',
            },
          });
        }
        batchId = batch.id;
      } else {
        // Food: write off against the batches the sale drew from.
        let toWrite = qty;
        for (const alloc of (line.allocations || [])) {
          if (toWrite <= 0) break;
          const b = await db.prisma.stockBatch.findUnique({ where: { id: alloc.batchId } });
          if (!b) continue;
          const take = Math.min(toWrite, Number(alloc.qty) || 0);
          await db.prisma.stockBatch.update({
            where: { id: b.id },
            data: {
              writtenOffQty: (Number(b.writtenOffQty) || 0) + take,
              writtenOffCost: (Number(b.writtenOffCost) || 0) + round2(take * (Number(b.unitCost) || 0)),
            },
          });
          batchId = b.id;
          toWrite -= take;
        }
      }

      line.returnedQty = (Number(line.returnedQty) || 0) + qty;
      refund += qty * rate;
      returnItems.push({
        productId: product ? product.id : (rl.productId || null),
        name: line.name,
        qty,
        rate,
        amount: round2(qty * rate),
        disposition,
        batchId,
      });
    }
    if (returnItems.length === 0) return res.status(400).json({ error: 'Nothing returnable in the supplied lines.' });

    await db.prisma.salesInvoice.update({ where: { id: invoice.id }, data: { items } });
    const e = emp(req);
    const row = await db.prisma.saleReturn.create({
      data: {
        tenantId: req.user.tenantId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        items: returnItems,
        refundAmount: round2(refund),
        date: new Date().toLocaleDateString('en-IN'),
        timestamp: Date.now(),
        createdBy: e.name,
        createdByEmail: e.email,
      },
    });
    await db.addLog('RETURN_RECORDED', `${invoice.invoiceNumber} | refund ₹${round2(refund)} | ${returnItems.map(i => `${i.name} ×${i.qty} (${i.disposition})`).join(', ')}`, e.name, e.email, 'SaleReturn', row.id);
    res.json({ success: true, return: row, refundAmount: round2(refund) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
