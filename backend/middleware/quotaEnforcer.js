const db = require('../sheets/sheetsClient');
const { PLANS, resolvePlan } = require('../config/plans');

// Quotas come from the single plans config (backend/config/plans.js).
// Legacy plan ids (starter/pro) resolve to their tier equivalents there.
const PLAN_LIMITS = {};
for (const id of Object.keys(PLANS)) PLAN_LIMITS[id] = PLANS[id].quotas;
PLAN_LIMITS.starter = PLANS.tier2.quotas;
PLAN_LIMITS.pro = PLANS.tier3.quotas;

// The public demo shares the platform's Gemini key and resets freely, so
// without a cap anyone could burn the platform's scan quota through it.
// In-memory daily counter (resets on server restart — a damper, not a ledger).
let demoScanCounter = { day: '', count: 0 };

async function enforceQuota(req, res, next) {
  const tenantId = req.user?.tenantId;

  if (req.user?.isDemo || req.user?.role === 'demo_admin') {
    const p = req.baseUrl + req.path;
    if (p.includes('/scan')) {
      const today = new Date().toISOString().slice(0, 10);
      if (demoScanCounter.day !== today) demoScanCounter = { day: today, count: 0 };
      demoScanCounter.count++;
      const cap = parseInt(process.env.DEMO_SCAN_DAILY_CAP || '100', 10);
      if (demoScanCounter.count > cap) {
        return res.status(429).json({
          success: false,
          error: 'The demo has reached its daily scan limit. Please try again tomorrow — or create your own bakery account to scan without demo limits.'
        });
      }
    }
    return next();
  }

  if (!tenantId) return next();

  const path = req.baseUrl + req.path; // e.g. /api/invoice/scan or /api/sales/:id/whatsapp

  try {
    const tenant = await db.prisma.tenant.findUnique({
      where: { id: tenantId }
    });

    if (!tenant) return next();

    const plan = tenant.plan || 'free';
    const limits = resolvePlan(plan).quotas;

    const now = new Date();
    const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startTimestamp = firstDayOfMonth.getTime();

    // Check Gemini AI scan limit
    if (path.includes('/scan')) {
      const scanCount = await db.prisma.auditLog.count({
        where: {
          tenantId,
          action: 'SCAN_INVOICE',
          timestamp: { gte: startTimestamp }
        }
      });

      if (scanCount >= limits.gemini_scans) {
        return res.status(402).json({
          success: false,
          error: `Quota Exceeded: Your current plan (${plan}) allows a maximum of ${limits.gemini_scans} Gemini AI scans per month. Please contact support to upgrade.`
        });
      }
    }

    // Check invoice email limit (Resend)
    if (path.includes('/send-email')) {
      const emailCount = await db.prisma.auditLog.count({
        where: {
          tenantId,
          action: 'SEND_INVOICE_EMAIL',
          timestamp: { gte: startTimestamp }
        }
      });

      if (emailCount >= limits.email_sends) {
        return res.status(402).json({
          success: false,
          error: `Quota Exceeded: Your current plan (${plan}) allows a maximum of ${limits.email_sends} invoice emails per month. Please contact support to upgrade.`
        });
      }
    }

    // Check Twilio WhatsApp limit
    if (path.includes('/whatsapp')) {
      const whatsappCount = await db.prisma.auditLog.count({
        where: {
          tenantId,
          action: 'SEND_WHATSAPP',
          timestamp: { gte: startTimestamp }
        }
      });

      if (whatsappCount >= limits.whatsapp_sends) {
        return res.status(402).json({
          success: false,
          error: `Quota Exceeded: Your current plan (${plan}) allows a maximum of ${limits.whatsapp_sends} Twilio WhatsApp messages per month. Please contact support to upgrade.`
        });
      }
    }

    next();
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
}

module.exports = enforceQuota;
