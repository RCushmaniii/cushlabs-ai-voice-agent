/**
 * The contact form. The message is saved first and emailed second. The visitor
 * is told it failed only when both did, because only then is it lost.
 */

const express = require("express");
const { saveContactMessage } = require("../services/db");
const { sendEmail, isEmail } = require("../services/email");
const { allow } = require("../services/booking-limits");
const { ALERT_EMAIL } = require("../services/businesses");

const MAX_EMAILS_PER_DAY = 40; // a spam run must not use up the account's allowance

const text = (value, max) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const router = express.Router();

router.post("/", async (req, res) => {
  const body = req.body || {};
  // People never see this field, so only a bot fills it in.
  if (body._gotcha) return res.json({ ok: true });

  const name = text(body.name, 200);
  const email = text(body.email, 254);
  const phone = text(body.phone, 30);
  const message = text(body.message, 5000);
  if (!name || !email || !message) {
    return res
      .status(400)
      .json({ error: "Name, email, and message are required." });
  }
  if (!isEmail(email)) {
    return res.status(400).json({ error: "Invalid email address." });
  }

  let saved = false;
  try {
    await saveContactMessage({ name, email, phone, message });
    saved = true;
  } catch (err) {
    console.error("[Contact] Not saved:", err.message);
  }

  let sent = false;
  if (await allow("contact-email", MAX_EMAILS_PER_DAY)) {
    sent = await sendEmail({
      kind: "contact message",
      to: ALERT_EMAIL,
      replyTo: email,
      subject: `New website message from ${name}`,
      heading: "New message from the website",
      rows: [
        ["Name", name],
        ["Email", email],
        ...(phone ? [["Phone", phone]] : []),
        ["Page", body.language === "es" ? "Spanish" : "English"],
        ["Message", message],
      ],
    });
  } else {
    console.warn("[Contact] Daily email limit reached. Message not emailed.");
  }

  if (saved || sent) return res.json({ ok: true });
  return res.status(502).json({ error: "The message could not be sent." });
});

module.exports = router;
