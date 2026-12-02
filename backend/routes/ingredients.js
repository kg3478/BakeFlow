const express = require('express');
const router = express.Router();
const db = require('../sheets/sheetsClient');

// GET all ingredients
router.get('/', async (req, res) => {
  try {
    const items = await db.getAll('Ingredients');
    res.json(items.map(strip));
  } catch (err) {
    console.error('[ingredients] GET:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST - add new ingredient
router.post('/', async (req, res) => {
  try {
    const { name, cat, unit, rate } = req.body;
    const item = {
      id: `ing-${Date.now()}`,
      name,
      cat,
      unit,
      rate: Number(rate) || 0,
      updated: new Date().toLocaleDateString('en-IN'),
      deleted: false,
      deletedAt: '',
      rateHistory: [{ date: new Date().toLocaleDateString('en-IN'), timestamp: Date.now(), oldRate: 0, newRate: Number(rate) || 0 }],
      stockQty: 0,
      minAlert: 0,
    };
    await db.append('Ingredients', item);
    await db.addLog('ADD_INGREDIENT', name, req.headers['x-employee-name']||'', req.headers['x-employee-email']||'', 'Ingredient', item.id);
    res.json(item);
  } catch (err) {
    console.error('[ingredients] POST:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT - update rate (with history)
router.put('/:id/rate', async (req, res) => {
  try {
    const rows = await db.getAll('Ingredients');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });

    row.rate = Number(req.body.rate) || 0;
    row.updated = new Date().toLocaleDateString('en-IN');
    row.rateHistory = req.body.rateHistory || row.rateHistory || [];

    await db.updateRow('Ingredients', row._rowIndex, row);
    await db.addLog('UPDATE_INGREDIENT_RATE', `${row.name}: ₹${row.rate}`, req.headers['x-employee-name']||'', req.headers['x-employee-email']||'', 'Ingredient', row.id);
    res.json(strip(row));
  } catch (err) {
    console.error('[ingredients] PUT rate:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT - update stock quantity and min alert
router.put('/:id/stock', async (req, res) => {
  try {
    const rows = await db.getAll('Ingredients');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const employeeName = req.headers['x-employee-name'] || 'Unknown';
    const employeeEmail = req.headers['x-employee-email'] || '';
    const oldQty = row.stockQty || 0;
    row.stockQty = Number(req.body.stockQty) || 0;
    row.minAlert = Number(req.body.minAlert) || 0;
    await db.updateRow('Ingredients', row._rowIndex, row);
    await db.addLog('UPDATE_STOCK', `${row.name}: ${oldQty} → ${row.stockQty}`, employeeName, employeeEmail, 'Ingredient', row.id);
    res.json(strip(row));
  } catch (err) {
    console.error('[ingredients] PUT stock:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE - soft delete
router.delete('/:id', async (req, res) => {
  try {
    const rows = await db.getAll('Ingredients');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });

    row.deleted = true;
    row.deletedAt = Date.now();
    await db.updateRow('Ingredients', row._rowIndex, row);
    await db.addLog('DELETE_INGREDIENT', row.name, req.headers['x-employee-name']||'', req.headers['x-employee-email']||'', 'Ingredient', row.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[ingredients] DELETE:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST - restore
router.post('/:id/restore', async (req, res) => {
  try {
    const rows = await db.getAll('Ingredients');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });

    row.deleted = false;
    row.deletedAt = '';
    await db.updateRow('Ingredients', row._rowIndex, row);
    await db.addLog('RESTORE_INGREDIENT', row.name, req.headers['x-employee-name']||'', req.headers['x-employee-email']||'', 'Ingredient', row.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[ingredients] restore:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE - hard delete
router.delete('/:id/hard', async (req, res) => {
  try {
    const rows = await db.getAll('Ingredients');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });

    await db.deleteRow('Ingredients', row._rowIndex);
    await db.addLog('HARD_DELETE_INGREDIENT', row.name, req.headers['x-employee-name']||'', req.headers['x-employee-email']||'', 'Ingredient', row.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[ingredients] hard delete:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST - atomic decrement stock
router.post('/:id/decrement', async (req, res) => {
  try {
    const amount = Number(req.body.amount) || 0;
    const employeeName = req.headers['x-employee-name'] || 'Unknown';
    const employeeEmail = req.headers['x-employee-email'] || '';

    // Floor at zero: a sale must never drive stock negative. The amount
    // actually deducted is capped at what is on hand, and reported back
    // (appliedAmount / clamped) so callers can warn about the shortfall.
    const current = await db.prisma.ingredient.findUnique({ where: { id: req.params.id } });
    if (!current) return res.status(404).json({ error: 'Not found' });
    const applied = Math.min(amount, Math.max(0, Number(current.stockQty) || 0));
    const updated = await db.prisma.ingredient.update({
      where: { id: req.params.id },
      data: { stockQty: Math.max(0, (Number(current.stockQty) || 0) - amount) }
    });

    await db.addLog('DECREMENT_STOCK', `${updated.name}: -${applied} (New: ${updated.stockQty})`, employeeName, employeeEmail, 'Ingredient', updated.id);
    res.json({ ...strip(updated), appliedAmount: applied, clamped: applied < amount });
  } catch (err) {
    console.error('[ingredients] POST decrement:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST - atomic increment stock
router.post('/:id/increment', async (req, res) => {
  try {
    const amount = Number(req.body.amount) || 0;
    const employeeName = req.headers['x-employee-name'] || 'Unknown';
    const employeeEmail = req.headers['x-employee-email'] || '';

    const updated = await db.prisma.ingredient.update({
      where: { id: req.params.id },
      data: { stockQty: { increment: amount } }
    });

    await db.addLog('INCREMENT_STOCK', `${updated.name}: +${amount} (New: ${updated.stockQty})`, employeeName, employeeEmail, 'Ingredient', updated.id);
    res.json(strip(updated));
  } catch (err) {
    console.error('[ingredients] POST increment:', err.message);
    res.status(500).json({ error: err.message });
  }
});

function strip(row) {
  const { _rowIndex, ...rest } = row;
  return rest;
}

module.exports = router;
