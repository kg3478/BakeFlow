// ── Billing — the ONE place money moves ─────────────────────────────────
// Razorpay takes exactly two kinds of payment for the platform:
//   1. the ₹1 pilot-validation payment at onboarding (before a request
//      may reach the admin approval queue), and
//   2. plan purchases / renewals for Tier 2 and Tier 3.
// Prices come only from backend/config/plans.js. Every payment is a
// BillingOrder row; an order becomes 'paid' only through a
// signature-verified path (checkout verify, or the HMAC-verified
// webhook), and applyPaidOrder() is idempotent — a payment reported
// twice is applied once.
//
// Mode is derived from the KEY ITSELF, never from a label env var:
// a key id starting 'rzp_live_' is live, 'rzp_test_' is test. With no
// keys configured the service runs in mock mode (local development and
// the test rig) — and mock mode hard-refuses to operate when
// NODE_ENV=production, so a misconfigured deploy can never "simulate"
// a real payment.

const crypto = require('crypto');
const db = require('../sheets/sheetsClient');
const { PLANS, resolvePlan } = require('../config/plans');

const DAY_MS = 24 * 60 * 60 * 1000;
const RAZORPAY_API = 'https://api.razorpay.com/v1';

function keyId() { return process.env.RAZORPAY_KEY_ID || ''; }
function keySecret() { return process.env.RAZORPAY_KEY_SECRET || ''; }
function webhookSecret() { return process.env.RAZORPAY_WEBHOOK_SECRET || ''; }

function parseKeyMode(id) {
  if (!id) return 'mock';
  if (id.startsWith('rzp_live_')) return 'live';
  if (id.startsWith('rzp_test_')) return 'test';
  return 'mock';
}

function mode() {
  if (!keyId() || !keySecret()) return 'mock';
  return parseKeyMode(keyId());
}

function isMock() { return mode() === 'mock'; }

// Mock may run only outside production. In production without keys the
// honest answer is "billing is not configured", never a fake payment.
function mockAllowed() { return isMock() && process.env.NODE_ENV !== 'production'; }

function publicKeyId() { return isMock() ? '' : keyId(); }

async function createRazorpayOrder(amountPaise, receipt, notes) {
  if (isMock()) {
    return { id: 'order_mock_' + crypto.randomBytes(8).toString('hex'), amount: amountPaise, currency: 'INR', status: 'created' };
  }
  const auth = Buffer.from(`${keyId()}:${keySecret()}`).toString('base64');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const resp = await fetch(`${RAZORPAY_API}/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
      body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, notes: notes || {} }),
      signal: ctrl.signal,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.id) {
      throw new Error(`Razorpay order creation failed (${resp.status}): ${data.error?.description || 'unknown error'}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Creates the BillingOrder row plus the Razorpay order behind it.
// amountRupees is taken from the plans config by the caller — never
// from the request body.
async function createBillingOrder({ tenantId = null, email, purpose, planId = null, amountRupees }) {
  const amount = Math.round(Number(amountRupees) * 100);
  const order = await db.prisma.billingOrder.create({
    data: { tenantId, email: String(email).toLowerCase(), purpose, planId, amount, currency: 'INR', status: 'created' },
  });
  const rzp = await createRazorpayOrder(amount, order.id, { billingOrderId: order.id, purpose, planId: planId || '' });
  const updated = await db.prisma.billingOrder.update({
    where: { id: order.id },
    data: { razorpayOrderId: rzp.id },
  });
  return { order: updated, keyId: publicKeyId(), mock: isMock() };
}

function timingSafeEqualHex(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// Razorpay checkout signature: HMAC-SHA256 of "order_id|payment_id"
// keyed with the API key secret.
function verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, signature) {
  if (isMock()) return false; // mock mode has no signatures — mock-pay is the only path
  const expected = crypto.createHmac('sha256', keySecret())
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  return timingSafeEqualHex(expected, signature);
}

// Webhook signature: HMAC-SHA256 of the exact raw request body, keyed
// with the webhook secret configured in the Razorpay dashboard.
function verifyWebhookSignature(rawBody, signature) {
  const secret = webhookSecret();
  if (!secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeEqualHex(expected, signature);
}

// Marks an order paid and applies its effect exactly once. Returns
// { applied: true } the first time, { applied: false, reason } after.
async function applyPaidOrder(order, razorpayPaymentId) {
  if (!order) return { applied: false, reason: 'no_order' };
  if (order.status === 'paid') return { applied: false, reason: 'already_paid' };

  const paid = await db.prisma.billingOrder.update({
    where: { id: order.id },
    data: { status: 'paid', paidAt: new Date(), razorpayPaymentId: razorpayPaymentId || order.razorpayPaymentId || null },
  });

  if (order.purpose === 'subscription' && order.tenantId && order.planId) {
    const plan = resolvePlan(order.planId);
    const tenant = await db.prisma.tenant.findUnique({ where: { id: order.tenantId } });
    if (tenant && plan.periodDays) {
      // Renewals stack fairly: extend from the current period end when
      // it is still in the future, otherwise from now.
      const now = Date.now();
      const currentEnd = tenant.planExpiresAt ? new Date(tenant.planExpiresAt).getTime() : 0;
      const base = currentEnd > now ? currentEnd : now;
      await db.prisma.tenant.update({
        where: { id: tenant.id },
        data: { plan: plan.id, planExpiresAt: new Date(base + plan.periodDays * DAY_MS) },
      });
      try {
        await db.addLogForTenant(tenant.id, 'SUBSCRIPTION_PAID', `${plan.name} plan activated/extended — ₹${plan.price} paid (order ${order.id})`, 'System (Billing)', '', 'Tenant', tenant.id);
      } catch (e) { console.warn('[billing] audit log failed:', e.message); }
    }
  }
  return { applied: true, order: paid };
}

async function markOrderFailed(order) {
  if (!order || order.status === 'paid' || order.status === 'failed') return;
  await db.prisma.billingOrder.update({ where: { id: order.id }, data: { status: 'failed' } });
}

module.exports = {
  PLANS,
  mode, isMock, mockAllowed, parseKeyMode, publicKeyId,
  createBillingOrder, verifyPaymentSignature, verifyWebhookSignature,
  applyPaidOrder, markOrderFailed,
};
