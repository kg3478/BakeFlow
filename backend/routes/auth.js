const express = require('express');
const router = express.Router();
const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../sheets/sheetsClient');
const mailer = require('../services/mailer');
const billing = require('../services/billing');
const { PLANS, PILOT_DAYS } = require('../config/plans');

// ── Onboarding email OTP helpers ─────────────────────────────────────
// Codes are 6 digits, valid 10 minutes, single-use, attempt-capped at 5,
// and stored SHA-256 hashed (code + email) — never in plaintext.
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_OTP_MAX_ATTEMPTS = 5;

function hashOtp(email, code) {
  return crypto.createHash('sha256').update(`${String(email).toLowerCase()}:${code}`).digest('hex');
}

// Once a code verifies, the client carries a short-lived signed token
// binding that verification to the payment and submission steps, so
// neither can be reached without a verified email.
function issueOtpToken(email, otpRowId) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is not set');
  return jwt.sign({ purpose: 'otp_verified', email, otpRowId }, secret, { expiresIn: '15m' });
}

function readOtpToken(token, email) {
  try {
    const decoded = jwt.verify(String(token || ''), process.env.JWT_SECRET || '');
    if (decoded.purpose !== 'otp_verified') return null;
    if (String(decoded.email).toLowerCase() !== String(email).toLowerCase()) return null;
    return decoded;
  } catch { return null; }
}


const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID || '');

// Helper to issue JWT
function generateToken(payload) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is not set');
  const expiry = process.env.JWT_EXPIRY || '7d';
  return jwt.sign(payload, secret, { expiresIn: expiry });
}

// Helper to record a login session (non-blocking — failures don't break login)
async function recordSession(userId, tenantId, req) {
  try {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim()
            || req.socket?.remoteAddress
            || null;
    const ua = req.headers['user-agent']?.slice(0, 255) || null;

    const session = await db.prisma.userSession.create({
      data: { userId, tenantId, ipAddress: ip, userAgent: ua }
    });

    await db.prisma.user.update({
      where: { id: userId },
      data: {
        lastLoginAt: new Date(),
        loginCount: { increment: 1 }
      }
    });

    return session.id; // Return sessionId so frontend can store it
  } catch (err) {
    console.warn('[Session Record] Failed:', err.message);
    return null;
  }
}

// POST /api/auth/google
// Verifies Google ID token + admin password combo
router.post('/google', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) {
    return res.status(400).json({ success: false, error: 'Google token and password are required' });
  }

  try {
    // 1. Verify Google ID token
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(500).json({ success: false, error: 'Google client ID is not configured on the server' });
    }
    const ticket = await client.verifyIdToken({
      idToken: token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();



    // 3. Find tenant for this owner
    let tenantId = 'default-tenant-uuid';
    const tenant = await db.prisma.tenant.findFirst({
      where: {
        OR: [
          { googleId: payload.sub },
          { email: payload.email }
        ]
      }
    });
    if (tenant) {
      tenantId = tenant.id;
    }

    // Determine platform admin status
    const adminUser = await db.prisma.platformAdmin.findUnique({
      where: { email: payload.email }
    });
    const isPlatformAdmin = adminUser || (process.env.PLATFORM_ADMIN_EMAIL && payload.email === process.env.PLATFORM_ADMIN_EMAIL);
    let role = 'owner'; // Default to owner role

    // Look up the database user
    let dbUser = null;
    if (tenant) {
      dbUser = await db.prisma.user.findFirst({
        where: { tenantId, email: payload.email, deleted: false }
      });
    }

    // 2. Check Password
    let isMatch = false;

    // Check platform admin password first (if they are a platform admin)
    if (isPlatformAdmin) {
      const adminPass = process.env.ADMIN_PASSWORD;
      if (!adminPass) {
        return res.status(500).json({ success: false, error: 'ADMIN_PASSWORD is not configured on the server' });
      }
      let matchesAdmin = false;
      if (adminPass.startsWith('$2a$') || adminPass.startsWith('$2b$')) {
        matchesAdmin = await bcrypt.compare(password, adminPass);
      } else {
        matchesAdmin = (password === adminPass);
      }
      if (matchesAdmin) {
        isMatch = true;
        role = 'platform_admin';
      }
    }

    // If platform password didn't match (or they aren't a platform admin), check bakery owner password
    if (!isMatch) {
      if (dbUser && dbUser.password && dbUser.password.startsWith('$2')) {
        isMatch = await bcrypt.compare(password, dbUser.password);
        if (isMatch) {
          role = 'owner';
        }
      } else {
        // Fallback: If no password is set in DB yet, allow the ADMIN_PASSWORD to claim owner account
        const adminPass = process.env.ADMIN_PASSWORD;
        if (adminPass) {
          if (adminPass.startsWith('$2a$') || adminPass.startsWith('$2b$')) {
            isMatch = await bcrypt.compare(password, adminPass);
          } else {
            isMatch = (password === adminPass);
          }
          if (isMatch) {
            role = 'owner';
          }
        }
      }
    }

    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Invalid password' });
    }

    const userPayload = {
      role,
      name: dbUser ? dbUser.name : (payload.name || process.env.OWNER_NAME || 'Admin'),
      email: payload.email,
      picture: payload.picture || '',
      tenantId: tenantId,
      userId: dbUser ? dbUser.id : null
    };
    const jwtToken = generateToken(userPayload);
    await db.addLogForTenant(tenantId, 'LOGIN', 'Signed in with Google', `${userPayload.name} (${role === 'platform_admin' ? 'Platform Admin' : 'Owner'})`, userPayload.email, 'Session', '');

    // Record session for DB-backed owner users
    let sessionId = null;
    if (dbUser) {
      sessionId = await recordSession(dbUser.id, tenantId, req);
    }

    return res.json({
      success: true,
      token: jwtToken,
      user: userPayload,
      sessionId
    });
  } catch (err) {
    console.error('Google verification error:', err.message);
    return res.status(401).json({ success: false, error: 'Google sign-in verification failed: ' + err.message });
  }
});

// POST /api/auth/employee
// Supports BOTH legacy .env index login AND new DB-backed username/password login
router.post('/employee', async (req, res) => {
  const { employeeIndex, username, password, googleToken } = req.body;
  let tenantId = req.body.tenantId || 'default-tenant-uuid';

  if (googleToken) {
    try {
      if (!process.env.GOOGLE_CLIENT_ID) {
        return res.status(500).json({ success: false, error: 'Google client ID is not configured on the server' });
      }
      const ticket = await client.verifyIdToken({
        idToken: googleToken,
        audience: process.env.GOOGLE_CLIENT_ID,
      });
      const payload = ticket.getPayload();
      const tenant = await db.prisma.tenant.findFirst({
        where: {
          OR: [
            { googleId: payload.sub },
            { email: payload.email }
          ]
        }
      });
      if (tenant) {
        tenantId = tenant.id;
      }
    } catch (err) {
      console.warn('[Employee Login] Google verification failed:', err.message);
    }
  }

  if (tenantId !== 'default-tenant-uuid') {
    const tenant = await db.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (tenant && tenant.status === 'suspended') {
      return res.status(403).json({ success: false, error: 'Access Denied: This bakery account is suspended. Please contact platform support.' });
    }
  }

  if (!password) {
    return res.status(400).json({ success: false, error: 'Password is required' });
  }

  try {
    // --- Path A: New database-backed employee login (username + password) ---
    if (username) {
      const user = await db.prisma.user.findUnique({
        where: { username_tenantId: { username, tenantId } }
      });

      if (!user || !user.active || user.deleted) {
        return res.status(401).json({ success: false, error: 'Invalid credentials or account inactive' });
      }

      const isMatch = await bcrypt.compare(password, user.password || '');
      if (!isMatch) {
        return res.status(401).json({ success: false, error: 'Invalid credentials' });
      }

      const userPayload = {
        role: user.role,
        name: user.name,
        email: user.email || '',
        userId: user.id,
        tenantId: user.tenantId
      };

      const sessionId = await recordSession(user.id, user.tenantId, req);
      await db.addLogForTenant(user.tenantId, 'LOGIN', 'Employee signed in', `${user.name} (Employee)`, user.email || user.username || '', 'Session', sessionId || '');
      return res.json({
        success: true,
        token: generateToken(userPayload),
        user: userPayload,
        sessionId
      });
    }

    // --- Path B: Legacy .env index-based employee login (backward compatible) ---
    const idx = parseInt(employeeIndex);
    if (!idx || idx < 1 || idx > 5) {
      return res.status(400).json({ success: false, error: 'Employee username or index is required' });
    }

    // Check DB first for employees created via Team Management
    const dbEmployees = await db.prisma.user.findMany({
      where: { tenantId, role: 'employee', active: true, deleted: false },
      orderBy: { createdAt: 'asc' }
    });

    if (dbEmployees.length >= idx) {
      const user = dbEmployees[idx - 1];
      const isMatch = await bcrypt.compare(password, user.password || '');
      if (!isMatch) {
        return res.status(401).json({ success: false, error: 'Invalid employee password' });
      }
      const userPayload = {
        role: user.role,
        name: user.name,
        email: user.email || '',
        userId: user.id,
        tenantId: user.tenantId
      };
      const sessionId = await recordSession(user.id, user.tenantId, req);
      await db.addLogForTenant(user.tenantId, 'LOGIN', 'Employee signed in', `${user.name} (Employee)`, user.email || user.username || '', 'Session', sessionId || '');
      return res.json({
        success: true,
        token: generateToken(userPayload),
        user: userPayload,
        sessionId
      });
    }

    // Fallback: .env-based legacy credentials.
    // FAIL CLOSED: a legacy account exists only when the operator has
    // explicitly configured its password. There is deliberately NO default
    // password — a guessable fallback (e.g. "emp1pass") would be a backdoor
    // into any tenant with fewer DB employees than the requested index.
    const empPass = process.env[`EMPLOYEE_${idx}_PASSWORD`];
    if (!empPass) {
      return res.status(401).json({ success: false, error: 'Invalid employee password' });
    }
    const empName = process.env[`EMPLOYEE_${idx}_NAME`] || `Employee ${idx}`;
    let isMatch = empPass.startsWith('$2') ? await bcrypt.compare(password, empPass) : (password === empPass);
    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Invalid employee password' });
    }
    const userPayload = {
      role: 'employee',
      name: empName,
      email: '',
      employeeIndex: idx,
      tenantId
    };
    await db.addLogForTenant(tenantId, 'LOGIN', 'Employee signed in (legacy account)', `${empName} (Employee)`, '', 'Session', '');
    return res.json({
      success: true,
      token: generateToken(userPayload),
      user: userPayload
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Authentication error: ' + err.message });
  }
});

// GET /api/auth/employees
// Returns list of employee names (DB-first, .env fallback)
router.get('/employees', async (req, res) => {
  try {
    let tenantId = 'default-tenant-uuid'; // Fallback for pre-login page context
    const googleToken = req.headers['x-google-token'];

    if (googleToken) {
      try {
        if (!process.env.GOOGLE_CLIENT_ID) {
          return res.status(500).json({ success: false, error: 'Google client ID not configured' });
        }
        const ticket = await client.verifyIdToken({
          idToken: googleToken,
          audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        const tenant = await db.prisma.tenant.findFirst({
          where: {
            OR: [
              { googleId: payload.sub },
              { email: payload.email }
            ]
          }
        });
        if (tenant) {
          tenantId = tenant.id;
        }
      } catch (err) {
        console.warn('[Get Employees] Google verification failed:', err.message);
      }
    }

    const dbEmployees = await db.prisma.user.findMany({
      where: { tenantId, role: 'employee', active: true, deleted: false },
      select: { id: true, name: true, username: true },
      orderBy: { createdAt: 'asc' }
    });

    if (dbEmployees.length > 0) {
      return res.json(dbEmployees.map((e, i) => ({ index: i + 1, name: e.name, username: e.username })));
    }

    // .env fallback
    const employees = [];
    for (let i = 1; i <= 5; i++) {
      const name = process.env[`EMPLOYEE_${i}_NAME`] || `Employee ${i}`;
      employees.push({ index: i, name, username: `employee_${i}` });
    }
    res.json(employees);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/demo
// Issues a demo JWT — no Google sign-in and no password required.
// The demo tenant holds sample data only and is reset + re-seeded
// on every demo login, so the demo is safe to leave open.
router.post('/demo', async (req, res) => {
  try {
    // Two demo views behind one endpoint: 'core' (Tier 2 — the home
    // bakery, the original demo tenant) and 'live' (Tier 3 — a counter
    // bakery with Ready Stock). Each is its own tenant with its own
    // seed; both reset on every login.
    const isLive = (req.body && req.body.view) === 'live';
    const DEMO_TENANT_ID = isLive
      ? (process.env.DEMO_LIVE_TENANT_ID || 'd0000000-0000-0000-0000-000000000002')
      : (process.env.DEMO_TENANT_ID || 'd0000000-0000-0000-0000-000000000001');
    const demoIdentity = isLive
      ? { name: 'Demo Live Bakery', email: 'demo-live@bakeflow.app', googleId: 'demo-live-google-id-bakeflow' }
      : { name: 'Demo Bakery', email: 'demo@bakeflow.app', googleId: 'demo-google-id-bakeflow' };

    // Ensure demo tenant exists (idempotent upsert)
    try {
      await db.prisma.tenant.upsert({
        where: { id: DEMO_TENANT_ID },
        update: {},
        create: {
          id: DEMO_TENANT_ID,
          name: demoIdentity.name,
          email: demoIdentity.email,
          googleId: demoIdentity.googleId,
          status: 'active',
          plan: 'free'
        }
      });
    } catch (dbErr) {
      console.warn('[Demo Login] Could not ensure demo tenant:', dbErr.message);
    }

    // Reset + re-seed demo data on every login (awaited so data is ready when JWT is returned)
    if (isLive) await db._resetAndSeedDemoLiveTenant(DEMO_TENANT_ID);
    else await db._resetAndSeedDemoTenant(DEMO_TENANT_ID);

    const userPayload = {
      role: 'admin',
      name: 'Demo User',
      email: demoIdentity.email,
      picture: '',
      tenantId: DEMO_TENANT_ID,
      userId: null,
      isDemo: true
    };

    const jwtToken = generateToken(userPayload);

    return res.json({
      success: true,
      token: jwtToken,
      user: userPayload
    });
  } catch (err) {
    console.error('[Demo Login] Error:', err.message);
    return res.status(500).json({ success: false, error: 'Demo login failed: ' + err.message });
  }
});

// GET /api/auth/config
// Returns public config for frontend (GOOGLE_CLIENT_ID, BUSINESS_NAME)
router.get('/config', (req, res) => {
  res.json({
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    businessName: process.env.BUSINESS_NAME || 'BakeFlow',
    businessPhone: process.env.BUSINESS_PHONE || '',
  });
});

// POST /api/auth/request-access/otp
// Step 1 of onboarding: email the prospective bakery a 6-digit
// verification code. Only a verified email may submit a request, so the
// platform admin's approval queue holds real bakeries only.
router.post('/request-access/otp', async (req, res) => {
  const { email } = req.body;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) {
    return res.status(400).json({ success: false, error: 'A valid email address is required' });
  }
  const normalizedEmail = String(email).toLowerCase();

  try {
    const existing = await db.prisma.tenant.findFirst({
      where: { email: normalizedEmail }
    });
    if (existing) {
      return res.status(409).json({ success: false, error: 'A bakery with this email already exists or is pending approval.' });
    }

    // Resend cooldown: at most one live code per minute per email.
    const latest = await db.prisma.emailOtp.findFirst({
      where: { email: normalizedEmail, purpose: 'access' },
      orderBy: { createdAt: 'desc' }
    });
    if (latest && Date.now() - new Date(latest.createdAt).getTime() < EMAIL_OTP_RESEND_COOLDOWN_MS) {
      return res.status(429).json({ success: false, error: 'A code was just sent to this email. Please wait a minute before requesting another.' });
    }

    const code = Math.floor(100000 + Math.random() * 900000).toString();

    // A fresh code supersedes every earlier unconsumed code for this email.
    await db.prisma.emailOtp.updateMany({
      where: { email: normalizedEmail, purpose: 'access', consumed: false },
      data: { consumed: true }
    });
    await db.prisma.emailOtp.create({
      data: {
        email: normalizedEmail,
        codeHash: hashOtp(normalizedEmail, code),
        expiresAt: new Date(Date.now() + EMAIL_OTP_TTL_MS)
      }
    });

    const sent = await mailer.sendOtpEmail(normalizedEmail, code);
    if (!sent.ok) {
      // The code row stays usable if the send is retried after fixing the
      // mailer configuration; the response is honest about the failure.
      if (sent.error === 'not_configured') {
        return res.status(503).json({ success: false, error: 'Email verification is not configured on this server yet. Please try again later.' });
      }
      return res.status(502).json({ success: false, error: 'We could not send the verification email. Please try again.' });
    }

    res.json({ success: true, message: 'A 6-digit verification code has been sent to your email.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/auth/request-access/verify-otp
// Step 2 of onboarding: check the 6-digit code. On success the code is
// marked verified and the client receives a short-lived signed token
// binding the verification to the payment + submission steps. The code
// itself is consumed only when the request is actually created.
router.post('/request-access/verify-otp', async (req, res) => {
  const { email, otp } = req.body || {};
  if (!email || !otp) {
    return res.status(400).json({ success: false, error: 'Email and the 6-digit code are required.' });
  }
  try {
    const normalizedEmail = String(email).toLowerCase();
    const otpRow = await db.prisma.emailOtp.findFirst({
      where: { email: normalizedEmail, purpose: 'access', consumed: false },
      orderBy: { createdAt: 'desc' }
    });
    if (!otpRow || new Date(otpRow.expiresAt).getTime() < Date.now()) {
      return res.status(400).json({ success: false, error: 'Your verification code has expired. Please request a new one.' });
    }
    if (otpRow.attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
      return res.status(400).json({ success: false, error: 'Too many incorrect attempts for this code. Please request a new one.' });
    }
    if (hashOtp(normalizedEmail, String(otp)) !== otpRow.codeHash) {
      await db.prisma.emailOtp.update({
        where: { id: otpRow.id },
        data: { attempts: otpRow.attempts + 1 }
      });
      return res.status(400).json({ success: false, error: 'Incorrect verification code. Please check the code and try again.' });
    }
    if (!otpRow.verifiedAt) {
      await db.prisma.emailOtp.update({ where: { id: otpRow.id }, data: { verifiedAt: new Date() } });
    }
    res.json({ success: true, otpToken: issueOtpToken(normalizedEmail, otpRow.id), message: 'Email verified.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/auth/request-access/payment-order
// Step 3 of onboarding: create the ₹1 validation payment (amount from
// the plans config — never from the request). Requires the verified-
// email token from step 2. Paying is what earns a place in the admin
// approval queue: the request itself (step 4) refuses unpaid orders.
router.post('/request-access/payment-order', async (req, res) => {
  const { email, otpToken } = req.body || {};
  if (!email || !otpToken) {
    return res.status(400).json({ success: false, error: 'Please verify your email first.' });
  }
  try {
    if (billing.isMock() && !billing.mockAllowed()) {
      return res.status(503).json({ success: false, error: 'Payments are not configured on this server yet. Please try again later.' });
    }
    const normalizedEmail = String(email).toLowerCase();
    const decoded = readOtpToken(otpToken, normalizedEmail);
    if (!decoded) {
      return res.status(400).json({ success: false, error: 'Your email verification has expired. Please verify your email again.' });
    }
    const otpRow = await db.prisma.emailOtp.findUnique({ where: { id: decoded.otpRowId } });
    if (!otpRow || otpRow.consumed || !otpRow.verifiedAt) {
      return res.status(400).json({ success: false, error: 'Your email verification is no longer valid. Please verify your email again.' });
    }
    const existing = await db.prisma.tenant.findFirst({ where: { email: normalizedEmail } });
    if (existing) {
      return res.status(409).json({ success: false, error: 'A bakery with this email already exists or is pending approval.' });
    }
    const { order, keyId, mock } = await billing.createBillingOrder({
      email: normalizedEmail,
      purpose: 'pilot_validation',
      planId: 'pilot',
      amountRupees: PLANS.pilot.price,
    });
    res.json({
      success: true,
      orderId: order.id,
      razorpayOrderId: order.razorpayOrderId,
      amount: order.amount,
      currency: order.currency,
      keyId,
      mock,
    });
  } catch (err) {
    console.error('[request-access] payment-order:', err.message);
    res.status(500).json({ success: false, error: 'Could not start the validation payment. Please try again.' });
  }
});

// POST /api/auth/request-access/mock-pay
// Local/test-rig only: simulates the ₹1 payment completing. Hard-404
// unless billing is in mock mode AND the server is not production.
router.post('/request-access/mock-pay', async (req, res) => {
  if (!billing.mockAllowed()) return res.status(404).json({ success: false, error: 'Not found.' });
  try {
    const order = await db.prisma.billingOrder.findUnique({ where: { id: (req.body || {}).paymentOrderId || '' } });
    if (!order || order.purpose !== 'pilot_validation') {
      return res.status(404).json({ success: false, error: 'Payment order not found.' });
    }
    const result = await billing.applyPaidOrder(order, 'pay_mock_' + order.id.slice(0, 8));
    res.json({ success: true, applied: result.applied });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/auth/request-access
// Step 4 of onboarding — the ONLY step that creates a request in the
// admin approval queue, and it is gated on BOTH a verified email
// (signed token, step 2) AND a completed ₹1 validation payment
// (step 3). No payment, no queue entry — no exceptions.
router.post('/request-access', async (req, res) => {
  const { name, email, googleId, phone, password, otpToken, paymentOrderId } = req.body;
  if (!name || !email || !googleId) {
    return res.status(400).json({ success: false, error: 'Bakery name, owner email, and Google ID are required' });
  }
  if (!otpToken) {
    return res.status(400).json({ success: false, error: 'Please verify your email first — enter the 6-digit code we sent you.' });
  }
  if (!paymentOrderId) {
    return res.status(402).json({ success: false, code: 'PAYMENT_REQUIRED', error: 'Please complete the ₹1 validation payment before submitting your request.' });
  }

  try {
    // Check if tenant already exists
    const existing = await db.prisma.tenant.findFirst({
      where: {
        OR: [
          { googleId },
          { email }
        ]
      }
    });

    if (existing) {
      return res.status(409).json({ success: false, error: 'A bakery with this email or Google ID already exists or is pending approval.' });
    }

    const normalizedEmail = String(email).toLowerCase();

    // Gate 1 — verified email: the signed token must be live and the
    // code row behind it verified and unconsumed.
    const decoded = readOtpToken(otpToken, normalizedEmail);
    if (!decoded) {
      return res.status(400).json({ success: false, error: 'Your email verification has expired. Please verify your email again.' });
    }
    const otpRow = await db.prisma.emailOtp.findUnique({ where: { id: decoded.otpRowId } });
    if (!otpRow || otpRow.consumed || !otpRow.verifiedAt) {
      return res.status(400).json({ success: false, error: 'Your email verification is no longer valid. Please verify your email again.' });
    }

    // Gate 2 — paid ₹1 validation: the order must exist for this
    // email, be unused, and be PAID. Anything else never reaches the
    // admin approval queue.
    const payOrder = await db.prisma.billingOrder.findUnique({ where: { id: paymentOrderId } });
    if (!payOrder || payOrder.purpose !== 'pilot_validation' || payOrder.email !== normalizedEmail) {
      return res.status(400).json({ success: false, error: 'Validation payment not found for this email. Please complete the ₹1 payment first.' });
    }
    if (payOrder.tenantId) {
      return res.status(409).json({ success: false, error: 'This validation payment has already been used for an onboarding request.' });
    }
    if (payOrder.status !== 'paid') {
      return res.status(402).json({ success: false, code: 'PAYMENT_REQUIRED', error: 'Your ₹1 validation payment has not completed yet. Please finish the payment, then submit.' });
    }

    let hashedPassword = null;
    if (password) {
      hashedPassword = await bcrypt.hash(password, 12);
    }

    // Auto-activation (owner decision, 3 Dec 2026): the ₹1 payment IS
    // the gate — the bakery starts its 30-day all-features Free Trial
    // the moment it pays. No admin approval step; the trial clock
    // starts at payment.
    const planExpiresAt = new Date(Date.now() + PILOT_DAYS * 24 * 60 * 60 * 1000);
    const request = await db.prisma.tenant.create({
      data: {
        name,
        email,
        googleId,
        phone: phone || null,
        password: hashedPassword,
        status: 'active',
        plan: 'pilot',
        planExpiresAt
      }
    });

    // Create the owner account NOW (approval used to do this; with
    // auto-activation the bakery must be able to sign in the moment it
    // pays). The password is the one the owner set on the signup form,
    // already bcrypt-hashed above; the tenant record's temporary copy is
    // cleared below, exactly as the approve path did.
    await db.prisma.user.create({
      data: {
        tenantId: request.id,
        name: (req.body.ownerName || '').trim() || (name + ' Owner'),
        email,
        phone: phone || null,
        googleId,
        role: 'owner',
        authMethod: 'google',
        password: hashedPassword,
        active: true
      }
    });
    await db.prisma.tenant.update({
      where: { id: request.id },
      data: { password: null }
    });

    // Seed the default settings every new bakery starts with.
    await db.seedTenantDefaults(request.id);

    // The verification code has done its job — consume it.
    await db.prisma.emailOtp.update({
      where: { id: otpRow.id },
      data: { consumed: true }
    });

    // Link the validation payment to the request it paid for, so the
    // order can never be replayed for a second queue entry.
    await db.prisma.billingOrder.update({
      where: { id: payOrder.id },
      data: { tenantId: request.id }
    });

    // Activation email — best-effort; a mail failure never undoes an
    // activation the bakery has paid for.
    try {
      await mailer.sendActivationEmail(email, { bakeryName: name, expiresAt: planExpiresAt });
    } catch (mailErr) {
      console.error('Activation email failed:', mailErr.message);
    }

    res.json({ success: true, activated: true, planExpiresAt, message: 'Your bakery is active. Your 30-day Free Trial has started.' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/auth/password-reset/request
// Emails a 6-digit reset code (hashed at rest, 10-minute expiry, attempt
// capped — the same EmailOtp discipline as signup verification, scoped
// by purpose). The response is deliberately identical whether or not the
// email belongs to an account, so it cannot be used to enumerate users.
// This replaces the old WhatsApp OTP reset: Twilio codes rotated too
// often to rely on, and email is BakeFlow's primary channel.
router.post('/password-reset/request', async (req, res) => {
  const { email } = req.body || {};
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email))) {
    return res.status(400).json({ success: false, error: 'A valid email is required.' });
  }
  const normalizedEmail = String(email).toLowerCase();
  try {
    const user = await db.prisma.user.findFirst({
      where: { email: normalizedEmail, deleted: false, password: { not: null } }
    });
    if (user) {
      const latest = await db.prisma.emailOtp.findFirst({
        where: { email: normalizedEmail, purpose: 'password_reset' },
        orderBy: { createdAt: 'desc' }
      });
      const coolingDown = latest && Date.now() - new Date(latest.createdAt).getTime() < EMAIL_OTP_RESEND_COOLDOWN_MS;
      if (!coolingDown) {
        const code = Math.floor(100000 + Math.random() * 900000).toString();
        await db.prisma.emailOtp.updateMany({
          where: { email: normalizedEmail, purpose: 'password_reset', consumed: false },
          data: { consumed: true }
        });
        await db.prisma.emailOtp.create({
          data: {
            email: normalizedEmail,
            purpose: 'password_reset',
            codeHash: hashOtp(normalizedEmail, code),
            expiresAt: new Date(Date.now() + EMAIL_OTP_TTL_MS)
          }
        });
        const sent = await mailer.sendPasswordResetEmail(normalizedEmail, { code, name: user.name });
        if (!sent.ok) console.error('Password reset email failed:', sent.error);
      }
    }
    return res.json({ success: true, message: 'If an account exists for this email, a reset code has been sent.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Could not process the request. Please try again.' });
  }
});

// POST /api/auth/password-reset/confirm
// Verifies the emailed code and sets the new password (bcrypt cost 12).
router.post('/password-reset/confirm', async (req, res) => {
  const { email, code, newPassword } = req.body || {};
  if (!email || !code || !newPassword) {
    return res.status(400).json({ success: false, error: 'Email, code and a new password are required.' });
  }
  if (String(newPassword).length < 8) {
    return res.status(400).json({ success: false, error: 'Your new password must be at least 8 characters.' });
  }
  const normalizedEmail = String(email).toLowerCase();
  try {
    const row = await db.prisma.emailOtp.findFirst({
      where: { email: normalizedEmail, purpose: 'password_reset', consumed: false },
      orderBy: { createdAt: 'desc' }
    });
    if (!row || new Date(row.expiresAt).getTime() < Date.now()) {
      return res.status(400).json({ success: false, error: 'Your reset code has expired. Please request a new one.' });
    }
    if (row.attempts >= EMAIL_OTP_MAX_ATTEMPTS) {
      return res.status(400).json({ success: false, error: 'Too many incorrect attempts. Please request a new code.' });
    }
    if (hashOtp(normalizedEmail, String(code)) !== row.codeHash) {
      await db.prisma.emailOtp.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      return res.status(400).json({ success: false, error: 'That code does not match. Please check and try again.' });
    }
    const user = await db.prisma.user.findFirst({
      where: { email: normalizedEmail, deleted: false, password: { not: null } }
    });
    if (!user) {
      return res.status(400).json({ success: false, error: 'No account found for this email.' });
    }
    const hashed = await bcrypt.hash(String(newPassword), 12);
    await db.prisma.user.update({ where: { id: user.id }, data: { password: hashed } });
    await db.prisma.emailOtp.update({ where: { id: row.id }, data: { consumed: true } });
    try {
      await db.addLogForTenant(user.tenantId, 'PASSWORD_RESET', 'Password reset via email code', user.name, user.email, 'User', user.id);
    } catch (e) { /* audit is best-effort */ }
    return res.json({ success: true, message: 'Your password has been reset. Please sign in with your new password.' });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Could not reset the password. Please try again.' });
  }
});

module.exports = router;
