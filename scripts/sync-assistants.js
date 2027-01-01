#!/usr/bin/env node
/**
 * Write services/web-assistants.js to the live Vapi assistants. Safe to re-run.
 *
 * Runs inside the production container, which holds the credentials:
 *   docker exec voice-agent node scripts/sync-assistants.js
 */

const { getAssistant, updateAssistant } = require("../services/outbound/vapi");
const { WEB_ASSISTANTS, buildModel } = require("../services/web-assistants");

async function main() {
  const secret = process.env.VAPI_WEBHOOK_SECRET;
  if (!secret) throw new Error("VAPI_WEBHOOK_SECRET is not set");

  for (const [envName, config] of Object.entries(WEB_ASSISTANTS)) {
    const id = process.env[envName];
    if (!id) {
      console.log(`skipped ${envName}: not set`);
      continue;
    }
    const live = await getAssistant(id);
    const saved = await updateAssistant(id, {
      ...config.settings,
      model: buildModel(live.model, config),
      server: {
        url: "https://voice.cushlabs.ai/api/webhook",
        timeoutSeconds: 20,
        secret,
      },
    });
    console.log(
      `updated ${saved.name}: ${saved.model.tools.map((t) => t.function?.name || t.type).join(", ")}`,
    );
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
