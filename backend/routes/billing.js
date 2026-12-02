const express = require('express');
const db = require('../sheets/sheetsClient');
const billing = require('../services/billing');
const { resolvePlan } = require('../config/plans');

const router = express.Router();

// POST /api/billing/checkout { planId: 'tier2' | 'tier3' }
// Creates a BillingOrder + Razorpay order for the signed-in tenant's
// plan purchase / renewal. The amount comes from the plans config —
// never from the request.
router.post('/checkout', async (req, res) => {
  try {
    if (!req.user || !req.user.tenantId) {
      return res.status(400).json({ success: false, error: 'Checkout is for a signed-in bakery.' });
    }
    if (req.user.isDemo) {
      return res.status(403).json({ success: false, error: 'The demo cannot buy a plan.' });
    }
    if (billing.isMock() && !billing.mockAllowed()) {
      return res.status(503).json({ success: false, error: 'Billing is not configured on this server yet.' });
    }
    const plan = resolvePlan(req.body && req.body.planId);
    if (plan.id !== 'tier2' && plan.id !== 'tier3') {
      return res.status(400).json({ success: false, error: 'Choose the Core or Live Bakery plan.' });
    }
    const tenant = await db.prisma.tenant.findUnique({ where: { id: req.user.tenantId } });
    if (!tenant) return res.status(404).json({ success: false, error: 'Bakery not found.' });

    const { order, keyId, mock } = await billing.createBillingOrder({
      tenantId: tenant.id,
      email: tenant.email,
      purpose: 'subscription',
      planId: plan.id,
      amountRupees: plan.price,
    });
    res.json({
      success: true,
      orderId: order.id,
      razorpayOrderId: order.razorpayOrderId,
      amount: order.amount,
      currency: order.currency,
      keyId,
      mock,
      plan: { id: plan.id, name: plan.name, price: plan.price },
      prefill: { email: tenant.email, name: tenant.name },
    });
  } catch (err) {
    console.error('[billing] checkout:', err.message);
    res.status(500).json({ success: false, error: 'Could not start the payment. Please try again.' });
  }
});

// POST /api/billing/verify { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// The checkout success callback. The plan is applied ONLY when the
// signature verifies — a browser claiming "paid" is never enough.
router.post('/verify', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, error: 'Payment details are incomplete.' });
    }
    const order = await db.prisma.billingOrder.findFirst({ where: { razorpayOrderId: razorpay_order_id } });
    if (!order || order.purpose !== 'subscription' || order.tenantId !== (req.user && req.user.tenantId)) {
      return res.status(404).json({ success: false, error: 'Payment order not found.' });
    }
    if (!billing.verifyPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
      return res.status(400).json({ success: false, error: 'Payment verification failed.' });
    }
    const result = await billing.applyPaidOrder(order, razorpay_payment_id);
    res.json({ success: true, applied: result.applied });
  } catch (err) {
    console.error('[billing] verify:', err.message);
    res.status(500).json({ success: false, error: 'Payment verification failed. If money was deducted, it will reflect via webhook shortly.' });
  }
});

// POST /api/billing/mock-pay { orderId }
// Local/test-rig only: simulates a completed payment. Hard-404 unless
// billing is in mock mode AND the server is not production.
router.post('/mock-pay', async (req, res) => {
  if (!billing.mockAllowed()) return res.status(404).json({ success: false, error: 'Not found.' });
  try {
    const order = await db.prisma.billingOrder.findUnique({ where: { id: (req.body || {}).orderId || '' } });
    if (!order || order.purpose !== 'subscription' || order.tenantId !== (req.user && req.user.tenantId)) {
      return res.status(404).json({ success: false, error: 'Payment order not found.' });
    }
    const result = await billing.applyPaidOrder(order, 'pay_mock_' + order.id.slice(0, 8));
    res.json({ success: true, applied: result.applied });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/billing/status — the tenant's plan state + recent payments.
router.get('/status', async (req, res) => {
  try {
    if (!req.user || !req.user.tenantId) return res.status(400).json({ success: false, error: 'No bakery in session.' });
    const tenant = await db.prisma.tenant.findUnique({ where: { id: req.user.tenantId } });
    if (!tenant) return res.status(404).json({ success: false, error: 'Bakery not found.' });
    const plan = resolvePlan(tenant.plan);
    const orders = await db.prisma.billingOrder.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    res.json({
      success: true,
      plan: plan.id,
      planName: plan.name,
      planExpiresAt: tenant.planExpiresAt,
      daysRemaining: tenant.planExpiresAt ? Math.max(0, Math.ceil((new Date(tenant.planExpiresAt).getTime() - Date.now()) / 86400000)) : null,
      billingMode: billing.mode(),
      orders: orders.map((o) => ({ id: o.id, purpose: o.purpose, planId: o.planId, amount: o.amount, status: o.status, createdAt: o.createdAt, paidAt: o.paidAt })),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/billing/webhook — Razorpay server-to-server events.
// Mounted in server.js with a RAW body parser before the JSON parser:
// the signature covers the exact bytes received. Idempotent — Razorpay
// retries webhooks, and applyPaidOrder applies a payment once.
async function webhookHandler(req, res) {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (!billing.verifyWebhookSignature(rawBody, signature)) {
      return res.status(400).json({ success: false, error: 'Invalid webhook signature.' });
    }
    let event;
    try { event = JSON.parse(rawBody.toString('utf8')); } catch { return res.status(400).json({ success: false, error: 'Invalid payload.' }); }

    const entity = (event.payload && event.payload.payment && event.payload.payment.entity)
      || (event.payload && event.payload.order && event.payload.order.entity) || {};
    const orderId = entity.order_id || entity.id;
    if (orderId) {
      const order = await db.prisma.billingOrder.findFirst({ where: { razorpayOrderId: orderId } });
      if (order) {
        if (event.event === 'payment.captured' || event.event === 'order.paid') {
          await billing.applyPaidOrder(order, entity.payment_id || entity.id);
        } else if (event.event === 'payment.failed') {
          await billing.markOrderFailed(order);
        }
      } else {
        console.warn('[billing] webhook for unknown order:', orderId, event.event);
      }
    }
    res.json({ received: true });
  } catch (err) {
    console.error('[billing] webhook:', err.message);
    res.status(500).json({ success: false, error: 'Webhook processing failed.' });
  }
}

module.exports = { router, webhookHandler };
