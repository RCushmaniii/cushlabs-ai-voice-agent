/**
 * The one way this service sends email: Resend, from info@cushlabs.ai.
 *
 * It returns true only when Resend accepted the message, and never throws. A
 * refusal (bad key, over the daily limit) goes to Sentry, because the email
 * service is what failed. Callers keep their own record first, so a message that
 * could not be sent is never the only copy.
 *
 * The free plan allows 100 emails a day for the whole Resend account, which other
 * CushLabs sites may share.
 */

const Sentry = require("@sentry/node");

const FROM = "CushLabs Voice <info@cushlabs.ai>";
const TIMEOUT_MS = 4000; // a caller may be waiting on the line
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const isEmail = (text) => typeof text === "string" && EMAIL_RE.test(text);

const ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ESCAPES[c]);

/** Error text can quote an address, which does not belong in logs or Sentry. */
const withoutAddresses = (text) =>
  String(text)
    .replace(/[^\s@<>"'`]+@[^\s@<>"'`]+/g, "[address]")
    .slice(0, 300);

function toHtml(heading, rows, footer) {
  const line = "padding:10px 0;border-top:1px solid #e4e4df;vertical-align:top";
  const cells = rows
    .map(
      ([label, value]) =>
        `<tr><td style="${line};padding-right:16px;color:#5b625e;white-space:nowrap">${escapeHtml(label)}</td><td style="${line};white-space:pre-wrap">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html lang="en"><body style="margin:0;padding:24px;background:#ffffff;color:#191d1a;font-family:Inter,-apple-system,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:560px">
<p style="margin:0 0 20px;padding-bottom:12px;border-bottom:3px solid #ff6a3d;font-weight:700">CushLabs Voice</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(heading)}</h1>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">${cells}</table>
${footer ? `<p style="margin:20px 0 0;color:#5b625e;font-size:14px">${escapeHtml(footer)}</p>` : ""}
</div></body></html>`;
}

/**
 * @param {object} message
 * @param {string} message.kind  which email this is, for error reports. No caller details.
 * @param {string|string[]} message.to
 * @param {string} [message.replyTo]
 * @param {string} message.subject
 * @param {string} message.heading
 * @param {Array<[string, string]>} message.rows  label and value, in order
 * @returns {Promise<boolean>}
 */
async function sendEmail({ kind, to, replyTo, subject, heading, rows }) {
  const footer = isEmail(replyTo) ? "Reply to this email to answer them." : "";
  try {
    if (!process.env.RESEND_API_KEY)
      throw new Error("RESEND_API_KEY is not set");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: [].concat(to),
        ...(isEmail(replyTo) && { reply_to: replyTo }),
        subject: subject.replace(/\s+/g, " ").trim().slice(0, 200),
        html: toHtml(heading, rows, footer),
        text: [heading, "", ...rows.map(([l, v]) => `${l}: ${v}`), "", footer]
          .join("\n")
          .trim(),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.id)
      throw new Error(
        `Resend ${res.status} ${body.name || ""} ${body.message || ""}`,
      );
    return true;
  } catch (err) {
    const reason = withoutAddresses(err.message);
    console.error(`[Email] Not sent (${kind}): ${reason}`);
    Sentry.captureMessage(`Email not sent: ${kind}`, {
      level: "error",
      // Sentry emails about new issues only, so each day gets its own.
      fingerprint: [
        "email-not-sent",
        kind,
        new Date().toISOString().slice(0, 10),
      ],
      extra: { reason },
    });
    return false;
  }
}

module.exports = { sendEmail, isEmail };
