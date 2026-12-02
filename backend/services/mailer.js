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

module.exports = { sendEmail, sendOtpEmail, isConfigured, isDryRun };
