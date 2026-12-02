const express = require('express');
const router = express.Router();
const db = require('../sheets/sheetsClient');
const bcrypt = require('bcryptjs');
const { PLANS, resolvePlan } = require('../config/plans');

// End of a fresh plan period starting now (pilot and paid plans alike run
// in 30-day periods — see backend/config/plans.js).
function periodEnd(planId) {
  const days = resolvePlan(planId).periodDays || 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

// Middleware to require role: 'platform_admin'
const requirePlatformAdmin = async (req, res, next) => {
  if (req.user?.role !== 'platform_admin') {
    return res.status(403).json({ success: false, error: 'Forbidden: Platform administrator access required' });
  }
  next();
};

router.use(requirePlatformAdmin);

// GET /api/admin/tenants
// List all tenants with stats
router.get('/tenants', async (req, res) => {
  try {
    const tenants = await db.prisma.tenant.findMany({
      include: {
        _count: {
          select: {
            users: true,
            products: true,
            salesInvoices: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    res.json(tenants.map(t => ({
      id: t.id,
      name: t.name,
      email: t.email,
      googleId: t.googleId,
      status: t.status,
      plan: t.plan,
      createdAt: t.createdAt,
      userCount: t._count.users,
      productCount: t._count.products,
      salesCount: t._count.salesInvoices
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/tenants
// Onboard a new bakery (supports upsert to reactivate/update existing tenants & passwords)
router.post('/tenants', async (req, res) => {
  const { name, email, googleId, plan, phone, password } = req.body;
  if (!name || !email || !googleId) {
    return res.status(400).json({ error: 'Bakery name, owner email, and Google ID are required' });
  }

  try {
    // Plan ids resolve through the single plans config: legacy ids
    // (starter/pro) map to their tiers, and the retired 'free' beta
    // onboards onto the 30-day all-features pilot instead.
    const targetPlan = !plan || plan === 'free' ? 'pilot' : resolvePlan(plan).id;
    
    // Hash the password if provided
    let hashedPassword = null;
    if (password) {
      hashedPassword = await bcrypt.hash(password, 12);
    }

    // Check for an existing tenant by Google ID and by email SEPARATELY.
    // A single OR lookup can return the email match while the Google ID
    // belongs to a different tenant; stamping that Google ID onto the
    // email-matched tenant then crashes with a unique-constraint error.
    const tenantByGoogleId = await db.prisma.tenant.findUnique({
      where: { googleId }
    });
    const tenantByEmail = await db.prisma.tenant.findFirst({
      where: { email }
    });

    if (tenantByGoogleId && tenantByEmail && tenantByGoogleId.id !== tenantByEmail.id) {
      return res.status(409).json({
        error: `This Google ID already belongs to the bakery "${tenantByGoogleId.name}", but this email belongs to "${tenantByEmail.name}". One Google account can own only one bakery — use a different Google ID for the new bakery, or delete the conflicting bakery first.`
      });
    }

    const existingTenant = tenantByGoogleId || tenantByEmail;

    if (existingTenant) {
      // Update existing tenant to active status, new plan, name, and phone
      const updatedTenant = await db.prisma.tenant.update({
        where: { id: existingTenant.id },
        data: {
          name,
          email,
          googleId,
          phone: phone || existingTenant.phone,
          plan: targetPlan,
          status: 'active',
          // A fresh period starts when the plan changes or the bakery is
          // being reactivated; an unrelated details edit keeps the clock.
          planExpiresAt: (existingTenant.plan !== targetPlan || existingTenant.status !== 'active')
            ? periodEnd(targetPlan)
            : existingTenant.planExpiresAt
        }
      });

      // Find the Owner user for this tenant
      const existingOwner = await db.prisma.user.findFirst({
        where: { tenantId: existingTenant.id, role: 'owner' }
      });

      if (existingOwner) {
        // Update existing owner user
        await db.prisma.user.update({
          where: { id: existingOwner.id },
          data: {
            name: name + ' Owner',
            email,
            phone: phone || existingOwner.phone,
            googleId,
            password: hashedPassword || existingOwner.password,
            active: true
          }
        });
      } else {
        // Create owner user if they didn't exist
        await db.prisma.user.create({
          data: {
            tenantId: existingTenant.id,
            name: name + ' Owner',
            email,
            phone: phone || null,
            googleId,
            role: 'owner',
            authMethod: 'google',
            password: hashedPassword,
            active: true
          }
        });
      }

      await db.addLogForTenant(updatedTenant.id, 'ADMIN_ONBOARD', 'Bakery details updated by platform admin', 'Platform Admin', '', 'Tenant', updatedTenant.id);
      return res.json(updatedTenant);
    }

    // Create brand new Tenant if none existed.
    // (The old 5-free-bakery cap was removed by owner decision, 3 Dec 2026:
    // a public pilot cannot turn away its 6th bakery.)
    const tenant = await db.prisma.tenant.create({
      data: {
        name,
        email,
        googleId,
        phone: phone || null,
        plan: targetPlan,
        planExpiresAt: periodEnd(targetPlan),
        status: 'active'
      }
    });

    // Automatically create the owner user account for this tenant
    await db.prisma.user.create({
      data: {
        tenantId: tenant.id,
        name: name + ' Owner',
        email: email,
        phone: phone || null,
        googleId: googleId,
        role: 'owner',
        authMethod: 'google',
        password: hashedPassword,
        active: true
      }
    });

    // Seed default setting rows (labour, overhead) for this new tenant
    await db.prisma.setting.create({
      data: {
        key: 'labour',
        tenantId: tenant.id,
        value: {
          roles: [
            { role: 'Baker', staffCount: 2, monthlySalary: 30000 },
            { role: 'Cake Decorator', staffCount: 1, monthlySalary: 35000 },
            { role: 'Production Helper', staffCount: 2, monthlySalary: 18000 }
          ],
          workingDays: 26,
          workingHours: 8,
          productiveTimePct: 75
        }
      }
    });

    await db.prisma.setting.create({
      data: {
        key: 'overhead',
        tenantId: tenant.id,
        value: {
          roles: [
            { role: 'Cashier & Sales', staffCount: 1, monthlySalary: 18000 },
            { role: 'Delivery Partner', staffCount: 1, monthlySalary: 15000 }
          ],
          occupancy: { rent: 15000, society: 1000, other: 0 },
          utilities: { electricity: 3000, gas: 1500, water: 500, fuel: 500, other: 0 },
          admin: { internetPhone: 800, software: 1200, professional: 1000, insurance: 500, other: 0 },
          marketing: { promo: 1500, commission: 2000, other: 0 },
          delivery: { fuel: 1000, thirdParty: 1500, other: 0 },
          maintenance: { repairs: 1000, cleaning: 1000, misc: 500 }
        }
      }
    });

    await db.addLogForTenant(tenant.id, 'ADMIN_ONBOARD', `Bakery onboarded by platform admin (plan: ${tenant.plan})`, 'Platform Admin', '', 'Tenant', tenant.id);
    res.json(tenant);
  } catch (err) {
    console.error('[Admin] Tenant onboarding failed:', err);
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'A bakery with this Google ID already exists. One Google account can own only one bakery.' });
    }
    res.status(500).json({ error: 'Onboarding failed on the server. Please try again.' });
  }
});

// PUT /api/admin/tenants/:id/suspend
// Suspend a bakery
router.put('/tenants/:id/suspend', async (req, res) => {
  try {
    const tenant = await db.prisma.tenant.update({
      where: { id: req.params.id },
      data: { status: 'suspended' }
    });
    await db.addLogForTenant(tenant.id, 'ADMIN_SUSPEND', 'Bakery suspended by platform admin', 'Platform Admin', '', 'Tenant', tenant.id);
    res.json(tenant);
  } catch (err) {
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Bakery not found.' });
    }
    console.error('[Admin] Suspend failed:', err);
    res.status(500).json({ error: 'Could not suspend this bakery. Please try again.' });
  }
});

// PUT /api/admin/tenants/:id/reactivate
// Reactivate a suspended bakery
router.put('/tenants/:id/reactivate', async (req, res) => {
  try {
    const tenant = await db.prisma.tenant.update({
      where: { id: req.params.id },
      data: { status: 'active' }
    });
    await db.addLogForTenant(tenant.id, 'ADMIN_REACTIVATE', 'Bakery reactivated by platform admin', 'Platform Admin', '', 'Tenant', tenant.id);
    res.json(tenant);
  } catch (err) {
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Bakery not found.' });
    }
    console.error('[Admin] Reactivate failed:', err);
    res.status(500).json({ error: 'Could not reactivate this bakery. Please try again.' });
  }
});

// PUT /api/admin/tenants/:id/reset-password
// Set a NEW password for a bakery's owner account. Passwords are stored
// bcrypt-hashed, so a saved password can never be viewed back — resetting
// is the only possible operation, by design.
router.put('/tenants/:id/reset-password', async (req, res) => {
  const { password } = req.body;
  if (!password || password.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }

  try {
    const tenant = await db.prisma.tenant.findUnique({
      where: { id: req.params.id }
    });
    if (!tenant) return res.status(404).json({ error: 'Bakery not found.' });

    const owner = await db.prisma.user.findFirst({
      where: { tenantId: tenant.id, role: 'owner' }
    });
    if (!owner) {
      return res.status(400).json({ error: 'This bakery has no owner account yet — approve its onboarding request first.' });
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    await db.prisma.user.update({
      where: { id: owner.id },
      data: { password: hashedPassword }
    });

    await db.addLogForTenant(tenant.id, 'ADMIN_RESET_PASSWORD', 'Owner password reset by platform admin', 'Platform Admin', '', 'Tenant', tenant.id);
    res.json({ success: true, message: `Password updated for the owner of "${tenant.name}".` });
  } catch (err) {
    console.error('[Admin] Reset password failed:', err);
    res.status(500).json({ error: 'Could not reset the password. Please try again.' });
  }
});

// DELETE /api/admin/tenants/:id
// Permanently delete a bakery and ALL of its data. The schema has no
// cascade deletes, so children are removed first inside one transaction:
// if anything fails, nothing is deleted.
router.delete('/tenants/:id', async (req, res) => {
  try {
    const tenant = await db.prisma.tenant.findUnique({
      where: { id: req.params.id }
    });
    if (!tenant) return res.status(404).json({ error: 'Bakery not found.' });

    await db.prisma.$transaction([
      db.prisma.userSession.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.apiKey.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.salesInvoice.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.order.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.product.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.ingredient.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.packaging.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.customer.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.setting.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.user.deleteMany({ where: { tenantId: tenant.id } }),
      db.prisma.tenant.delete({ where: { id: tenant.id } })
    ]);

    res.json({ success: true, message: `Bakery "${tenant.name}" and all of its data were permanently deleted.` });
  } catch (err) {
    console.error('[Admin] Delete tenant failed:', err);
    res.status(500).json({ error: 'Could not delete this bakery. Please try again.' });
  }
});

// GET /api/admin/metrics
// Return overall platform metrics
router.get('/metrics', async (req, res) => {
  try {
    const tenantCount = await db.prisma.tenant.count();
    const productCount = await db.prisma.product.count();
    const salesCount = await db.prisma.salesInvoice.count();
    const activeTenants = await db.prisma.tenant.count({ where: { status: 'active' } });

    res.json({
      tenantCount,
      activeTenants,
      productCount,
      salesCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/admin/tenants/:id/approve
// Approve a pending onboarding request
router.put('/tenants/:id/approve', async (req, res) => {
  try {
    const tenant = await db.prisma.tenant.findUnique({
      where: { id: req.params.id }
    });
    if (!tenant) return res.status(404).json({ error: 'Tenant onboarding request not found' });

    // Approving twice must be harmless: if this tenant is already active
    // with an owner account, there is nothing left to do.
    if (tenant.status === 'active') {
      const ownerExists = await db.prisma.user.findFirst({
        where: { tenantId: tenant.id, role: 'owner' }
      });
      if (ownerExists) {
        return res.json({ success: true, message: 'This request was already approved.' });
      }
    }

    // Activate the tenant and start its plan period. Approval is the
    // pilot trigger (owner decision, 3 Dec 2026): a request approved
    // without an explicit paid plan starts the 30-day all-features pilot
    // today. (The old 5-free-bakery cap was removed — see POST /tenants.)
    const approvedPlan = ['tier2', 'tier3'].includes(req.body?.plan) ? req.body.plan : 'pilot';
    await db.prisma.tenant.update({
      where: { id: req.params.id },
      data: { status: 'active', plan: approvedPlan, planExpiresAt: periodEnd(approvedPlan) }
    });

    // Create the Owner account (copies phone and password from the request record)
    // Skip if an owner already exists, so a repeated approve cannot duplicate it
    const existingOwner = await db.prisma.user.findFirst({
      where: { tenantId: tenant.id, role: 'owner' }
    });
    if (!existingOwner) await db.prisma.user.create({
      data: {
        tenantId: tenant.id,
        name: tenant.name + ' Owner',
        email: tenant.email,
        phone: tenant.phone,
        googleId: tenant.googleId,
        role: 'owner',
        authMethod: 'google',
        password: tenant.password,
        active: true
      }
    });

    // Clear password on tenant record for safety
    await db.prisma.tenant.update({
      where: { id: tenant.id },
      data: { password: null }
    });

    // Seed defaults — must match the current frontend settings shape
    // (DEFAULT_LABOUR / DEFAULT_OVERHEAD in frontend/js/app.js and
    // backend/sheets/sheetsClient.js). The old legacy shapes made new
    // bakeries open their settings to phantom defaults.
    await db.prisma.setting.create({
      data: {
        key: 'labour',
        tenantId: tenant.id,
        value: {
          roles: [
            { role: 'Baker', staffCount: 2, monthlySalary: 30000 },
            { role: 'Cake Decorator', staffCount: 1, monthlySalary: 35000 },
            { role: 'Production Helper', staffCount: 2, monthlySalary: 18000 }
          ],
          workingDays: 26,
          workingHours: 8,
          productiveTimePct: 75
        }
      }
    });

    await db.prisma.setting.create({
      data: {
        key: 'overhead',
        tenantId: tenant.id,
        value: {
          roles: [
            { role: 'Cashier & Sales', staffCount: 1, monthlySalary: 18000 },
            { role: 'Delivery Partner', staffCount: 1, monthlySalary: 15000 }
          ],
          occupancy: { rent: 15000, society: 1000, other: 0 },
          utilities: { electricity: 3000, gas: 1500, water: 500, fuel: 500, other: 0 },
          admin: { internetPhone: 800, software: 1200, professional: 1000, insurance: 500, other: 0 },
          marketing: { promo: 1500, commission: 2000, other: 0 },
          delivery: { fuel: 1000, thirdParty: 1500, other: 0 },
          maintenance: { repairs: 1000, cleaning: 1000, misc: 500 }
        }
      }
    });

    await db.addLogForTenant(tenant.id, 'ADMIN_APPROVE', 'Onboarding request approved by platform admin', 'Platform Admin', '', 'Tenant', tenant.id);
    res.json({ success: true, message: 'Onboarding request approved!' });
  } catch (err) {
    console.error('[Admin] Approve failed:', err);
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'This bakery already has an owner account or default settings — it looks already approved.' });
    }
    res.status(500).json({ error: 'Approval failed on the server. Please try again.' });
  }
});

// PATCH /api/admin/tenants/:id/plan
// Owner plan controls: set a tenant's plan and/or its period end — comps,
// goodwill extensions, manual renewals. Body (all optional, combined
// sensibly): { plan, extendDays, planExpiresAt }.
//   plan alone        → plan set, fresh period from today
//   extendDays        → period extended from the later of now / current end
//   planExpiresAt     → explicit period end (ISO date)
router.patch('/tenants/:id/plan', async (req, res) => {
  try {
    const tenant = await db.prisma.tenant.findUnique({
      where: { id: req.params.id }
    });
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

    const { plan, extendDays, planExpiresAt } = req.body || {};
    if (plan === undefined && extendDays === undefined && planExpiresAt === undefined) {
      return res.status(400).json({ error: 'Nothing to change: send plan, extendDays or planExpiresAt.' });
    }

    const data = {};
    let effectivePlan = tenant.plan;
    if (plan !== undefined) {
      // 'free' is a REAL assignment in this endpoint (unlike onboarding,
      // where it maps to the pilot): the owner may keep a chosen bakery
      // on free mode indefinitely — free-plan quotas and no period end,
      // so the bakery is never expiry-gated. Admin-only, never self-serve.
      effectivePlan = resolvePlan(plan).id;
      data.plan = effectivePlan;
    }
    if (plan !== undefined && effectivePlan === 'free') {
      data.planExpiresAt = null; // free mode: no clock, ever
    } else if (planExpiresAt !== undefined) {
      const d = new Date(planExpiresAt);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'planExpiresAt is not a valid date.' });
      data.planExpiresAt = d;
    } else if (extendDays !== undefined) {
      const days = Number(extendDays);
      if (!Number.isFinite(days) || days <= 0) return res.status(400).json({ error: 'extendDays must be a positive number.' });
      const currentEnd = tenant.planExpiresAt ? new Date(tenant.planExpiresAt).getTime() : 0;
      const base = currentEnd > Date.now() ? new Date(currentEnd) : new Date();
      data.planExpiresAt = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
    } else if (plan !== undefined) {
      data.planExpiresAt = periodEnd(effectivePlan);
    }

    const updated = await db.prisma.tenant.update({
      where: { id: tenant.id },
      data
    });
    await db.addLogForTenant(tenant.id, 'ADMIN_PLAN_CHANGE',
      `Plan set to ${updated.plan} by platform admin; period ends ${updated.planExpiresAt ? new Date(updated.planExpiresAt).toISOString().slice(0, 10) : '—'}`,
      'Platform Admin', '', 'Tenant', tenant.id);
    res.json({ success: true, tenant: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/plan-reminders/run
// Runs the recharge-reminder sweep on demand (it also runs on a timer
// in server.js). Platform admin only, like every route in this file.
router.post('/plan-reminders/run', async (req, res) => {
  try {
    const { sweepPlanReminders } = require('../services/reminders');
    const result = await sweepPlanReminders();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/admin/stats
// Platform-wide usage stats for cost calculation
router.get('/stats', async (req, res) => {
  try {
    const now        = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const lastMonth  = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);

    // ── Platform totals ──────────────────────────────────────
    const [
      totalTenants,
      activeTenants,
      totalUsers,
      totalSessions,
      totalInvoices,
      totalOrders,
      totalProducts,
      totalCustomers
    ] = await Promise.all([
      db.prisma.tenant.count(),
      db.prisma.tenant.count({ where: { status: 'active' } }),
      db.prisma.user.count({ where: { deleted: false } }),
      db.prisma.userSession.count(),
      db.prisma.salesInvoice.count({ where: { deleted: false } }),
      db.prisma.order.count({ where: { deleted: false } }),
      db.prisma.product.count({ where: { deleted: false } }),
      db.prisma.customer.count({ where: { deleted: false } })
    ]);

    // ── API usage (all time) ──────────────────────────────────
    const [totalScans, totalWhatsapp, thisMonthScans, thisMonthWhatsapp, lastMonthScans, lastMonthWhatsapp] =
      await Promise.all([
        db.prisma.auditLog.count({ where: { action: 'SCAN_INVOICE' } }),
        db.prisma.auditLog.count({ where: { action: 'SEND_WHATSAPP' } }),
        db.prisma.auditLog.count({ where: { action: 'SCAN_INVOICE',   date: { gte: monthStart.toISOString().slice(0,10) } } }),
        db.prisma.auditLog.count({ where: { action: 'SEND_WHATSAPP',  date: { gte: monthStart.toISOString().slice(0,10) } } }),
        db.prisma.auditLog.count({ where: { action: 'SCAN_INVOICE',   date: { gte: lastMonth.toISOString().slice(0,10), lte: lastMonthEnd.toISOString().slice(0,10) } } }),
        db.prisma.auditLog.count({ where: { action: 'SEND_WHATSAPP',  date: { gte: lastMonth.toISOString().slice(0,10), lte: lastMonthEnd.toISOString().slice(0,10) } } })
      ]);

    // ── Per-bakery breakdown ──────────────────────────────────
    const tenants = await db.prisma.tenant.findMany({
      where: { status: { not: 'pending' } },
      orderBy: { createdAt: 'desc' }
    });

    const perBakery = await Promise.all(tenants.map(async (t) => {
      const [scansTotal, whatsappTotal, scansMo, whatsappMo, invoices, orders, users, sessions, lastLog] =
        await Promise.all([
          db.prisma.auditLog.count({ where: { tenantId: t.id, action: 'SCAN_INVOICE' } }),
          db.prisma.auditLog.count({ where: { tenantId: t.id, action: 'SEND_WHATSAPP' } }),
          db.prisma.auditLog.count({ where: { tenantId: t.id, action: 'SCAN_INVOICE',  date: { gte: monthStart.toISOString().slice(0,10) } } }),
          db.prisma.auditLog.count({ where: { tenantId: t.id, action: 'SEND_WHATSAPP', date: { gte: monthStart.toISOString().slice(0,10) } } }),
          db.prisma.salesInvoice.count({ where: { tenantId: t.id, deleted: false } }),
          db.prisma.order.count({ where: { tenantId: t.id, deleted: false } }),
          db.prisma.user.count({ where: { tenantId: t.id, deleted: false } }),
          db.prisma.userSession.count({ where: { tenantId: t.id } }),
          db.prisma.auditLog.findFirst({ where: { tenantId: t.id }, orderBy: { timestamp: 'desc' }, select: { timestamp: true } })
        ]);

      // Cost estimates (approximate API costs)
      // Gemini Flash: ~$0.00025 per scan | Twilio WhatsApp: ~$0.005 per message
      const estimatedCost = (scansTotal * 0.00025) + (whatsappTotal * 0.005);
      const monthlyCost   = (scansMo    * 0.00025) + (whatsappMo    * 0.005);

      return {
        id: t.id, name: t.name, email: t.email,
        plan: t.plan, status: t.status, createdAt: t.createdAt,
        scansTotal, whatsappTotal, scansMo, whatsappMo,
        invoices, orders, users, sessions,
        lastActive: lastLog ? new Date(lastLog.timestamp).toISOString() : null,
        estimatedCost: +estimatedCost.toFixed(4),
        monthlyCost:   +monthlyCost.toFixed(4)
      };
    }));

    // ── Platform cost totals ──────────────────────────────────
    const totalEstimatedCost = +((totalScans * 0.00025) + (totalWhatsapp * 0.005)).toFixed(4);
    const monthlyEstimatedCost = +((thisMonthScans * 0.00025) + (thisMonthWhatsapp * 0.005)).toFixed(4);

    res.json({
      platform: {
        totalTenants, activeTenants,
        totalUsers, totalSessions,
        totalInvoices, totalOrders,
        totalProducts, totalCustomers
      },
      usage: {
        allTime:   { scans: totalScans,      whatsapp: totalWhatsapp,      cost: totalEstimatedCost },
        thisMonth: { scans: thisMonthScans,  whatsapp: thisMonthWhatsapp,  cost: monthlyEstimatedCost },
        lastMonth: { scans: lastMonthScans,  whatsapp: lastMonthWhatsapp }
      },
      perBakery
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
