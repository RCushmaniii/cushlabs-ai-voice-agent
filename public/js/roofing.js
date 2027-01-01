/**
 * The roofing page. Two parts share it:
 *  - the sample call, where the office's note fills in as the homeowner speaks
 *  - the live demo with Mike: pick a request, talk, then see what he wrote down
 */
import { buildNote, noteOutcome } from "/js/call-note.js";

// Ad blockers can refuse this file, and the page has to work without it.
let track = () => {};
import("/js/steps.js").then((steps) => (track = steps.track)).catch(() => {});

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

let samplePlayed = false;
audio.addEventListener("playing", () => {
  if (!samplePlayed) track("sample_played");
  samplePlayed = true;
});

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

/* ---------- A private link made for one company ---------- */

/** On /demo/<code>, the company it was made for. Anywhere else, or if it stopped, null. */
async function prospect() {
  const [, code] = /^\/demo\/([a-z0-9]+)\/?$/.exec(location.pathname) || [];
  if (!code) return null;
  try {
    const response = await fetch(`/api/demo/${code}`);
    if (!response.ok) return null;
    const { company, city } = await response.json();
    $("privateDemo").textContent =
      `CushLabs made this private demo for ${company}. It isn't ${company}'s website or phone line.`;
    $("privateDemo").hidden = false;
    $("heroFor").textContent = `Made for ${company}`;
    document.title = `Demo for ${company} | CushLabs`;
    return { company, city };
  } catch {
    return null; // the page still works as the general demo
  }
}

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
  option.addEventListener("change", showOpener);
}

const chosen = () => document.querySelector('input[name="need"]:checked');

function showOpener() {
  const { value, lang, dataset } = chosen();
  $("opener").textContent = `“${value}”`;
  $("opener").lang = lang || "en";
  $("openerHint").textContent =
    dataset.hint || "Open with that, or use your own words.";
}
showOpener(); // a reloaded page can remember another choice

let turns = []; // [{ role, text }], finished sentences only
let partial = null; // the sentence being spoken now
let filed = []; // what Mike asked our server to do, in order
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
      // The same request can be reported more than once.
      if (!filed.some((earlier) => earlier.id === call.id))
        filed.push({ id: call.id, name, details: details || {} });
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

function showResult() {
  const note = buildNote(filed, answers);
  track("call_finished", noteOutcome(note));
  $("result").classList.toggle("empty", !note);
  $("resultTitle").textContent = note
    ? "Here’s what your office would get"
    : "Mike didn’t write anything down";
  $("resultLead").textContent = note
    ? "Mike wrote this during your call."
    : "He writes a note once a caller books a visit or leaves a name and number. Try again and ask him to have someone call you.";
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
  else {
    track("call_finished", "not-heard");
    backToStart("Call ended. Mike didn't hear you, so check your microphone.");
  }
}

try {
  /** Mike is two assistants, one for each language. */
  const assistant = (lang) =>
    fetch(`/api/config?service=trades&lang=${lang}`).then((r) => {
      if (!r.ok) throw new Error(`config ${r.status}`);
      return r.json();
    });
  const [{ default: VapiModule }, english, spanish, company] =
    await Promise.all([
      import("https://cdn.jsdelivr.net/npm/@vapi-ai/web@3.1.1/+esm"),
      assistant("en"),
      assistant("es").catch(() => null), // the English call still works
      prospect(),
    ]);
  const Vapi = VapiModule.default || VapiModule;
  const vapi = new Vapi(english.publicKey);

  vapi.on("call-start", () => {
    turns = [];
    partial = null;
    filed = [];
    answers = {};
    $("liveLines").replaceChildren();
    muteButton.textContent = "Mute";
    muteButton.setAttribute("aria-pressed", "false");
    status.textContent = "Connected. Say hello.";
    track("call_started", chosen().id);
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
    // A call that breaks off after Mike wrote something still has a note.
    if (ended || (timer && filed.length)) return finish();
    console.error("[Roofing] Vapi error:", error);
    track("call_failed");
    backToStart(NOT_CONNECTED);
    timer = null;
  });

  startButton.addEventListener("click", async () => {
    audio.pause();
    startButton.disabled = true;
    startNote.textContent = "Connecting...";
    try {
      const { assistantId } = chosen().lang === "es" ? spanish : english;
      await vapi.start(
        assistantId,
        company ? { variableValues: company } : undefined,
      );
    } catch (err) {
      console.error("[Roofing] Could not start:", err);
      track("call_failed");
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
