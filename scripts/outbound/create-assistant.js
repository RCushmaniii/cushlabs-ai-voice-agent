#!/usr/bin/env node
/**
 * Create or update the outbound setter assistant on Vapi from the definition
 * in services/outbound. Safe to re-run: it finds the assistant by name and
 * updates it in place.
 *
 * Runs inside the production container, which holds the credentials:
 *   docker exec voice-agent node scripts/outbound/create-assistant.js
 *
 * Prints the assistant id. Put it in OUTBOUND_ASSISTANT_ID.
 */

const vapi = require("../../services/outbound/vapi");
const {
  buildSetterAssistant,
  ASSISTANT_NAME,
} = require("../../services/outbound/assistant");

async function main() {
  const sourceId = process.env.VAPI_ASSISTANT_ID_CUSHLABS_ES;
  if (!sourceId) throw new Error("VAPI_ASSISTANT_ID_CUSHLABS_ES is not set");

  const source = await vapi.getAssistant(sourceId);
  const body = buildSetterAssistant(source, {
    webhookSecret: process.env.VAPI_WEBHOOK_SECRET,
  });

  const existing = (await vapi.listAssistants()).find(
    (a) => a.name === ASSISTANT_NAME,
  );
  const saved = existing
    ? await vapi.updateAssistant(existing.id, body)
    : await vapi.createAssistant(body);

  console.log(`${existing ? "updated" : "created"} assistant ${saved.id}`);
  console.log(`  voice: ${saved.voice?.provider} ${saved.voice?.voiceId}`);
  console.log(`  model: ${saved.model?.provider} ${saved.model?.model}`);
  console.log(
    `  transcriber: ${saved.transcriber?.provider} ${saved.transcriber?.model} ${saved.transcriber?.language}`,
  );
  console.log(`  firstMessageMode: ${saved.firstMessageMode}`);
  console.log(`  maxDurationSeconds: ${saved.maxDurationSeconds}`);
  console.log(`  recording: ${saved.artifactPlan?.recordingEnabled}`);
  console.log(
    `  tools: ${(saved.model?.tools || []).map((t) => t.function?.name || t.type).join(", ")}`,
  );
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
