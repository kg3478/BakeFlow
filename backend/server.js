// ============================================================
// BakeFlow ERP — Express Server Entry Point
// ============================================================
require('dotenv').config();

// ── Startup Environment Validation ───────────────────────────
const REQUIRED_VARS = ['DATABASE_URL', 'JWT_SECRET', 'GOOGLE_CLIENT_ID', 'ADMIN_PASSWORD', 'PLATFORM_ADMIN_EMAIL'];
const missing = REQUIRED_VARS.filter(v => !process.env[v]);
if (missing.length > 0) {
  console.warn('\n⚠️  WARNING: Missing environment variables:', missing.join(', '));
  console.warn('   Copy backend/.env.example to backend/.env and fill in all values.\n');
}

// Warn if default insecure values are used in production
if (process.env.NODE_ENV === 'production') {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    console.error('❌  FATAL: JWT_SECRET must be at least 32 characters in production.');
    process.exit(1);
  }
  if (process.env.ADMIN_PASSWORD === 'admin123' || process.env.ADMIN_PASSWORD === 'change-me-in-production') {
    console.error('❌  FATAL: ADMIN_PASSWORD is set to a default/insecure value. Change it before deploying.');
    process.exit(1);
  }
}

const express = require('express');
const cors    = require('cors');
const path    = require('path');
const db      = require('./sheets/sheetsClient');

const app  = express();
// Render (and most PaaS hosts) front the service with a proxy, so the socket
// peer is the proxy — not the visitor. Trusting the first proxy hop makes
// req.ip the real client IP from X-Forwarded-For. Without this, the auth
// rate limiter below keys every visitor into ONE shared bucket (the proxy's
// address), so 20 sign-in attempts from anywhere lock out everyone.
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// ── Security: CORS ────────────────────────────────────────────
// In production, restrict origins. In development, allow all.
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(o => o.trim())
  : [
      // Safe defaults when CORS_ORIGIN is not configured: the production
      // origins only (plus localhost outside production for development).
      // Never reflect arbitrary origins on a credentialed API.
      'https://bakeflow.in',
      'https://www.bakeflow.in',
      'https://bakeflow-6dpf.onrender.com',
      ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3999', 'http://localhost:3000', 'http://127.0.0.1:3999']),
    ];

app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Employee-Name', 'X-Employee-Email', 'X-Google-Token'],
  credentials: true
}));

// ── Security: HTTP Headers ────────────────────────────────────
// Set basic security headers without requiring helmet package
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(self), microphone=()');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

// ── Security: Rate Limiting (in-memory, no external package needed) ────────
// Simple sliding window rate limiter for auth endpoints
const rateLimitStore = new Map();
function rateLimit(maxRequests, windowMs) {
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const windowStart = now - windowMs;

    if (!rateLimitStore.has(key)) rateLimitStore.set(key, []);
    const requests = rateLimitStore.get(key).filter(t => t > windowStart);
    requests.push(now);
    rateLimitStore.set(key, requests);

    if (requests.length > maxRequests) {
      return res.status(429).json({
        success: false,
        error: `Too many requests. Please wait before trying again.`
      });
    }
    next();
  };
}

// Cleanup rate limit store every 5 minutes to avoid memory leak
setInterval(() => {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [key, times] of rateLimitStore.entries()) {
    const fresh = times.filter(t => t > cutoff);
    if (fresh.length === 0) rateLimitStore.delete(key);
    else rateLimitStore.set(key, fresh);
  }
}, 5 * 60 * 1000);

// ── Middleware ────────────────────────────────────────────────
// The Razorpay webhook is mounted BEFORE the JSON parser: its HMAC
// signature covers the exact raw bytes of the request body.
app.post('/api/billing/webhook', express.raw({ type: '*/*', limit: '1mb' }), require('./routes/billing').webhookHandler);
app.use(express.json({ limit: '20mb' })); // 20mb for base64 image uploads
// The site root is the public landing page; the app itself lives at
// /index.html (login + app shell). Explicit routes below (/admin,
// /signup, /team) are unaffected — static falls through to them.
app.use(express.static(path.join(__dirname, '../frontend'), { index: 'landing.html' }));

// ── Public / Auth Routes (rate-limited) ──────────────────────
// 20 login attempts per 15 minutes per IP — prevents brute force
// The strict auth limiter guards the credential endpoints. The public
// config read is exempt: it returns only the Google client ID (not a
// secret — it ships in every page), and if it were limited, a tripped
// limiter would silently remove the Google sign-in button itself.
const authRateLimit = rateLimit(20, 15 * 60 * 1000);
app.use('/api/auth', (req, res, next) => {
  if (req.method === 'GET' && req.path === '/config') return next();
  return authRateLimit(req, res, next);
}, require('./routes/auth'));

// ── Health Check ─────────────────────────────────────────────
app.get('/api/health', async (req, res) => {
  const status = { status: 'ok', time: new Date().toISOString(), db: 'unknown' };
  try {
    await db.prisma.$queryRaw`SELECT 1`;
    status.db = 'connected';
    res.json(status);
  } catch (err) {
    status.status = 'degraded';
    status.db = 'disconnected';
    res.status(503).json(status);
  }
});

// ── Public plan catalogue ────────────────────────────────────
// Prices and quotas come from the single plans config. Public on
// purpose: the signup page and the plan-choice wall (shown to a tenant
// whose plan period has ended, whose API access is gated) both read it.
app.get('/api/plans', (req, res) => {
  const { publicPlans } = require('./config/plans');
  res.json({ success: true, plans: publicPlans() });
});

// ── Gemini AI Status / Diagnostic Endpoint ───────────────────
// Platform-admin only: this endpoint reports on the server's Gemini key
// configuration and must never be reachable anonymously.
app.get('/api/gemini-status', require('./middleware/auth'), async (req, res) => {
  if (req.user?.role !== 'platform_admin') {
    return res.status(403).json({ error: 'Platform admin access required' });
  }
  const rawKey = process.env.GEMINI_API_KEY;
  if (!rawKey) {
    return res.status(400).json({
      configured: false,
      error: 'GEMINI_API_KEY environment variable is not set on the server.'
    });
  }

  const apiKey = rawKey.trim().replace(/^["']|["']$/g, '');

  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
      headers: { 'x-goog-api-key': apiKey }
    });
    const data = await r.json();

    if (!r.ok) {
      return res.status(r.status).json({
        configured: true,
        error: data.error?.message || `Google API error [${r.status}]`,
        details: data
      });
    }

    const testResults = {};
    const candidatesToTest = [
      'gemini-2.5-flash',
      'gemini-flash-latest',
      'gemini-2.5-flash-image',
      'gemini-3.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash'
    ];

    // Test each candidate model with a 1x1 GIF to see if image modality is supported
    const tiny1x1Image = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    for (const m of candidatesToTest) {
      try {
        const testRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inlineData: { mimeType: 'image/gif', data: tiny1x1Image } },
                { text: 'Describe this image in one word.' }
              ]
            }]
          })
        });
        const testBody = await testRes.text();
        let parsed = null;
        try { parsed = JSON.parse(testBody); } catch (_) {}

        testResults[m] = {
          status: testRes.status,
          success: testRes.ok,
          text: parsed?.candidates?.[0]?.content?.parts?.[0]?.text || undefined,
          error: parsed?.error?.message || (!testRes.ok ? testBody.slice(0, 150) : undefined)
        };
      } catch (e) {
        testResults[m] = { error: e.message };
      }
    }

    res.json({
      configured: true,
      testResults
    });
  } catch (err) {
    res.status(500).json({ configured: true, error: err.message });
  }
});

// ── Apply JWT auth globally to all secure /api endpoints ─────
const requireAuth      = require('./middleware/auth');
const { tenantMiddleware } = require('./middleware/tenantContext');
app.use('/api', requireAuth, tenantMiddleware);

// ── Secure API Routes ─────────────────────────────────────────
app.use('/api/ingredients', require('./routes/ingredients'));
app.use('/api/packaging',   require('./routes/packaging'));
app.use('/api/products',    require('./routes/products'));
app.use('/api/orders',      require('./routes/orders'));
app.use('/api/settings',    require('./routes/settings'));
app.use('/api/audit',       require('./routes/audit'));
app.use('/api/customers',   require('./routes/customers'));
app.use('/api/sales',       require('./routes/sales'));
app.use('/api/stock',       require('./routes/stock'));
app.use('/api/billing',     require('./routes/billing').router);
app.use('/api/invoice',     require('./routes/invoice'));
app.use('/api/admin',       require('./routes/admin'));
app.use('/api/team',        require('./routes/team'));
app.use('/api/api-keys',    require('./routes/apiKeys'));
app.use('/api/export',      require('./routes/export'));

// ── Public REST API (API-key authenticated, no JWT required) ──
app.use('/v1', require('./routes/publicApi'));

// ── Admin SPA ─────────────────────────────────────────────────
app.get('/admin',   (req, res) => res.sendFile(path.join(__dirname, '../frontend/admin/index.html')));
app.get('/admin/*', (req, res) => res.sendFile(path.join(__dirname, '../frontend/admin/index.html')));

// ── Team Access page ──────────────────────────────────────────
app.get('/team', (req, res) => res.sendFile(path.join(__dirname, '../frontend/team.html')));

// ── Self-serve signup ─────────────────────────────────────────
app.get('/signup', (req, res) => res.sendFile(path.join(__dirname, '../frontend/signup.html')));

// ── 404 handler for unknown /api routes ──────────────────────
app.use('/api/*', (req, res) => {
  res.status(404).json({ success: false, error: `API route not found: ${req.method} ${req.path}` });
});

// ── SPA fallback — serve index.html for all frontend routes ──
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend', 'index.html'));
});

// ── Global Error Handler ──────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Unhandled Error]', err.stack);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

// ── Bootstrap ─────────────────────────────────────────────────
async function start() {
  console.log('\n🎂  BakeFlow ERP — Starting...');
  console.log(`🌍  Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log('🔌  Connecting to PostgreSQL (Neon)...');

  try {
    await db.init();
    console.log('✅  PostgreSQL connected & schema ready!\n');
    app.listen(PORT, () => {
      console.log(`🚀  Server running → http://localhost:${PORT}`);
      console.log(`🏥  Health check  → http://localhost:${PORT}/api/health`);
      console.log(`📊  BakeFlow ERP is ready!\n`);
    });

    // Prepaid recharge reminders: sweep every 6 hours (first run 5
    // minutes after boot) for plans ending within 3 days / 1 day.
    // Stamps on each tenant make repeat sweeps send nothing twice.
    const { sweepPlanReminders } = require('./services/reminders');
    const runReminderSweep = () => {
      sweepPlanReminders()
        .then((r) => { if (r.sent3 || r.sent1) console.log(`[reminders] sweep: ${r.sent3} x 3-day, ${r.sent1} x 1-day sent`); })
        .catch((e) => console.warn('[reminders] sweep failed:', e.message));
    };
    setTimeout(runReminderSweep, 5 * 60 * 1000).unref();
    setInterval(runReminderSweep, 6 * 60 * 60 * 1000).unref();
  } catch (err) {
    console.error('\n❌  Failed to start server:');
    console.error('   ', err.message);
    if (err.message.includes('DATABASE_URL')) {
      console.error('\n💡  Fix: Set DATABASE_URL in backend/.env — get your connection string from https://console.neon.tech\n');
    } else {
      console.error('\n💡  Check your backend/.env file — make sure DATABASE_URL and all required vars are set correctly.\n');
    }
    process.exit(1);
  }
}

start();
