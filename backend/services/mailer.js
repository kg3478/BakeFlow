// ── BakeFlow mailer — the ONE place email is sent from ──────────────────
// Onboarding OTPs and invoice emails both go through here (Resend API).
// No other file may send email: one module, one configuration, one
// failure behaviour.
//
// Configuration (env, set by the platform owner — never in code):
//   RESEND_API_KEY  — when unset, sends fail soft with 'not_configured'
//                     and the routes answer a friendly 503.
//   MAIL_FROM       — sender address on the verified domain
//                     (default verify@bakeflow.in).
//
// Local development / tests: with MAIL_DRY_RUN=1 (and NODE_ENV not
// 'production') no email leaves the machine — messages are appended as
// JSON lines to MAIL_OUTBOX (default /tmp/mail_outbox.jsonl) and the
// send reports success. Production can never dry-run.

const fs = require('fs');

function isConfigured() {
  return !!process.env.RESEND_API_KEY;
}

function isDryRun() {
  return process.env.MAIL_DRY_RUN === '1' && process.env.NODE_ENV !== 'production';
}

function fromAddress() {
  return process.env.MAIL_FROM || 'verify@bakeflow.in';
}

async function sendEmail({ to, subject, html, text }) {
  if (!to || !subject || (!html && !text)) {
    return { ok: false, error: 'invalid_message' };
  }

  if (isDryRun()) {
    const outbox = process.env.MAIL_OUTBOX || '/tmp/mail_outbox.jsonl';
    const line = JSON.stringify({ to, subject, html: html || '', text: text || '', at: new Date().toISOString() });
    try { fs.appendFileSync(outbox, line + '\n'); } catch (e) { /* outbox is best-effort in dev */ }
    return { ok: true, dryRun: true };
  }

  if (!isConfigured()) {
    return { ok: false, error: 'not_configured' };
  }

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `BakeFlow <${fromAddress()}>`,
        to,
        subject,
        html: html || undefined,
        text: text || undefined,
      }),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      console.error('[mailer] Resend send failed:', resp.status, detail.slice(0, 200));
      return { ok: false, error: 'send_failed', status: resp.status };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, id: data.id || null };
  } catch (err) {
    console.error('[mailer] Resend request error:', err.message);
    return { ok: false, error: 'send_failed' };
  }
}

function sendOtpEmail(to, code) {
  const subject = 'Your BakeFlow verification code';
  const text = `Your BakeFlow verification code is ${code}.\n\nIt expires in 10 minutes. If you did not request this code, you can ignore this email.\n\n— BakeFlow`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#2b2118">
    <h2 style="margin:0 0 12px">Verify your email</h2>
    <p style="margin:0 0 16px">Use this code to verify your email and finish your BakeFlow onboarding request:</p>
    <div style="font-size:32px;font-weight:bold;letter-spacing:6px;background:#faf3ea;border:1px solid #e5d5bd;border-radius:8px;padding:16px;text-align:center">${code}</div>
    <p style="margin:16px 0 0;color:#6b5d4f">It expires in 10 minutes. If you did not request this code, you can ignore this email.</p>
    <p style="margin:16px 0 0;color:#6b5d4f">— BakeFlow</p>
  </div>`;
  return sendEmail({ to, subject, html, text });
}

// Prepaid-recharge reminder (sent by services/reminders.js at the
// 3-day and 1-day marks before a plan period ends). Pilot copy invites
// the bakery to pick a plan; paid copy invites a recharge/switch. Both
// promise the truth of the model: access pauses at expiry, data is
// never deleted, and recharging resumes exactly where they left off.
function sendPlanReminderEmail(to, { bakeryName, planName, isPilot, stage }) {
  const when = stage === '1d' ? 'tomorrow' : 'in 3 days';
  const subject = isPilot
    ? `Your free BakeFlow pilot ends ${when} — pick a plan to continue`
    : `Your BakeFlow ${planName} plan expires ${when} — recharge to keep going`;
  const action = isPilot ? 'pick a plan' : 'recharge';
  const text = `Hi ${bakeryName},\n\nYour ${isPilot ? 'free BakeFlow pilot' : `BakeFlow ${planName} plan`} ends ${when}.\n\nWhen it ends, access pauses — nothing is deleted, and the moment you ${action} you pick up exactly where you left off. Recharging adds 30 days to your current validity, and you can switch plans at the same time.\n\nSign in and ${action} here: https://bakeflow.in\n\n— BakeFlow`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#2b2118">
    <h2 style="margin:0 0 12px">${isPilot ? 'Your free pilot is ending' : 'Your plan is expiring'}</h2>
    <p style="margin:0 0 12px">Hi ${bakeryName}, your ${isPilot ? 'free BakeFlow pilot' : `BakeFlow ${planName} plan`} ends <b>${when}</b>.</p>
    <p style="margin:0 0 12px">When it ends, access pauses — <b>nothing is deleted</b>, and the moment you ${action} you pick up exactly where you left off. Recharging adds 30 days to your current validity, and you can switch plans at the same time.</p>
    <p style="margin:0 0 16px"><a href="https://bakeflow.in" style="background:#3a2317;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${isPilot ? 'Pick a plan' : 'Recharge now'}</a></p>
    <p style="margin:16px 0 0;color:#6b5d4f">— BakeFlow</p>
  </div>`;
  return sendEmail({ to, subject, html, text });
}


// Activation email — sent the moment a self-serve bakery's ₹1 payment
// lands and its Free Trial starts (auto-activation, no approval wait).
function sendActivationEmail(to, { bakeryName, expiresAt }) {
  const until = new Date(expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const subject = 'Welcome aboard — your BakeFlow Free Trial is active';
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#2b1a10">
    <h2 style="color:#3a2317">Welcome aboard, ${bakeryName}! 🎉</h2>
    <p>Your BakeFlow account is <strong>active right now</strong> — no waiting. Your <strong>Free Trial</strong> unlocks <strong>every feature</strong> (Base + Advanced) until <strong>${until}</strong>.</p>
    <p style="text-align:center;margin:24px 0"><a href="https://bakeflow.in" style="background:#3a2317;color:#f5c86b;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold">Open BakeFlow →</a></p>
    <p>Sign in with the same Google account you used to register. A good first run: add your ingredients, create a product to see its true cost and margin, and send your first invoice by email.</p>
    <p style="color:#8a7364;font-size:13px">When your trial nears its end we'll remind you — recharging takes a minute, and your data is always kept safe, never deleted.</p>
    <p style="color:#8a7364;font-size:13px">— Team BakeFlow</p></div>`;
  const text = `Welcome aboard, ${bakeryName}! Your BakeFlow Free Trial is active now — every feature (Base + Advanced) unlocked until ${until}. Sign in with this Google account at https://bakeflow.in to open your bakery. — Team BakeFlow`;
  return sendEmail({ to, subject, html, text });
}

// Password-reset code — the email replacement for the old WhatsApp OTP
// reset (Twilio codes rotated too often to rely on; email is primary).
function sendPasswordResetEmail(to, { code, name }) {
  const subject = 'Reset your BakeFlow password';
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#2b1a10">
    <h2 style="color:#3a2317">Password reset</h2>
    <p>${name ? `Hi ${name}, w` : 'W'}e received a request to reset your BakeFlow password. Your reset code is:</p>
    <p style="font-size:30px;font-weight:bold;letter-spacing:6px;text-align:center;color:#3a2317">${code}</p>
    <p>The code expires in 10 minutes. If you did not request this, you can ignore this email — your password stays unchanged.</p>
    <p style="color:#8a7364;font-size:13px">— Team BakeFlow</p></div>`;
  const text = `Your BakeFlow password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`;
  return sendEmail({ to, subject, html, text });
}

module.exports = { sendEmail, sendOtpEmail, sendPlanReminderEmail, sendActivationEmail, sendPasswordResetEmail, isConfigured, isDryRun };
