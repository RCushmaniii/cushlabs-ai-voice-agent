/**
 * Mexican phone number normalisation for outbound dialing.
 *
 * Vapi rejects the pre-2019 mobile form "+52 1 …" before it ever dials
 * (endedReason call.start.error-get-transport, verified 2026-12-06), so every
 * number is reduced to +52 followed by exactly ten digits or refused.
 */

const TEN_DIGITS = /^\d{10}$/;

/**
 * @param {string} raw  A number as published by the business, in any format.
 * @returns {{ok: true, e164: string} | {ok: false, reason: string}}
 */
function normalizeMxNumber(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, reason: "empty" };
  }
  if (/ext\.?|extensi[oó]n|x\s*\d+$/i.test(raw)) {
    // An extension cannot be dialed by the carrier and the agent would land on
    // a switchboard it was not written for.
    return { ok: false, reason: "has-extension" };
  }

  let digits = raw.replace(/\D/g, "");

  if (digits.startsWith("00")) digits = digits.slice(2); // international prefix
  if (digits.length === 13 && digits.startsWith("521")) {
    digits = digits.slice(3); // legacy mobile "+52 1"
  } else if (digits.length === 12 && digits.startsWith("52")) {
    digits = digits.slice(2);
  } else if (digits.length === 13 && /^04[45]/.test(digits)) {
    digits = digits.slice(3); // legacy 044 / 045 mobile prefixes
  } else if (digits.length === 12 && digits.startsWith("01")) {
    digits = digits.slice(2); // legacy 01 long-distance prefix
  }

  if (!TEN_DIGITS.test(digits)) {
    return { ok: false, reason: "not-a-10-digit-mexican-number" };
  }
  if (/^(800|900)/.test(digits)) {
    // Toll-free and premium lines are not reliably reachable from an
    // international carrier and are never a clinic's front desk.
    return { ok: false, reason: "toll-free-or-premium" };
  }
  if (/^[01]/.test(digits)) {
    return { ok: false, reason: "invalid-area-code" };
  }

  return { ok: true, e164: `+52${digits}` };
}

module.exports = { normalizeMxNumber };
