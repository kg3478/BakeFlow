// ── Plan recharge reminders ─────────────────────────────────────────
// The prepaid model has no auto-debit, so a bakery that forgets to
// recharge would lapse by surprise. Two emails prevent that: one at
// the 3-day mark, one at the 1-day mark before planExpiresAt — for
// pilot bakeries (pick a plan) and paid bakeries (recharge/switch)
// alike.
//
// Dedupe without extra bookkeeping tables: each Tenant row stamps the
// planExpiresAt value a reminder was sent for (reminder3dFor /
// reminder1dFor). A recharge changes planExpiresAt, so the stamps stop
// matching and the reminders re-arm for the new period on their own.
// Per sweep, a tenant receives at most one email — the most urgent
// unsent one; sending the 1-day reminder also stamps the 3-day slot
// (superseded, never sent late).

const db = require('../sheets/sheetsClient');
const mailer = require('./mailer');
const { resolvePlan } = require('../config/plans');

const DAY_MS = 24 * 60 * 60 * 1000;
const SYSTEM_GOOGLE_IDS = ['default-google-id', 'demo-google-id-bakeflow', 'demo-live-google-id-bakeflow'];
const SYSTEM_EMAILS = ['default@bakeflow.app', 'demo@bakeflow.app', 'demo-live@bakeflow.app'];

function isSystemOrDemo(t) {
  return SYSTEM_GOOGLE_IDS.includes(t.googleId) || SYSTEM_EMAILS.includes(t.email) || String(t.email || '').endsWith('@bakeflow.app');
}

async function sweepPlanReminders() {
  const now = Date.now();
  const tenants = await db.prisma.tenant.findMany({
    where: {
      status: 'active',
      plan: { in: ['pilot', 'tier2', 'tier3'] },
      planExpiresAt: { not: null, gt: new Date(now), lte: new Date(now + 3 * DAY_MS) },
    },
  });

  let sent3 = 0, sent1 = 0, skipped = 0;
  for (const t of tenants) {
    if (isSystemOrDemo(t)) { skipped++; continue; }
    const expMs = new Date(t.planExpiresAt).getTime();
    const stampMatches = (d) => !!d && new Date(d).getTime() === expMs;
    const plan = resolvePlan(t.plan);
    const base = { bakeryName: t.name, planName: plan.name, isPilot: t.plan === 'pilot' };

    if (expMs <= now + DAY_MS && !stampMatches(t.reminder1dFor)) {
      const sent = await mailer.sendPlanReminderEmail(t.email, { ...base, stage: '1d' });
      if (sent.ok) {
        await db.prisma.tenant.update({
          where: { id: t.id },
          data: { reminder1dFor: t.planExpiresAt, reminder3dFor: stampMatches(t.reminder3dFor) ? t.reminder3dFor : t.planExpiresAt },
        });
        try { await db.addLogForTenant(t.id, 'PLAN_REMINDER_SENT', `1-day recharge reminder emailed (plan ${t.plan}, expires ${new Date(expMs).toISOString()})`, 'System (Reminders)', '', 'Tenant', t.id); } catch { /* audit is best-effort here */ }
        sent1++;
      }
    } else if (!stampMatches(t.reminder3dFor)) {
      const sent = await mailer.sendPlanReminderEmail(t.email, { ...base, stage: '3d' });
      if (sent.ok) {
        await db.prisma.tenant.update({ where: { id: t.id }, data: { reminder3dFor: t.planExpiresAt } });
        try { await db.addLogForTenant(t.id, 'PLAN_REMINDER_SENT', `3-day recharge reminder emailed (plan ${t.plan}, expires ${new Date(expMs).toISOString()})`, 'System (Reminders)', '', 'Tenant', t.id); } catch { /* audit is best-effort here */ }
        sent3++;
      }
    }
  }
  return { scanned: tenants.length, sent3, sent1, skipped };
}

module.exports = { sweepPlanReminders };
