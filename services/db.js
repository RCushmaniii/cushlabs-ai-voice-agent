const { neon } = require('@neondatabase/serverless');

let sql = null;

function getDb() {
    if (!sql) {
        if (!process.env.DATABASE_URL) {
            throw new Error('DATABASE_URL is not set');
        }
        sql = neon(process.env.DATABASE_URL);
    }
    return sql;
}

/**
 * Create the leads and bookings tables if they don't exist.
 * Called once on server startup.
 */
async function initDb() {
    if (!process.env.DATABASE_URL) {
        console.log('[DB] DATABASE_URL not set — skipping Neon initialization');
        return;
    }

    const sql = getDb();

    await sql`
        CREATE TABLE IF NOT EXISTS leads (
            id SERIAL PRIMARY KEY,
            call_id TEXT,
            caller_name TEXT,
            contact_info TEXT,
            interest TEXT,
            business_type TEXT,
            source TEXT DEFAULT 'voice_agent',
            transcript TEXT,
            summary TEXT,
            ended_reason TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;

    await sql`
        CREATE TABLE IF NOT EXISTS bookings (
            id SERIAL PRIMARY KEY,
            call_id TEXT,
            caller_name TEXT NOT NULL,
            caller_email TEXT NOT NULL,
            date_time TIMESTAMPTZ NOT NULL,
            notes TEXT,
            status TEXT DEFAULT 'confirmed',
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;

    await sql`
        CREATE TABLE IF NOT EXISTS contact_messages (
            id SERIAL PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT,
            message TEXT NOT NULL,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;

    await sql`
        CREATE TABLE IF NOT EXISTS page_events (
            id BIGSERIAL PRIMARY KEY,
            event TEXT NOT NULL,
            outcome TEXT,
            page TEXT NOT NULL,
            lang TEXT NOT NULL,
            visit UUID,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;

    await sql`
        CREATE TABLE IF NOT EXISTS prospect_demos (
            code TEXT PRIMARY KEY,
            company TEXT NOT NULL,
            city TEXT NOT NULL,
            opens INTEGER NOT NULL DEFAULT 0,
            last_opened TIMESTAMPTZ,
            stopped_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )
    `;

    console.log('[DB] Neon tables initialized');
}

/** Private demo pages made for one company (routes/demo.js). */
const prospectDemos = {
    async add(code, company, city) {
        await getDb()`INSERT INTO prospect_demos (code, company, city) VALUES (${code}, ${company}, ${city})`;
    },
    /** The company behind a link that still works, counting the visit. */
    async open(code) {
        const [row] = await getDb()`
            UPDATE prospect_demos SET opens = opens + 1, last_opened = NOW()
            WHERE code = ${code} AND stopped_at IS NULL
            RETURNING company, city
        `;
        return row || null;
    },
    async stop(code) {
        const rows = await getDb()`UPDATE prospect_demos SET stopped_at = NOW() WHERE code = ${code} RETURNING code`;
        return rows.length > 0;
    },
    list: () => getDb()`
        SELECT code, company, city, opens, last_opened, stopped_at FROM prospect_demos ORDER BY created_at DESC
    `,
};

/** Count one step on a page. routes/events.js decides what may be stored. */
async function savePageEvent({ event, outcome, page, lang, visit }) {
    await getDb()`
        INSERT INTO page_events (event, outcome, page, lang, visit)
        VALUES (${event}, ${outcome}, ${page}, ${lang}, ${visit})
    `;
}

/** How often each step happened in the last `days` days, and in how many visits. */
function pageEventTotals(days) {
    return getDb()`
        SELECT page, event, outcome, COUNT(*)::int AS times, COUNT(DISTINCT visit)::int AS visits
        FROM page_events
        WHERE created_at > NOW() - ${days} * INTERVAL '1 day'
        GROUP BY page, event, outcome
        ORDER BY page DESC, times DESC
    `;
}

/** Keep a message from the contact page. */
async function saveContactMessage({ name, email, phone, message }) {
    await getDb()`
        INSERT INTO contact_messages (name, email, phone, message)
        VALUES (${name}, ${email}, ${phone || null}, ${message})
    `;
}

/**
 * Save a lead to the database.
 */
async function saveLead(data) {
    const sql = getDb();
    const result = await sql`
        INSERT INTO leads (call_id, caller_name, contact_info, interest, business_type, source)
        VALUES (${data.call_id || null}, ${data.caller_name || null}, ${data.contact_info || null},
                ${data.interest || null}, ${data.business_type || null}, ${data.source || 'voice_agent'})
        RETURNING id
    `;
    console.log('[DB] Lead saved, id:', result[0].id);
    return result[0];
}

/**
 * Save a booking to the database.
 */
async function saveBooking(data) {
    const sql = getDb();
    const result = await sql`
        INSERT INTO bookings (call_id, caller_name, caller_email, date_time, notes)
        VALUES (${data.call_id || null}, ${data.caller_name}, ${data.caller_email},
                ${data.date_time}, ${data.notes || null})
        RETURNING id
    `;
    console.log('[DB] Booking saved, id:', result[0].id);
    return result[0];
}

/**
 * Update a lead with end-of-call data (transcript, summary).
 */
async function updateLeadWithCallData(callId, { transcript, summary, ended_reason }) {
    if (!callId || callId === 'unknown') return;
    const sql = getDb();
    await sql`
        UPDATE leads
        SET transcript = ${transcript || null},
            summary = ${summary || null},
            ended_reason = ${ended_reason || null}
        WHERE call_id = ${callId}
    `;
    console.log('[DB] Lead updated with call data for:', callId);
}

module.exports = {
    initDb,
    saveLead,
    saveBooking,
    saveContactMessage,
    updateLeadWithCallData,
    savePageEvent,
    pageEventTotals,
    prospectDemos,
};
