/**
 * Persistence for outbound calling: the prospect list, every call placed, and
 * the do-not-call list. Neon Postgres, the same database the rest of the app
 * uses.
 *
 * The prospect list is deliberately NOT a file in this repository. The repo is
 * public, and a list of the clinics being sold to, with their phone numbers and
 * call outcomes, does not belong in its history.
 */

const { neon } = require("@neondatabase/serverless");

let sql = null;
let tablesReady = null;

function db() {
  if (!sql) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}

/** Create the outbound tables once per process. Additive only; never alters or drops. */
function ensureTables() {
  if (!tablesReady) {
    tablesReady = (async () => {
      const q = db();
      await q`
        CREATE TABLE IF NOT EXISTS outbound_prospects (
          id SERIAL PRIMARY KEY,
          business_name TEXT NOT NULL,
          city TEXT NOT NULL,
          timezone TEXT NOT NULL,
          phone_e164 TEXT NOT NULL UNIQUE,
          phone_source_url TEXT NOT NULL,
          segment TEXT,
          website TEXT,
          instagram TEXT,
          english_signal TEXT,
          owner_name TEXT,
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'new',
          approved_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await q`
        CREATE TABLE IF NOT EXISTS outbound_calls (
          id SERIAL PRIMARY KEY,
          prospect_id INTEGER NOT NULL REFERENCES outbound_prospects(id),
          phone_e164 TEXT NOT NULL,
          campaign TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          local_date TEXT NOT NULL,
          vapi_call_id TEXT UNIQUE,
          status TEXT NOT NULL DEFAULT 'dialing',
          ended_reason TEXT,
          outcome TEXT,
          owner_reached BOOLEAN,
          cost_usd NUMERIC(10, 4),
          duration_seconds INTEGER,
          recording_url TEXT,
          transcript TEXT,
          summary TEXT,
          structured JSONB,
          owner_name TEXT,
          owner_email TEXT,
          owner_whatsapp TEXT,
          best_time TEXT,
          contact_notes TEXT,
          booked_slot TIMESTAMPTZ,
          calendar_event_id TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          ended_at TIMESTAMPTZ
        )
      `;
      await q`
        CREATE TABLE IF NOT EXISTS outbound_dnc (
          phone_e164 TEXT PRIMARY KEY,
          reason TEXT,
          source TEXT NOT NULL,
          vapi_call_id TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
    })().catch((err) => {
      tablesReady = null; // let the next caller retry instead of caching a failure
      throw err;
    });
  }
  return tablesReady;
}

// ── Do-not-call ───────────────────────────────────────────────────────────

async function addDoNotCall({ phone, reason, source, callId }) {
  await ensureTables();
  await db()`
    INSERT INTO outbound_dnc (phone_e164, reason, source, vapi_call_id)
    VALUES (${phone}, ${reason || null}, ${source}, ${callId || null})
    ON CONFLICT (phone_e164) DO NOTHING
  `;
  await db()`
    UPDATE outbound_prospects SET status = 'do_not_call', updated_at = NOW()
    WHERE phone_e164 = ${phone}
  `;
}

async function isDoNotCall(phone) {
  await ensureTables();
  const rows =
    await db()`SELECT 1 FROM outbound_dnc WHERE phone_e164 = ${phone} LIMIT 1`;
  return rows.length > 0;
}

async function listDoNotCall() {
  await ensureTables();
  return db()`SELECT phone_e164, reason, source, created_at FROM outbound_dnc ORDER BY created_at`;
}

// ── Prospects ─────────────────────────────────────────────────────────────

async function upsertProspect(p) {
  await ensureTables();
  const rows = await db()`
    INSERT INTO outbound_prospects
      (business_name, city, timezone, phone_e164, phone_source_url, segment, website,
       instagram, english_signal, owner_name, notes)
    VALUES
      (${p.business_name}, ${p.city}, ${p.timezone}, ${p.phone_e164}, ${p.phone_source_url},
       ${p.segment || null}, ${p.website || null}, ${p.instagram || null},
       ${p.english_signal || null}, ${p.owner_name || null}, ${p.notes || null})
    ON CONFLICT (phone_e164) DO UPDATE SET
      business_name = EXCLUDED.business_name,
      city = EXCLUDED.city,
      timezone = EXCLUDED.timezone,
      phone_source_url = EXCLUDED.phone_source_url,
      segment = EXCLUDED.segment,
      website = EXCLUDED.website,
      instagram = EXCLUDED.instagram,
      english_signal = EXCLUDED.english_signal,
      owner_name = COALESCE(EXCLUDED.owner_name, outbound_prospects.owner_name),
      notes = COALESCE(EXCLUDED.notes, outbound_prospects.notes),
      updated_at = NOW()
    RETURNING id
  `;
  return rows[0].id;
}

async function listProspects() {
  await ensureTables();
  return db()`SELECT * FROM outbound_prospects ORDER BY id`;
}

async function approveProspects(ids) {
  await ensureTables();
  return db()`
    UPDATE outbound_prospects SET approved_at = NOW(), updated_at = NOW()
    WHERE id = ANY(${ids}) AND approved_at IS NULL
    RETURNING id, business_name
  `;
}

async function setProspectStatus(id, status) {
  await db()`UPDATE outbound_prospects SET status = ${status}, updated_at = NOW() WHERE id = ${id}`;
}

// ── Calls ─────────────────────────────────────────────────────────────────

async function listCalls(campaign) {
  await ensureTables();
  return db()`SELECT * FROM outbound_calls WHERE campaign = ${campaign} ORDER BY id`;
}

/** Record the intent to dial BEFORE dialing, so the spend cap sees the call. */
async function reserveCall({
  prospectId,
  phone,
  campaign,
  attempt,
  localDate,
}) {
  await ensureTables();
  const rows = await db()`
    INSERT INTO outbound_calls (prospect_id, phone_e164, campaign, attempt, local_date)
    VALUES (${prospectId}, ${phone}, ${campaign}, ${attempt}, ${localDate})
    RETURNING id
  `;
  return rows[0].id;
}

async function attachVapiCall(rowId, vapiCallId) {
  await db()`UPDATE outbound_calls SET vapi_call_id = ${vapiCallId} WHERE id = ${rowId}`;
}

async function finishCall(rowId, f) {
  await db()`
    UPDATE outbound_calls SET
      status = ${f.status},
      ended_reason = ${f.endedReason || null},
      outcome = ${f.outcome || null},
      owner_reached = ${f.ownerReached ?? null},
      cost_usd = ${f.costUsd ?? null},
      duration_seconds = ${f.durationSeconds ?? null},
      recording_url = ${f.recordingUrl || null},
      transcript = ${f.transcript || null},
      summary = ${f.summary || null},
      structured = ${f.structured ? JSON.stringify(f.structured) : null},
      ended_at = NOW()
    WHERE id = ${rowId}
  `;
}

async function findCallByVapiId(vapiCallId) {
  await ensureTables();
  const rows = await db()`
    SELECT c.*, p.business_name, p.city, p.timezone
    FROM outbound_calls c JOIN outbound_prospects p ON p.id = c.prospect_id
    WHERE c.vapi_call_id = ${vapiCallId} LIMIT 1
  `;
  return rows[0] || null;
}

async function saveContact(vapiCallId, c) {
  await db()`
    UPDATE outbound_calls SET
      owner_name = COALESCE(${c.ownerName || null}, owner_name),
      owner_email = COALESCE(${c.ownerEmail || null}, owner_email),
      owner_whatsapp = COALESCE(${c.ownerWhatsapp || null}, owner_whatsapp),
      best_time = COALESCE(${c.bestTime || null}, best_time),
      contact_notes = COALESCE(${c.notes || null}, contact_notes)
    WHERE vapi_call_id = ${vapiCallId}
  `;
}

async function saveBooking(vapiCallId, { slotIso, eventId }) {
  await db()`
    UPDATE outbound_calls SET booked_slot = ${slotIso}, calendar_event_id = ${eventId}
    WHERE vapi_call_id = ${vapiCallId}
  `;
}

module.exports = {
  ensureTables,
  addDoNotCall,
  isDoNotCall,
  listDoNotCall,
  upsertProspect,
  listProspects,
  approveProspects,
  setProspectStatus,
  listCalls,
  reserveCall,
  attachVapiCall,
  finishCall,
  findCallByVapiId,
  saveContact,
  saveBooking,
};
