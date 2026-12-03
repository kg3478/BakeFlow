// ── BakeFlow plans — THE single source of truth (prepaid recharge model) ─────────────
// Every price, quota and plan rule in the product reads from this file:
// the quota enforcer, the plan-expiry gate, the admin console, the public
// pricing endpoint and the plan-choice wall. Never hard-code a price or a
// limit anywhere else — change it here and it changes everywhere.
//
// Model (owner decisions, 3 Dec 2026 — see docs/14):
//   pilot  — free 30-day trial with ALL features (Tier 2 + Tier 3), gated
//            by a one-time ₹1 Razorpay validation payment at onboarding.
//   tier2  — "Base": the complete current product. ₹999/mo (launch price,
//            struck through from ₹2,999).
//   tier3  — "Advanced": Base + Ready Stock, retail items, returns.
//            ₹1,999/mo (launch price, struck through from ₹4,999).
//   free   — legacy Free Beta plan (pre-Dec-2026 tenants). Grandfathered:
//            never sold, never expiry-gated (their planExpiresAt is null).

const PILOT_DAYS = 30;

const PLANS = {
  pilot: {
    id: 'pilot',
    name: 'Free Trial',
    price: 1, // ₹1 one-time validation payment, then 30 days free
    anchorPrice: null,
    periodDays: PILOT_DAYS,
    quotas: { gemini_scans: 1000, whatsapp_sends: 2000, email_sends: 2000 },
    features: [
      'Every feature unlocked — Tier 2 and Tier 3 alike',
      '30 days to run your real bakery on it',
      'No card commitment beyond the ₹1 validation',
    ],
  },
  tier2: {
    id: 'tier2',
    name: 'Base',
    price: 999,
    anchorPrice: 2999,
    periodDays: 30,
    quotas: { gemini_scans: 200, whatsapp_sends: 500, email_sends: 500 },
    features: [
      'Ingredients & packaging inventory with low-stock alerts',
      'Cost calculator with true margin & food-cost %',
      'Product catalog, custom orders & GST invoices',
      'AI supplier-invoice scanning',
      'Customers, team accounts, audit log & reports',
    ],
  },
  tier3: {
    id: 'tier3',
    name: 'Advanced',
    price: 1999,
    anchorPrice: 4999,
    periodDays: 30,
    quotas: { gemini_scans: 1000, whatsapp_sends: 2000, email_sends: 2000 },
    features: [
      'Everything in Base',
      'Ready Stock — finished-goods batches with expiry & FEFO',
      'Retail items (candles, caps, poppers) as invoice add-ons',
      'Customer returns handling',
      'Highest usage quotas',
    ],
  },
  free: {
    id: 'free',
    name: 'Free Beta (legacy)',
    price: 0,
    anchorPrice: null,
    periodDays: null,
    quotas: { gemini_scans: 30, whatsapp_sends: 50, email_sends: 50 },
    features: [],
  },
};

// Plan ids used before the Dec 2026 tier model. Aliased, never stored again.
const LEGACY_PLAN_ALIASES = { starter: 'tier2', pro: 'tier3' };

function resolvePlan(planId) {
  const id = LEGACY_PLAN_ALIASES[planId] || planId || 'free';
  return PLANS[id] || PLANS.free;
}

// What the pricing screens may show: the three sellable plans, in order.
function publicPlans() {
  return ['pilot', 'tier2', 'tier3'].map((id) => {
    const p = PLANS[id];
    return {
      id: p.id,
      name: p.name,
      // Prices are not quoted on customer surfaces right now (owner
      // decision, 3 Dec 2026). Amounts stay in PLANS as the single
      // server-side source for billing; the public payload hides them.
      price: null,
      anchorPrice: null,
      periodDays: p.periodDays,
      quotas: p.quotas,
      features: p.features,
    };
  });
}

module.exports = { PLANS, LEGACY_PLAN_ALIASES, PILOT_DAYS, resolvePlan, publicPlans };
