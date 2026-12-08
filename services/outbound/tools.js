/**
 * The four tools the outbound setter can call during a conversation, served by
 * the Vapi webhook.
 *
 * Every result string is an instruction to the model, never text for the
 * callee. Each one says only what actually happened: if the calendar could not
 * be reached the agent is told so and told what it may honestly say instead.
 *
 * Dependencies are injected so the decisions can be tested without Neon,
 * Google or a clock.
 */

const { buildOwnerCallSlots, validateSlot } = require("./slots");
const { normalizeMxNumber } = require("./phone");

const TOOL_NAMES = [
  "check_owner_call_slots",
  "book_owner_call",
  "save_owner_contact",
  "mark_do_not_call",
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LOOKAHEAD_DAYS = 14;

/** Speech-to-text hands back "maria arroba clinica punto com". */
function cleanEmail(raw) {
  if (!raw) return null;
  const email = String(raw)
    .trim()
    .toLowerCase()
    .replace(/\s+(arroba|at)\s+/g, "@")
    .replace(/\s+(punto|dot)\s+/g, ".")
    .replace(/\s+(guion bajo|underscore)\s+/g, "_")
    .replace(/\s+(guion|dash|hyphen)\s+/g, "-")
    .replace(/\s+/g, "");
  return EMAIL.test(email) ? email : null;
}

function cleanWhatsapp(raw) {
  if (!raw) return null;
  const text = String(raw);
  const n = normalizeMxNumber(text);
  if (n.ok) return n.e164;
  // Owners in Ajijic and on the coast often keep a US or Canadian number.
  const digits = text.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (
    text.trim().startsWith("+") &&
    digits.length >= 8 &&
    digits.length <= 15
  ) {
    return `+${digits}`;
  }
  return null;
}

function createOutboundTools({ store, calendar, now = () => new Date() }) {
  async function busyWindow() {
    const from = now();
    const to = new Date(from.getTime() + LOOKAHEAD_DAYS * 86400000);
    return calendar.getBusyPeriods(from, to);
  }

  async function checkOwnerCallSlots(_args, call) {
    let busy;
    try {
      busy = await busyWindow();
    } catch (err) {
      console.error("[Outbound] Calendar unavailable for slots:", err.message);
      return (
        "The calendar cannot be read right now. Do NOT offer or invent a time. " +
        "Say Robert will confirm the time himself, ask for the owner's WhatsApp number or email, " +
        "and call save_owner_contact."
      );
    }
    const slots = buildOwnerCallSlots({
      now: now(),
      busy,
      prospectTimezone: call?.timezone,
    });
    if (slots.length === 0) {
      return (
        "Robert has no open time in the next days. Do NOT invent one. Ask for the owner's WhatsApp " +
        "number or email so Robert can propose a time, and call save_owner_contact."
      );
    }
    const lines = slots.map(
      (s) => `- ${s.labelEs} | ${s.labelEn} | slot_iso=${s.iso}`,
    );
    return (
      "Open times for the 15-minute call, already in the business's local time. Offer TWO of them, " +
      "in the language of the conversation, and offer others only if neither works. When one is chosen, " +
      "pass its slot_iso to book_owner_call exactly as written.\n" +
      lines.join("\n")
    );
  }

  async function bookOwnerCall(args, call) {
    const ownerName = String(args.owner_name || "").trim();
    const email = cleanEmail(args.owner_email);
    const whatsapp = cleanWhatsapp(args.owner_whatsapp);

    if (!ownerName)
      return "Not booked: the owner's name is missing. Ask for it, then call book_owner_call again.";
    if (args.owner_email && !email) {
      return "Not booked: that email address is not valid. Ask the owner to spell it again, read it back, then call book_owner_call again.";
    }
    if (!email && !whatsapp) {
      return "Not booked: an email address or a WhatsApp number is required so the owner gets a confirmation. Ask for one, then call book_owner_call again.";
    }
    if (!call) {
      return "Not booked: this call is not on record. Do not confirm a time. Take the owner's contact details and call save_owner_contact.";
    }

    let busy;
    try {
      busy = await busyWindow();
    } catch (err) {
      console.error(
        "[Outbound] Calendar unavailable for booking:",
        err.message,
      );
      await store.saveContact(call.vapi_call_id, {
        ownerName,
        ownerEmail: email,
        ownerWhatsapp: whatsapp,
        notes: `Wanted ${args.slot_iso}; calendar unreachable.`,
      });
      return "Not booked: the calendar is unreachable. Do NOT say the meeting is confirmed. Say Robert will confirm the time himself. The owner's details are saved.";
    }

    const valid = validateSlot(args.slot_iso, { now: now(), busy });
    if (!valid.ok) {
      return `Not booked: that time is not available (${valid.reason}). Call check_owner_call_slots and offer a time from its list.`;
    }

    let event;
    try {
      event = await calendar.createOwnerCallEvent({
        slotIso: args.slot_iso,
        ownerName,
        ownerEmail: email,
        ownerWhatsapp: whatsapp,
        businessName: call.business_name,
        city: call.city,
        phone: call.phone_e164,
        callId: call.vapi_call_id,
      });
    } catch (err) {
      console.error("[Outbound] Booking failed:", err.message);
      await store.saveContact(call.vapi_call_id, {
        ownerName,
        ownerEmail: email,
        ownerWhatsapp: whatsapp,
        notes: `Wanted ${args.slot_iso}; booking failed.`,
      });
      return "Not booked: the calendar refused the booking. Do NOT say the meeting is confirmed. Say Robert will confirm the time himself. The owner's details are saved.";
    }

    await store.saveContact(call.vapi_call_id, {
      ownerName,
      ownerEmail: email,
      ownerWhatsapp: whatsapp,
    });
    await store.saveBooking(call.vapi_call_id, {
      slotIso: args.slot_iso,
      eventId: event.eventId,
    });
    await store.setProspectStatus(call.prospect_id, "booked");

    return event.inviteSent
      ? `Booked. A calendar invitation with the video link was sent to ${email}. Tell the owner the invitation is in their email, repeat the day and time once, thank them and end the call.`
      : "Booked on Robert's calendar. No invitation was sent because there is no email address. Tell the owner Robert will send the video link by WhatsApp, repeat the day and time once, thank them and end the call.";
  }

  async function saveOwnerContact(args, call) {
    const email = cleanEmail(args.owner_email);
    const whatsapp = cleanWhatsapp(args.owner_whatsapp);
    if (!call) return "Noted. Thank the person and end the call politely.";

    await store.saveContact(call.vapi_call_id, {
      ownerName: String(args.owner_name || "").trim() || null,
      ownerEmail: email,
      ownerWhatsapp: whatsapp,
      bestTime: String(args.best_time || "").trim() || null,
      notes: String(args.notes || "").trim() || null,
    });
    if (email || whatsapp)
      await store.setProspectStatus(call.prospect_id, "contact_captured");

    if (args.owner_email && !email) {
      return "Saved, but the email address was not valid. Ask them to spell it once more and call save_owner_contact again.";
    }
    return "Saved. Do not promise a time for the follow-up. Thank the person and end the call politely.";
  }

  async function markDoNotCall(args, call, raw) {
    const phone =
      call?.phone_e164 ||
      normalizeMxNumber(String(raw?.customerNumber || "")).e164;
    if (!phone) {
      console.error(
        "[Outbound] mark_do_not_call with no resolvable number",
        raw?.callId,
      );
      return "Tell the person they will not be called again, apologise once and end the call.";
    }
    await store.addDoNotCall({
      phone,
      reason: String(args.reason || "asked not to be called").slice(0, 300),
      source: "agent-tool",
      callId: call?.vapi_call_id || raw?.callId || null,
    });
    return "Done: this number is on the do-not-call list and will not be called again. Say so in one sentence, apologise once and end the call.";
  }

  const handlers = {
    check_owner_call_slots: checkOwnerCallSlots,
    book_owner_call: bookOwnerCall,
    save_owner_contact: saveOwnerContact,
    mark_do_not_call: markDoNotCall,
  };

  /**
   * Run one tool call.
   * @param {string} name
   * @param {object} args
   * @param {{callId: string|null, customerNumber: string|null}} raw
   * @returns {Promise<string>} the result text for the model
   */
  async function run(name, args, raw) {
    const handler = handlers[name];
    if (!handler) throw new Error(`Not an outbound tool: ${name}`);
    try {
      const call = raw?.callId
        ? await store.findCallByVapiId(raw.callId)
        : null;
      return await handler(args || {}, call, raw);
    } catch (err) {
      console.error(`[Outbound] Tool ${name} failed:`, err.message);
      return "That could not be completed because of a system error. Do not claim it was done. Say Robert will follow up personally, and end the call politely.";
    }
  }

  return { run, isOutboundTool: (name) => TOOL_NAMES.includes(name) };
}

module.exports = { createOutboundTools, TOOL_NAMES, cleanEmail, cleanWhatsapp };
