/**
 * The booking flow on /consultation: pick a day and time, leave details, confirm.
 * The booking service (a Cloudflare Worker) owns the calendar. It refuses any
 * request that didn't pass the Turnstile human check, so the page runs one.
 */
import {
  dayKey,
  localeOf,
  slotLabel,
  slotSentence,
  visitorZone,
  zoneName,
} from "/js/booking-time.js";

const API = "https://cushlabs-booking.rcushmaniii.workers.dev";
const TURNSTILE_SITE_KEY = "0x4AAAAAAEd5s8vq_9kAXJdO"; // public, same widget as cushlabs.ai
const WHATSAPP = "https://wa.me/523315590572";

const $ = (id) => document.getElementById(id);
const lang = () => (document.documentElement.lang === "es" ? "es" : "en");
const zone = visitorZone() || "America/Mexico_City";

const TEXT = {
  en: {
    loading: "Loading times...",
    none: "No open times this day. Try another one.",
    unavailable: "The open times didn't load.",
    retry: "Try again",
    zone: (name) => `Times are in your time zone: ${name}`,
    name: "Add your name.",
    email: "Check your email address. The invitation goes there.",
    time: "Pick a day and a time first.",
    human:
      "We're still checking that you're human. Wait a moment, then try again.",
    tick: "Check the box above to show you're human, then try again.",
    blocked:
      "The security check didn't load, so this page can't book the call.",
    taken: "Someone just booked that time. Pick another one.",
    busy: "Too many tries from your connection. Try again in an hour.",
    failed: "The call wasn't booked.",
    unknown:
      "We can't tell if the call was booked. Check your email for an invitation before you try again.",
    whatsapp: "Message Robert on WhatsApp",
    sending: "Booking...",
    confirm: "Book the call",
  },
  es: {
    loading: "Cargando horarios...",
    none: "No hay horarios libres ese día. Prueba con otro.",
    unavailable: "No se cargaron los horarios.",
    retry: "Intentar de nuevo",
    zone: (name) => `Horarios en tu zona horaria: ${name}`,
    name: "Escribe tu nombre.",
    email: "Revisa tu correo. Ahí te llega la invitación.",
    time: "Primero elige un día y una hora.",
    human:
      "Seguimos verificando que eres una persona. Espera un momento e intenta otra vez.",
    tick: "Marca la casilla de arriba para confirmar que eres una persona e intenta otra vez.",
    blocked:
      "No se cargó la verificación de seguridad y esta página no puede agendar la llamada.",
    taken: "Alguien acaba de reservar ese horario. Elige otro.",
    busy: "Demasiados intentos desde tu conexión. Intenta de nuevo en una hora.",
    failed: "No se agendó la llamada.",
    unknown:
      "No sabemos si la llamada quedó agendada. Revisa si te llegó una invitación por correo antes de intentar de nuevo.",
    whatsapp: "Escríbele a Robert por WhatsApp",
    sending: "Agendando...",
    confirm: "Agendar la llamada",
  },
};
const say = (key) => TEXT[lang()][key];

// Ad blockers can refuse this file, and booking has to work without it.
let track = () => {};
import("/js/steps.js")
  .then((steps) => {
    track = steps.track;
    const from = new URLSearchParams(location.search).get("from");
    track("consultation_opened", from === "roofing" ? "roofing" : "other");
  })
  .catch(() => {});

const today = new Date();
let day = dayKey(today);
let time = null;
let slots = [];
let shown = new Date(today.getFullYear(), today.getMonth(), 1);
let sending = false;
const openDays = new Map(); // "2027-01" -> Set of open days

/* ---------- Steps and messages ---------- */

function showStep(step) {
  document.querySelectorAll(".step-indicator").forEach((mark, i) => {
    mark.classList.toggle("active", i < step);
    if (i + 1 === step) mark.setAttribute("aria-current", "step");
    else mark.removeAttribute("aria-current");
  });
  document.querySelectorAll(".step-content").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.step === String(step));
  });
  // Turnstile cannot measure a hidden box, so it starts once step 2 is visible.
  if (step === 2) startHumanCheck();
  const heading = document.querySelector(
    `.step-content[data-step="${step}"] h2`,
  );
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  $("schedule").scrollIntoView({ block: "start" });
}

function whatsappLink() {
  const link = document.createElement("a");
  link.href = WHATSAPP;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = say("whatsapp");
  return link;
}

/** An error stays until the next try; `contact` adds another way to reach Robert. */
let error = null; // what the form is saying now, as [key, options]

function showError(key, { contact = false } = {}) {
  error = key && [key, { contact }];
  const box = $("formError");
  box.textContent = key ? say(key) : "";
  if (contact) box.append(" ", whatsappLink());
  box.classList.toggle("visible", Boolean(key));
}

/* ---------- Calendar ---------- */

async function loadMonth(month) {
  if (openDays.has(month)) return openDays.get(month);
  try {
    const response = await fetch(`${API}/availability/${month}`);
    const answer = await response.json();
    if (answer.ok) openDays.set(month, new Set(answer.days));
  } catch {
    // Unknown is not "full": the days stay clickable.
  }
  return openDays.get(month);
}

function drawCalendar() {
  const locale = localeOf(lang());
  const [year, month] = [shown.getFullYear(), shown.getMonth()];
  $("currentMonth").textContent = shown.toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
  });
  $("prevMonth").disabled =
    shown <= new Date(today.getFullYear(), today.getMonth(), 1);

  $("dayHeaders").replaceChildren(
    ...Array.from({ length: 7 }, (_, i) => {
      const head = document.createElement("div");
      head.className = "day-header";
      // August 1, 2027 is a Sunday.
      head.textContent = new Date(2027, 7, 1 + i).toLocaleDateString(locale, {
        weekday: "short",
      });
      return head;
    }),
  );

  const known = openDays.get(dayKey(shown).slice(0, 7));
  const count = new Date(year, month + 1, 0).getDate();
  $("calendarDays").replaceChildren(
    ...Array.from({ length: count }, (_, i) => {
      const date = new Date(year, month, i + 1);
      const key = dayKey(date);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-day";
      button.textContent = i + 1;
      button.setAttribute(
        "aria-label",
        date.toLocaleDateString(locale, { dateStyle: "full" }),
      );
      button.setAttribute("aria-pressed", String(key === day));
      button.classList.toggle("selected", key === day);
      button.classList.toggle("today", key === dayKey(today));
      button.disabled =
        key < dayKey(today) || Boolean(known && !known.has(key));
      button.classList.toggle("disabled", button.disabled);
      if (i === 0) button.style.gridColumnStart = date.getDay() + 1;
      button.addEventListener("click", () => {
        pickDay(key);
        // Redrawing replaced the button that had the focus.
        $("calendarDays").querySelector(".selected").focus();
      });
      return button;
    }),
  );
}

async function showMonth(date) {
  shown = date;
  drawCalendar();
  await loadMonth(dayKey(date).slice(0, 7));
  if (shown === date) drawCalendar();
}

function drawDay() {
  const [y, m, d] = day.split("-").map(Number);
  $("selectedDateDisplay").textContent = new Date(
    y,
    m - 1,
    d,
  ).toLocaleDateString(localeOf(lang()), { dateStyle: "full" });
  $("timeZoneNote").textContent = say("zone")(zoneName(day, zone, lang()));
}

function pickDay(key) {
  day = key;
  time = null;
  drawCalendar();
  drawDay();
  return loadSlots();
}

/* ---------- Times ---------- */

let message = null; // what stands where the times would be: loading, none, unavailable

function slotMessage(key) {
  message = key;
  const note = document.createElement("p");
  note.className = "slots-note";
  note.textContent = say(key);
  if (key === "unavailable") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = say("retry");
    button.addEventListener("click", async () => {
      await loadSlots();
      // The button that had the focus is gone.
      $("timeSlots").querySelector("button")?.focus();
    });
    note.append(" ", button, " ", whatsappLink());
  }
  $("timeSlots").replaceChildren(note);
}

async function loadSlots() {
  const asked = day;
  slots = [];
  slotMessage("loading");
  try {
    const response = await fetch(`${API}/slots/${asked}`);
    const answer = await response.json();
    if (asked !== day) return; // another day was picked meanwhile
    if (!answer.ok) throw new Error(answer.error);
    slots = answer.slots;
    drawSlots();
  } catch (error) {
    if (asked !== day) return;
    console.error("[Booking] Could not load times:", error);
    slotMessage("unavailable");
  }
}

function drawSlots() {
  if (!slots.length) return slotMessage("none");
  message = null;
  $("timeSlots").replaceChildren(
    ...slots.map((slot) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "time-slot";
      button.textContent = slotLabel(day, slot, zone, lang());
      button.classList.toggle("selected", slot === time);
      button.addEventListener("click", () => {
        time = slot;
        drawSlots();
        drawChosen();
        $("slotError").textContent = "";
        showError(null);
        track("time_chosen");
        showStep(2);
      });
      return button;
    }),
  );
}

function drawChosen() {
  if (time) $("chosenTime").textContent = slotSentence(day, time, zone, lang());
}

function drawSummary() {
  if (!time) return;
  $("summaryDatetime").textContent = slotSentence(day, time, zone, lang());
  $("summaryTimezone").textContent = zoneName(day, zone, lang());
}

/* ---------- Human check ---------- */

let widget = null;
let humanProof = "";
let checkFailed = false;
let mustTick = false; // the visitor has a box to tick before we can go on

function startHumanCheck(tries = 0) {
  if (widget !== null) return;
  if (!window.turnstile) {
    // The script loads on its own time. Ten seconds is long enough to wait.
    if (tries < 40) setTimeout(() => startHumanCheck(tries + 1), 250);
    else checkFailed = true;
    return;
  }
  checkFailed = false;
  widget = window.turnstile.render($("humanCheck"), {
    sitekey: TURNSTILE_SITE_KEY,
    action: "booking",
    appearance: "interaction-only", // invisible unless the visitor must act
    language: lang(),
    callback: (proof) => {
      humanProof = proof;
      checkFailed = false;
      mustTick = false;
      // Only a message about the check itself is out of date now.
      if (["human", "tick"].includes(error?.[0])) showError(null);
    },
    "before-interactive-callback": () => {
      mustTick = true;
    },
    "expired-callback": () => {
      humanProof = "";
    },
    "error-callback": () => {
      checkFailed = true;
    },
  });
}

/** Each proof works once, so every try needs a new one. */
function renewHumanCheck() {
  humanProof = "";
  if (widget !== null) window.turnstile.reset(widget);
}

/* ---------- Booking ---------- */

async function book() {
  if (sending) return;
  const name = $("bookingName");
  const email = $("bookingEmail");
  for (const field of [name, email]) field.removeAttribute("aria-invalid");

  if (!time) {
    $("slotError").textContent = say("time");
    return showStep(1);
  }
  let wrong = null;
  if (!name.value.trim()) wrong = [name, "name"];
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.value.trim()))
    wrong = [email, "email"];
  if (wrong) {
    wrong[0].setAttribute("aria-invalid", "true");
    showError(wrong[1]);
    return wrong[0].focus();
  }
  if (!humanProof) {
    if (mustTick && !checkFailed) return showError("tick");
    return showError(checkFailed ? "blocked" : "human", { contact: true });
  }

  sending = true;
  showError(null);
  const button = $("confirmBooking");
  button.disabled = true;
  button.textContent = say("sending");
  try {
    await send({
      name: name.value.trim(),
      email: email.value.trim(),
      phone: $("bookingPhone").value.trim(),
    });
  } finally {
    sending = false;
    button.disabled = false;
    button.textContent = say("confirm");
    // Disabling it took the focus away.
    if ($("formError").textContent) button.focus();
  }
}

async function send({ name, email, phone }) {
  let response;
  let answer;
  try {
    response = await fetch(`${API}/book?lang=${lang()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        phone,
        date: day,
        time,
        lang: lang(),
        notes: $("bookingNotes").value.trim(),
        timeZone: zone,
        source: "voice.cushlabs.ai",
        company: $("bookingCompany").value, // empty unless a bot filled it
        turnstileToken: humanProof,
      }),
    });
    answer = await response.json();
  } catch (error) {
    console.error("[Booking] No answer:", error);
    renewHumanCheck();
    return showError("unknown", { contact: true });
  }

  // A real booking has an event behind it.
  if (answer.ok && answer.eventId) {
    drawSummary();
    $("summaryName").textContent = name;
    $("summaryEmail").textContent = email;
    $("summaryPhone").textContent = phone;
    const link = $("summaryMeet");
    link.hidden = !answer.meetLink;
    if (answer.meetLink) link.href = answer.meetLink;
    track("consultation_booked");
    return showStep(3);
  }

  renewHumanCheck();
  if (answer.code === "slot_taken") {
    time = null;
    openDays.delete(day.slice(0, 7));
    $("slotError").textContent = say("taken");
    showStep(1);
    return loadSlots();
  }
  console.error("[Booking] Refused:", response.status, answer.error);
  // A 500 can come after the calendar event was made, so it proves nothing.
  let reason = "failed";
  if (response.status === 429) reason = "busy";
  else if (response.status >= 500 || answer.ok) reason = "unknown";
  showError(reason, { contact: true });
}

/* ---------- Start ---------- */

// Everything this script wrote has to be written again in the other language.
document.addEventListener("cushlabs:language", () => {
  drawCalendar();
  drawDay();
  if (message) slotMessage(message);
  else drawSlots();
  drawChosen();
  drawSummary();
  if (error) showError(...error);
  $("slotError").textContent = "";
  $("confirmBooking").textContent = say(sending ? "sending" : "confirm");
});

$("prevMonth").addEventListener("click", () =>
  showMonth(new Date(shown.getFullYear(), shown.getMonth() - 1, 1)),
);
$("nextMonth").addEventListener("click", () =>
  showMonth(new Date(shown.getFullYear(), shown.getMonth() + 1, 1)),
);
$("backToStep1").addEventListener("click", () => showStep(1));
$("detailsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  book();
});

/** Open on the first day with a free time, this month or next. */
async function start() {
  $("confirmBooking").textContent = say("confirm");
  for (const field of [$("bookingName"), $("bookingEmail")])
    field.addEventListener("input", () =>
      field.removeAttribute("aria-invalid"),
    );
  drawCalendar();
  drawDay();
  slotMessage("loading");
  for (const ahead of [0, 1]) {
    const month = new Date(today.getFullYear(), today.getMonth() + ahead, 1);
    const days = await loadMonth(dayKey(month).slice(0, 7));
    if (!days) break;
    const first = [...days].sort().find((key) => key >= day);
    if (first) {
      shown = month;
      return pickDay(first);
    }
  }
  return pickDay(day);
}
start();
