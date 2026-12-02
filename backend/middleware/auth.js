const jwt = require('jsonwebtoken');
const db = require('../sheets/sheetsClient');

module.exports = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    return res.status(401).json({ success: false, error: 'Authorization header required' });
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({ success: false, error: 'Token format must be Bearer <token>' });
  }

  const token = parts[1];
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
      console.error('[Auth Middleware] JWT_SECRET is not set in environment variables!');
      return res.status(500).json({ success: false, error: 'Server configuration error' });
    }
    const decoded = jwt.verify(token, secret);

    // Verify tenant status for ERP routes (exclude platform admin API routes)
    const isApiAdminRoute = req.path.startsWith('/admin') || req.path.startsWith('/api/admin');
    const isDemoSession = decoded.isDemo === true;
    if (!isApiAdminRoute && !isDemoSession && decoded.tenantId) {
      const tenant = await db.prisma.tenant.findUnique({
        where: { id: decoded.tenantId }
      });
      if (!tenant || tenant.status === 'suspended') {
        return res.status(403).json({ success: false, error: 'Access Denied: This bakery account is suspended. Please contact platform support.' });
      }

      // Plan-period gate (Dec 2026 tier model — replaces the old 60-day
      // Free Beta rule). A tenant is gated only when a plan period end is
      // recorded AND has passed: an expired pilot, or a subscription that
      // was not renewed. Tenants with planExpiresAt = null (grandfathered,
      // onboarded before the tier model) are never gated. The frontend
      // turns code PLAN_EXPIRED into the plan-choice wall; the tenant's
      // data is untouched and access restores the moment a plan is active.
      if (tenant.planExpiresAt && new Date(tenant.planExpiresAt).getTime() < Date.now()) {
        return res.status(403).json({
          success: false,
          code: 'PLAN_EXPIRED',
          planExpired: true,
          plan: tenant.plan,
          planExpiresAt: tenant.planExpiresAt,
          error: 'Your plan period has ended. Please choose a plan to continue using BakeFlow.'
        });
      }
    }

    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
};
