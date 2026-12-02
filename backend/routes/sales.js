const express = require('express');
const router = express.Router();
const db = require('../sheets/sheetsClient');
const enforceQuota = require('../middleware/quotaEnforcer');
const mailer = require('../services/mailer');
const stockEngine = require('../services/stockEngine');

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function strip(row) { const { _rowIndex, ...rest } = row; return rest; }
function emp(req) { return db.actorFromReq(req); }

async function nextInvoiceNumber() {
  return db.nextInvoiceNumber();
}

// GET all invoices
router.get('/', async (req, res) => {
  try {
    const items = await db.getAll('SalesInvoices');
    res.json(items.filter(i => !i.deleted).reverse().map(strip));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST - create invoice
router.post('/', async (req, res) => {
  try {
    const e = emp(req);
    const invoiceNumber = await nextInvoiceNumber();
    // Ready Stock (Tier 3): deplete finished-goods batches FEFO for any
    // stock-tracked lines BEFORE the invoice is stored, so the stored
    // items carry their batch allocations (the trace returns work
    // against). Untracked lines are untouched — the legacy flow (manual
    // ingredient deduction) still applies to them. Oversell never
    // blocks: shortfalls are reported in the response so the UI warns.
    let stockLines = [];
    try {
      stockLines = await stockEngine.depleteForSale(db.prisma, req.body.items || []);
    } catch (stockErr) { console.error('[sales] Ready Stock depletion failed:', stockErr.message); }
    const item = {
      id: `sale-${Date.now()}`,
      invoiceNumber,
      customerId: req.body.customerId||'',
      customerName: req.body.customerName||'',
      customerPhone: req.body.customerPhone||'',
      customerCity: req.body.customerCity||'',
      items: req.body.items||[],
      subtotal: Number(req.body.subtotal)||0,
      discountAmt: Number(req.body.discountAmt)||0,
      gstPct: Number(req.body.gstPct)||0,
      gstAmt: Number(req.body.gstAmt)||0,
      totalAmount: Number(req.body.totalAmount)||0,
      paymentMethod: req.body.paymentMethod||'Cash',
      notes: req.body.notes||'',
      date: new Date().toLocaleDateString('en-IN'),
      timestamp: Date.now(),
      createdBy: e.name,
      createdByEmail: e.email,
      inventoryDeducted: false,
      inventoryDeductedAt: '',
      whatsappSent: false,
      whatsappSentAt: '',
      whatsappSentBy: '',
      deleted: false,
      deletedAt: '',
    };
    await db.append('SalesInvoices', item);
    // Update customer stats
    if (item.customerId) {
      try {
        const customers = await db.getAll('Customers');
        const cust = customers.find(c => c.id === item.customerId);
        if (cust) {
          cust.totalOrders = (Number(cust.totalOrders)||0) + 1;
          cust.totalValue = (Number(cust.totalValue)||0) + item.totalAmount;
          cust.lastOrderDate = item.date;
          await db.updateRow('Customers', cust._rowIndex, cust);
        }
      } catch(custErr) { console.error('Customer stat update failed:', custErr.message); }
    }
    await db.addLog('CREATE_SALE', `${invoiceNumber} | ${item.customerName} | ₹${item.totalAmount}`, e.name, e.email, 'SalesInvoice', item.id);
    res.json({
      ...item,
      stock: {
        lines: stockLines,
        shortfalls: stockLines.filter(l => l.shortfall > 0),
      },
    });
  } catch (err) {
    console.error('[sales] POST:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE - soft delete
router.delete('/:id', async (req, res) => {
  try {
    const rows = await db.getAll('SalesInvoices');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const e = emp(req);
    row.deleted = true; row.deletedAt = Date.now();
    await db.updateRow('SalesInvoices', row._rowIndex, row);

    // Rollback customer stats
    if (row.customerId) {
      try {
        const customers = await db.getAll('Customers');
        const cust = customers.find(c => c.id === row.customerId);
        if (cust) {
          cust.totalOrders = Math.max(0, (Number(cust.totalOrders) || 0) - 1);
          cust.totalValue = Math.max(0, (Number(cust.totalValue) || 0) - Number(row.totalAmount));

          // Re-calculate lastOrderDate from remaining active invoices
          const activeInvoices = rows.filter(i => i.customerId === row.customerId && !i.deleted && i.id !== row.id);
          if (activeInvoices.length > 0) {
            activeInvoices.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
            cust.lastOrderDate = activeInvoices[0].date || '';
          } else {
            cust.lastOrderDate = '';
          }

          await db.updateRow('Customers', cust._rowIndex, cust);
        }
      } catch(custErr) { console.error('Customer stats rollback failed:', custErr.message); }
    }

    await db.addLog('DELETE_SALE', row.invoiceNumber, e.name, e.email, 'SalesInvoice', row.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST - send WhatsApp invoice via Twilio
router.post('/:id/send-whatsapp', enforceQuota, async (req, res) => {
  try {
    const rows = await db.getAll('SalesInvoices');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const e = emp(req);

    // Demo mode: NEVER send a real WhatsApp message from the public demo —
    // it would spend the platform's Twilio balance messaging arbitrary
    // numbers. Simulate the send so the flow can be demonstrated safely.
    if (req.user?.isDemo) {
      row.whatsappSent = true;
      row.whatsappSentAt = new Date().toLocaleString('en-IN');
      row.whatsappSentBy = e.name;
      await db.updateRow('SalesInvoices', row._rowIndex, row);
      await db.addLog('SEND_WHATSAPP', `${row.invoiceNumber} → ${row.customerPhone} (demo — simulated, not sent)`, e.name, e.email, 'SalesInvoice', row.id);
      return res.json({ success: true, demo: true, message: 'Demo mode: WhatsApp message simulated — nothing was actually sent.' });
    }

    const businessName = process.env.BUSINESS_NAME || 'BakeFlow';
    const businessPhone = process.env.BUSINESS_PHONE || '';

    // Build WhatsApp message
    const items = Array.isArray(row.items) ? row.items : [];
    const itemLines = items.map(i => `• ${i.name} × ${i.qty} — ₹${(Number(i.qty)*Number(i.unitPrice)).toFixed(2)}`).join('\n');
    const lines = [
      `🎂 *${businessName}*`,
      ``,
      `Hello ${row.customerName.split(' ')[0]}! 👋`,
      ``,
      `Thank you for your order. Here's your invoice:`,
      ``,
      `🧾 *${row.invoiceNumber}*`,
      `📅 ${row.date}`,
      ``,
      `📦 *Items:*`,
      itemLines,
      ``,
      `💰 Subtotal: ₹${Number(row.subtotal).toFixed(2)}`,
      Number(row.gstAmt) > 0 ? `🏷 GST (${row.gstPct}%): ₹${Number(row.gstAmt).toFixed(2)}` : null,
      Number(row.discountAmt) > 0 ? `🎁 Discount: − ₹${Number(row.discountAmt).toFixed(2)}` : null,
      `──────────────────`,
      `✅ *Total: ₹${Number(row.totalAmount).toFixed(2)}*`,
      `💳 ${row.paymentMethod}`,
      row.notes ? `\n📝 ${row.notes}` : null,
      ``,
      `We hope you love it! 🙏`,
      `See you again soon ✨`,
      ``,
      `— ${businessName}`,
      businessPhone ? `📞 ${businessPhone}` : null,
      ``,
      `_Invoice by: ${e.name}_`,
    ].filter(l => l !== null).join('\n');

    // Format the phone number dynamically to ensure Twilio can route it
    let targetPhone = (row.customerPhone || '').toString().trim().replace(/[^0-9+]/g, '');
    if (!targetPhone.startsWith('+')) {
      if (targetPhone.length === 10) {
        targetPhone = '+91' + targetPhone; // Default to India country code
      } else {
        targetPhone = '+' + targetPhone;
      }
    }

    // Friendly failure when WhatsApp is not configured on this server,
    // instead of leaking the Twilio SDK's raw "username is required" error.
    if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_WHATSAPP_FROM) {
      return res.status(503).json({ success: false, error: 'WhatsApp sending is not configured on this server yet. Please ask your BakeFlow administrator to enable it.' });
    }
    const twilio = require('twilio');
    const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    await client.messages.create({
      from: process.env.TWILIO_WHATSAPP_FROM,
      to: `whatsapp:${targetPhone}`,
      body: lines,
    });

    row.whatsappSent = true;
    row.whatsappSentAt = new Date().toLocaleString('en-IN');
    row.whatsappSentBy = e.name;
    await db.updateRow('SalesInvoices', row._rowIndex, row);
    await db.addLog('SEND_WHATSAPP', `${row.invoiceNumber} → ${row.customerPhone}`, e.name, e.email, 'SalesInvoice', row.id);
    res.json({ success: true });
  } catch (err) {
    console.error('[sales] WhatsApp:', err.message);
    res.status(500).json({ error: err.message, details: err.toString() });
  }
});

// POST /api/sales/:id/send-email — email the invoice to the customer.
// The primary invoice channel since Dec 2026 (see docs/14): one mailer
// (Resend) also powers onboarding OTPs. Recipient: an explicit email in
// the body wins; otherwise the customer record's email is used.
router.post('/:id/send-email', enforceQuota, async (req, res) => {
  try {
    const rows = await db.getAll('SalesInvoices');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const e = emp(req);

    // Demo mode: never send real email from the public demo. Simulate so
    // the flow can be shown safely, exactly like demo WhatsApp sends.
    if (req.user?.isDemo) {
      row.emailSent = true;
      row.emailSentAt = new Date().toLocaleString('en-IN');
      row.emailSentBy = e.name;
      await db.updateRow('SalesInvoices', row._rowIndex, row);
      await db.addLog('SEND_INVOICE_EMAIL', `${row.invoiceNumber} → customer (demo — simulated, not sent)`, e.name, e.email, 'SalesInvoice', row.id);
      return res.json({ success: true, demo: true, message: 'Demo mode: invoice email simulated — nothing was actually sent.' });
    }

    // Resolve the recipient.
    let to = (req.body?.email || '').trim();
    if (!to && row.customerId) {
      const customers = await db.getAll('Customers');
      const customer = customers.find(c => c.id === row.customerId);
      if (customer?.email) to = String(customer.email).trim();
    }
    if (!to) {
      return res.status(400).json({ success: false, error: 'no_email', message: 'This customer has no email address on file. Add one to send the invoice by email.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(400).json({ success: false, error: 'That email address does not look valid.' });
    }

    // The bakery's own name heads the email (the tenant record), not the
    // platform's.
    const tenant = await db.prisma.tenant.findUnique({ where: { id: row.tenantId } });
    const bakeryName = tenant?.name || process.env.BUSINESS_NAME || 'BakeFlow';

    const items = Array.isArray(row.items) ? row.items : [];
    const itemRowsHtml = items.map(i =>
      `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee">${escHtml(i.name)}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:center">${escHtml(i.qty)}</td><td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">₹${(Number(i.qty) * Number(i.unitPrice)).toFixed(2)}</td></tr>`
    ).join('');
    const itemLinesText = items.map(i => `- ${i.name} x ${i.qty} — Rs.${(Number(i.qty) * Number(i.unitPrice)).toFixed(2)}`).join('\n');

    const subject = `Invoice ${row.invoiceNumber} from ${bakeryName}`;
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#2b2118">
      <h2 style="margin:0 0 4px">${escHtml(bakeryName)}</h2>
      <p style="margin:0 0 16px;color:#6b5d4f">Invoice <strong>${escHtml(row.invoiceNumber)}</strong> · ${escHtml(row.date)}</p>
      <p>Hello ${escHtml(String(row.customerName || '').split(' ')[0])}, thank you for your order. Here is your invoice:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><th style="text-align:left;padding:6px 8px;border-bottom:2px solid #e5d5bd">Item</th><th style="padding:6px 8px;border-bottom:2px solid #e5d5bd">Qty</th><th style="text-align:right;padding:6px 8px;border-bottom:2px solid #e5d5bd">Amount</th></tr>
        ${itemRowsHtml}
      </table>
      <p style="margin:4px 0">Subtotal: ₹${Number(row.subtotal).toFixed(2)}</p>
      ${Number(row.gstAmt) > 0 ? `<p style="margin:4px 0">GST (${row.gstPct}%): ₹${Number(row.gstAmt).toFixed(2)}</p>` : ''}
      ${Number(row.discountAmt) > 0 ? `<p style="margin:4px 0">Discount: − ₹${Number(row.discountAmt).toFixed(2)}</p>` : ''}
      <p style="margin:8px 0;font-size:18px"><strong>Total: ₹${Number(row.totalAmount).toFixed(2)}</strong></p>
      <p style="margin:4px 0;color:#6b5d4f">Payment method: ${escHtml(row.paymentMethod || 'Cash')}</p>
      ${row.notes ? `<p style="margin:4px 0;color:#6b5d4f">Note: ${escHtml(row.notes)}</p>` : ''}
      <p style="margin:16px 0 0;color:#6b5d4f">We hope you love it!<br>— ${escHtml(bakeryName)} (via BakeFlow)</p>
    </div>`;
    const text = `${bakeryName}\nInvoice ${row.invoiceNumber} · ${row.date}\n\nHello ${String(row.customerName || '').split(' ')[0]}, thank you for your order.\n\nItems:\n${itemLinesText}\n\nSubtotal: Rs.${Number(row.subtotal).toFixed(2)}${Number(row.gstAmt) > 0 ? `\nGST (${row.gstPct}%): Rs.${Number(row.gstAmt).toFixed(2)}` : ''}${Number(row.discountAmt) > 0 ? `\nDiscount: - Rs.${Number(row.discountAmt).toFixed(2)}` : ''}\nTotal: Rs.${Number(row.totalAmount).toFixed(2)}\nPayment method: ${row.paymentMethod || 'Cash'}\n\n— ${bakeryName} (via BakeFlow)`;

    const sent = await mailer.sendEmail({ to, subject, html, text });
    if (!sent.ok) {
      if (sent.error === 'not_configured') {
        return res.status(503).json({ success: false, error: 'Email sending is not configured on this server yet. Please ask your BakeFlow administrator to enable it.' });
      }
      return res.status(502).json({ success: false, error: 'The invoice email could not be sent. Please try again.' });
    }

    row.emailSent = true;
    row.emailSentAt = new Date().toLocaleString('en-IN');
    row.emailSentBy = e.name;
    await db.updateRow('SalesInvoices', row._rowIndex, row);
    await db.addLog('SEND_INVOICE_EMAIL', `${row.invoiceNumber} → ${to}`, e.name, e.email, 'SalesInvoice', row.id);
    res.json({ success: true, to });
  } catch (err) {
    console.error('[sales] Email:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST - mark inventory as deducted
router.post('/:id/deduct-inventory', async (req, res) => {
  try {
    const rows = await db.getAll('SalesInvoices');
    const row = rows.find(r => r.id === req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    const e = emp(req);
    // Mark as deducted (actual ingredient deduction is manual; this flags the invoice)
    row.inventoryDeducted = true;
    row.inventoryDeductedAt = new Date().toLocaleString('en-IN');
    await db.updateRow('SalesInvoices', row._rowIndex, row);
    await db.addLog('DEDUCT_INVENTORY', `${row.invoiceNumber}`, e.name, e.email, 'SalesInvoice', row.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
