/**
 * The Vapi assistant definition for the outbound setter, as data.
 *
 * Built from an existing assistant (the Spanish CushLabs one) for the two
 * things that were tuned by ear and should not be re-guessed here: the language
 * model settings and the Mexican voice.
 */

const {
  AGENT_NAME,
  SYSTEM_PROMPT,
  END_CALL_PHRASES,
  TOOLS,
  ANALYSIS_SCHEMA,
} = require("./script");
const { DEFAULT_CALL_SECONDS } = require("./budget");

const ASSISTANT_NAME = `${AGENT_NAME} — Outbound Setter (CushLabs)`;
const WEBHOOK_URL = "https://voice.cushlabs.ai/api/webhook";

/**
 * @param {object} source  The assistant to borrow model and voice settings from.
 * @param {object} [opts]
 * @param {string} [opts.webhookSecret]  Sent by Vapi so the webhook can verify the caller.
 */
function buildSetterAssistant(source, { webhookSecret } = {}) {
  if (!source?.model?.provider || !source?.voice?.voiceId) {
    throw new Error("Source assistant has no model or voice to copy");
  }

  const {
    tools: _t,
    toolIds: _i,
    messages: _m,
    functions: _f,
    ...modelSettings
  } = source.model;

  return {
    name: ASSISTANT_NAME,
    // The callee answers first ("Clínica X, buenas tardes"). The agent waits,
    // then opens from the prompt, so it never talks over the greeting.
    firstMessageMode: "assistant-waits-for-user",
    model: {
      ...modelSettings,
      messages: [{ role: "system", content: SYSTEM_PROMPT }],
      tools: [...TOOLS, { type: "endCall" }, { type: "dtmf" }],
    },
    voice: { ...source.voice },
    // Receptionists answer in Spanish and some owners in English, often in the
    // same call.
    transcriber: { provider: "deepgram", model: "nova-3", language: "multi" },
    // No voicemailMessage here on purpose: without one, Vapi hangs up on
    // voicemail. The batch runner adds the message for a first attempt only.
    voicemailDetection: { provider: "vapi" },
    // The callee must say two words before the agent stops talking. With the
    // default (any sound), a repeated "¿Bueno?" cut the introduction down to
    // "Buenas tardes" and every "ok" or "sí" clipped a sentence: five
    // interruptions in a two-minute test call on 2026-12-10.
    stopSpeakingPlan: { numWords: 2, voiceSeconds: 0.2, backoffSeconds: 1 },
    endCallPhrases: END_CALL_PHRASES,
    endCallFunctionEnabled: true,
    maxDurationSeconds: DEFAULT_CALL_SECONDS,
    silenceTimeoutSeconds: 20,
    backgroundSound: "off",
    artifactPlan: { recordingEnabled: true },
    analysisPlan: {
      summaryPlan: { enabled: true },
      structuredDataPlan: { enabled: true, schema: ANALYSIS_SCHEMA },
    },
    server: {
      url: WEBHOOK_URL,
      timeoutSeconds: 20,
      ...(webhookSecret ? { secret: webhookSecret } : {}),
    },
    serverMessages: ["tool-calls", "end-of-call-report", "status-update"],
  };
}

module.exports = { buildSetterAssistant, ASSISTANT_NAME, WEBHOOK_URL };
