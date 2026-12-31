/**
 * Email the owner about a lead or a booking that failed.
 *
 * Uses the same Formspree form as the public contact page, so it arrives where
 * contact messages already arrive and needs no new key. It deliberately does not
 * depend on Google Calendar: a calendar outage is when this matters most.
 */

const { allow } = require("./booking-limits");

const FORM_URL = "https://formspree.io/f/mlgwnqky";
const MAX_PER_DAY = 20; // a public demo must not be able to flood the inbox

/** @returns {Promise<boolean>} true only if the message was accepted for delivery. */
async function notifyOwner(subject, fields) {
  if (!(await allow("notify", MAX_PER_DAY))) {
    console.warn(`[Notify] Daily limit reached, not sent: ${subject}`);
    return false;
  }
  try {
    const res = await fetch(FORM_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "https://voice.cushlabs.ai",
        Referer: "https://voice.cushlabs.ai/contact",
      },
      body: JSON.stringify({ _subject: `[Voice demo] ${subject}`, ...fields }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`Formspree ${res.status}`);
    return true;
  } catch (err) {
    console.error(`[Notify] Could not send "${subject}": ${err.message}`);
    return false;
  }
}

module.exports = { notifyOwner };
