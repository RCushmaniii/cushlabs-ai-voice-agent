/**
 * The roofing page. Two parts share it:
 *  - the sample call, where the office's note fills in as the homeowner speaks
 *  - the live demo with Mike: pick a request, talk, then see what he wrote down
 */

const $ = (id) => document.getElementById(id);
const clock = (s) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/* ---------- Sample call ---------- */

const LENGTH = 90.6;
// Loudness of the recording itself, so the picture matches the sound.
const PEAKS = [
  94, 89, 58, 52, 86, 70, 64, 57, 73, 79, 70, 64, 84, 49, 67, 39, 58, 68, 42,
  81, 70, 67, 33, 51, 82, 89, 47, 65, 38, 65, 81, 100, 88, 67, 46, 54, 51, 71,
  68, 42, 55, 79, 85, 49, 37, 67, 71, 59, 82, 47, 44, 76, 54, 42, 88, 81, 68,
  63, 61, 40, 30, 43, 70, 80,
];

const audio = $("audio");
const seek = $("seek");
seek.max = Math.floor(LENGTH);
const bars = PEAKS.map((height) => {
  const bar = document.createElement("i");
  bar.style.height = `${height}%`;
  $("bars").append(bar);
  return bar;
});
const lines = [...document.querySelectorAll("#lines li")];
const facts = [...document.querySelectorAll("#sampleNote [data-at]")];

function draw() {
  const at = audio.currentTime;
  const started = at > 0;
  bars.forEach((bar, i) =>
    bar.classList.toggle("on", (i + 0.5) / bars.length < at / LENGTH),
  );
  seek.value = at;
  seek.setAttribute("aria-valuetext", `${clock(at)} of ${clock(LENGTH)}`);
  $("time").textContent = clock(started ? at : LENGTH);

  const now = started
    ? lines.filter((line) => Number(line.dataset.t) <= at).pop()
    : null;
  for (const line of lines) line.classList.toggle("now", line === now);
  $("caption").textContent = (now || lines[1]).textContent
    .replace(/\s+/g, " ")
    .trim();

  // At rest the note is complete. While the call plays, each fact waits its turn.
  for (const fact of facts) {
    fact.classList.toggle("waiting", started && at < Number(fact.dataset.at));
  }
  const saved = !started || at >= Number($("sampleNote").dataset.saved);
  $("sampleStatus").textContent = saved ? "Callback needed" : "On the call";
  $("sampleStatus").classList.toggle("busy", !saved);
}

function showPlaying() {
  const playing = !audio.paused;
  $("play").setAttribute(
    "aria-label",
    playing ? "Pause the sample call" : "Play the sample call",
  );
  $("playIcon").setAttribute(
    "d",
    playing ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M8 5v14l11-7z",
  );
}

const playSample = () =>
  audio.play().catch(() => {
    $("caption").textContent =
      "The recording didn't play. You can read the transcript below.";
  });

$("play").addEventListener("click", () =>
  audio.paused ? playSample() : audio.pause(),
);
for (const link of document.querySelectorAll("[data-play]")) {
  link.addEventListener("click", playSample); // the link also scrolls there
}
seek.addEventListener("input", () => {
  audio.currentTime = Number(seek.value);
  draw();
});
audio.addEventListener("timeupdate", draw);
audio.addEventListener("play", showPlaying);
audio.addEventListener("pause", showPlaying);
audio.addEventListener("ended", () => {
  audio.currentTime = 0;
  draw();
});
draw();

/* ---------- Live demo ---------- */

const demo = $("demo");
const startButton = $("voiceBtn");
const startNote = $("startNote");
const status = $("statusText");
const muteButton = $("mute");
const NOT_CONNECTED =
  "The call didn't connect. Check your microphone and try again.";

/** Show one step of the demo: "choose", "talk" or "result". */
function show(step) {
  for (const panel of demo.querySelectorAll("[data-step]")) {
    panel.hidden = panel.dataset.step !== step;
  }
}

for (const option of document.querySelectorAll('input[name="need"]')) {
  option.addEventListener("change", () => {
    $("opener").textContent = `“${option.value}”`;
  });
}

let turns = []; // [{ role, text }], finished sentences only
let partial = null; // the sentence being spoken now
let notes = {}; // what Mike filed: { save_lead, book_appointment, ... }
let answers = {}; // what our server said about each, by tool call id
let timer = null;

function drawTurns(box, list) {
  box.replaceChildren(
    ...list.map(({ role, text }) => {
      const item = document.createElement("li");
      const who = document.createElement("b");
      who.textContent = role === "assistant" ? "Mike" : "You";
      item.className = role === "assistant" ? "mike" : "you";
      item.append(who, ` ${text}`);
      return item;
    }),
  );
}

function hear(message) {
  if (!message.transcript) return;
  const { role, transcript: text } = message;
  if (message.transcriptType === "final") {
    const last = turns.at(-1);
    if (last?.role === role) last.text += ` ${text}`;
    else turns.push({ role, text });
    partial = null;
  } else {
    partial = { role, text };
  }
  const box = $("liveLines");
  drawTurns(box, partial ? [...turns, partial] : turns);
  box.scrollTop = box.scrollHeight;
}

function fileNotes(message) {
  for (const call of message.toolCallList || message.toolCalls || []) {
    const { name, arguments: given } = call.function || call;
    try {
      const details = typeof given === "string" ? JSON.parse(given) : given;
      notes[name] = { id: call.id, ...details };
    } catch {
      // Unreadable details are left out of the note.
    }
  }
}

/** Our server's answers arrive inside the running conversation. */
function readAnswers(message) {
  for (const m of [
    ...(message.messages || []),
    ...(message.conversation || []),
    ...(message.messagesOpenAIFormatted || []),
  ]) {
    const id = m.toolCallId || m.tool_call_id;
    const answer = m.result || m.content;
    if (id && typeof answer === "string") answers[id] = answer;
  }
}

function spokenTime(iso, timeZone) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const options = {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  try {
    return at.toLocaleString("en-US", { ...options, timeZone });
  } catch {
    return at.toLocaleString("en-US", options);
  }
}

/**
 * The note for the finished call, built from what Mike filed.
 * It says "booked" only when our server confirmed the booking.
 */
function buildNote() {
  const { save_lead: lead, book_appointment: booking } = notes;
  const cancelled = /^The booking is cancelled/.test(
    answers[notes.cancel_booking?.id] || "",
  );
  const booked = /^The appointment is booked for/.test(
    answers[booking?.id] || "",
  );
  // A message filed after a booking failed is the better record.
  if (booking && !cancelled && (booked || !lead)) {
    return {
      status: booked ? "Booked" : "Time requested",
      rows: [
        ["Caller", booking.caller_name],
        ["Contact", booking.caller_email],
        [
          booked ? "Booked for" : "Asked for",
          spokenTime(booking.date_time, booking.timezone),
        ],
        ["Request", booking.notes],
      ],
      next: booked
        ? "Nothing. It's on the calendar."
        : "Call back to confirm the time",
      small: booked
        ? "Mike's demo uses Robert's real calendar, so this is a real call with Robert. Cancel it from the invitation if you were only testing."
        : "The page didn't get a confirmation, so the note doesn't claim one.",
    };
  }
  if (lead) {
    return {
      status: "Callback needed",
      rows: [
        ["Caller", lead.caller_name],
        ["Contact", lead.contact_info],
        ["Request", lead.interest],
      ],
      next: "Call the homeowner back",
      small: "No appointment was booked, so the note doesn't claim one.",
    };
  }
  return null;
}

function showResult() {
  const note = buildNote();
  $("result").classList.toggle("empty", !note);
  $("resultTitle").textContent = note
    ? "Here’s what your office would get"
    : "Mike didn’t write anything down";
  $("resultLead").textContent = note
    ? "Mike wrote this during your call."
    : "He files a note once a caller leaves a name and a way to reach them. Try again and ask him to have someone call you.";
  if (note) {
    $("resultStatus").textContent = note.status;
    $("resultRows").replaceChildren(
      ...note.rows
        .filter(([, value]) => value)
        .concat([["Next step", note.next]])
        .map(([label, value]) => {
          const row = document.createElement("div");
          const dt = document.createElement("dt");
          const dd = document.createElement("dd");
          dt.textContent = label;
          dd.textContent = value;
          if (label === "Next step") row.className = "next";
          row.append(dt, dd);
          return row;
        }),
    );
    $("resultSmall").textContent = note.small;
  }
  drawTurns($("resultLines"), turns);
  show("result");
  $("resultTitle").focus({ preventScroll: true });
  demo.scrollIntoView({ block: "start" });
}

function backToStart(text) {
  clearInterval(timer);
  startButton.disabled = false;
  startNote.textContent = text;
  show("choose");
}

function finish() {
  if (!timer) return; // hanging up can report itself twice
  clearInterval(timer);
  timer = null;
  startButton.disabled = false;
  startNote.textContent = "Free to try. No sign-up.";
  if (turns.some((turn) => turn.role === "user")) showResult();
  else
    backToStart("Call ended. Mike didn't hear you, so check your microphone.");
}

try {
  const [{ default: VapiModule }, { attachEmailBox }, config] =
    await Promise.all([
      import("https://cdn.jsdelivr.net/npm/@vapi-ai/web@3.1.1/+esm"),
      import("/js/email-box.js"),
      fetch("/api/config?service=trades&lang=en").then((r) => {
        if (!r.ok) throw new Error(`config ${r.status}`);
        return r.json();
      }),
    ]);
  const Vapi = VapiModule.default || VapiModule;
  const vapi = new Vapi(config.publicKey);
  attachEmailBox(vapi);

  vapi.on("call-start", () => {
    turns = [];
    partial = null;
    notes = {};
    answers = {};
    $("liveLines").replaceChildren();
    muteButton.textContent = "Mute";
    muteButton.setAttribute("aria-pressed", "false");
    status.textContent = "Connected. Say hello.";
    const began = Date.now();
    $("elapsed").textContent = "0:00";
    clearInterval(timer);
    timer = setInterval(() => {
      $("elapsed").textContent = clock((Date.now() - began) / 1000);
    }, 1000);
    show("talk");
    $("endCall").focus({ preventScroll: true });
    demo.scrollIntoView({ block: "start" });
  });
  vapi.on("speech-start", () => {
    status.textContent = "Mike is speaking";
  });
  vapi.on("speech-end", () => {
    status.textContent = "Mike is listening";
  });
  vapi.on("volume-level", (level) => {
    $("meter").style.setProperty("--level", Math.min(1, level * 1.6));
  });
  vapi.on("message", (message) => {
    if (message.type === "transcript") hear(message);
    if (message.type === "tool-calls") fileNotes(message);
    if (message.type === "conversation-update") readAnswers(message);
  });
  vapi.on("call-end", finish);
  vapi.on("error", (error) => {
    // A normal hang-up also arrives here, as "Meeting has ended".
    const ended =
      /meeting has ended|ejected/i.test(error?.errorMsg || "") ||
      error?.error?.error?.type === "ejected";
    if (ended) return finish();
    console.error("[Roofing] Vapi error:", error);
    timer = null;
    backToStart(NOT_CONNECTED);
  });

  startButton.addEventListener("click", async () => {
    audio.pause();
    startButton.disabled = true;
    startNote.textContent = "Connecting...";
    try {
      await vapi.start(config.assistantId);
    } catch (err) {
      console.error("[Roofing] Could not start:", err);
      backToStart(NOT_CONNECTED);
    }
  });
  $("endCall").addEventListener("click", () => vapi.stop());
  muteButton.addEventListener("click", () => {
    const muted = !vapi.isMuted();
    vapi.setMuted(muted);
    muteButton.textContent = muted ? "Unmute" : "Mute";
    muteButton.setAttribute("aria-pressed", String(muted));
  });
  $("again").addEventListener("click", () => {
    show("choose");
    startButton.focus({ preventScroll: true });
    demo.scrollIntoView({ block: "start" });
  });

  startButton.disabled = false;
  startNote.textContent = "Free to try. No sign-up.";
} catch (err) {
  console.error("[Roofing] Could not load the call:", err);
  startNote.textContent =
    "The live call isn't loading. You can still play the sample call above.";
}
