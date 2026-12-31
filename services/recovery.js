/**
 * Finishes what a call could not: bookings Google never confirmed, old events
 * that would not delete, and alerts that were not delivered.
 *
 * It runs a couple of minutes after a request, and again whenever the ledger says
 * something open is due. With nothing open it stops. It does not poll, because that would keep the database awake all day.
 * `node scripts/recover.js` lists what is open and runs it by hand.
 */

const ledger = require("./ledger");
const calendar = require("./calendar");
const { notifyOwner } = require("./notify");
const { DEMO, DEMO_ID } = require("./businesses");

const FIRST_LOOK_MS = 130000; // after ledger.openRequests starts showing a request
const NEXT_LOOK_MS = 600000; // when the database could not be read

const MARGIN_MS = 5000; // so a request is surely due, and batches are spaced out

let timer = null;
let timerAt = 0;
let running = null;

/** Look again after a delay. If a look is already due, the earlier one is kept. */
function schedule(delay = FIRST_LOOK_MS) {
  const at = Date.now() + delay;
  if (timer) {
    if (timerAt <= at) return;
    clearTimeout(timer);
  }
  timerAt = at;
  timer = setTimeout(look, delay);
  timer.unref();
}

async function look() {
  timer = null;
  try {
    await recover();
    // Asked of the database rather than of this run, which skips requests that
    // are too recent and stops at one batch.
    const seconds = await ledger.nextDue();
    if (seconds !== null) schedule(seconds * 1000 + MARGIN_MS);
  } catch (err) {
    console.error("[Recovery] Could not run:", err.message);
    schedule(NEXT_LOOK_MS);
  }
}

/** @returns {Promise<{done: number, left: number}>} */
function recover(options) {
  running ??= work(options).finally(() => (running = null));
  return running;
}

async function work(options) {
  const rows = await ledger.openRequests(options);
  if (!rows.length) return { done: 0, left: 0 };
  const clients = await ledger.activeProfiles();
  let left = 0;
  for (const row of rows) {
    try {
      const business =
        row.business_id === DEMO_ID
          ? DEMO
          : clients.find((p) => p.id === row.business_id);
      if (!business) throw new Error("the business is no longer active");
      if (!(await finish(row, business)))
        throw new Error("alert not delivered");
    } catch (err) {
      left++;
      console.error(`[Recovery] Request ${row.id} still open: ${err.message}`);
      if (await ledger.countAttempt(row.id)) {
        // To Robert, whoever the client is, and without the caller's details.
        await notifyOwner("A request needs a person", {
          notes: `Request ${row.id} (${row.kind}) for ${row.business_id}, assigned to ${row.assigned_to}, could not be finished automatically: ${err.message}`,
        });
      }
    }
  }
  return { done: rows.length - left, left };
}

/** Settle one request. Returns false if only the alert is still owed. */
async function finish(row, business) {
  let { status, notified, cleanup_event_id: leftOver } = row;

  if (status === "pending" || status === "unconfirmed") {
    if (row.kind === "booking") {
      const event = await calendar.findEvent(business, row.event_id);
      status = event ? "confirmed" : "failed";
      // The new event never existed, so the earlier one is still the booking.
      if (!event) leftOver = null;
    } else if (row.kind === "lead") {
      status = "confirmed"; // stored; the alert is what may be missing
    } else if (row.kind === "cancel" && !leftOver) {
      status = "failed"; // stopped before it knew what to cancel
    }
    notified = false; // the outcome is news to the business either way
    await ledger.update(row.id, { status, notified, cleanupEventId: leftOver });
  }

  if (leftOver) {
    const event = await calendar.findEvent(business, leftOver);
    // The caller may have decided to keep it while this was running.
    if (!(await ledger.stillToRemove(row.id, leftOver))) return true;
    if (event) await calendar.cancelEvent(business, leftOver);
    await ledger.setEventStatus(
      row.business_id,
      leftOver,
      row.kind === "cancel" ? "cancelled" : "replaced",
    );
    leftOver = null;
    if (row.kind === "cancel") status = "confirmed";
    await ledger.update(row.id, { status, cleanupEventId: null });
  }

  if (notified === false) {
    const { subject, fields } = noticeFor(row, status);
    if (!(await notifyOwner(subject, fields, business))) return false;
    await ledger.update(row.id, { notified: true });
  }
  return true;
}

/** The email for a request, saying what turned out to be true. */
function noticeFor(row, status) {
  const { notice } = row.details;
  if (row.kind === "booking" && status === "confirmed") {
    return {
      subject: `Booking IS on the calendar: ${row.details.caller_name}`,
      fields: { ...notice.fields, event_id: row.event_id },
    };
  }
  if (row.kind === "cancel" && status === "confirmed") {
    return { subject: "A booking was cancelled", fields: notice.fields };
  }
  return notice;
}

module.exports = { schedule, recover };
