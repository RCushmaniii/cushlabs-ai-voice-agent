const express = require('express');
const path = require('path');
const { deleteLeadData } = require('../services/redis');
const { getAvailableSlots } = require('../services/calendar');
const { demoLabelForAssistantId, DEMO_LABELS } = require('../services/assistants');
const { practise, PRACTICE_TOOLS } = require('../services/practice');
const { resolveBusiness, isDemoCall } = require('../services/businesses');
const { updateLeadWithCallData } = require('../services/db');
const { createOutboundTools } = require('../services/outbound/tools');
const { notifyOwner } = require('../services/notify');
const { allow } = require('../services/booking-limits');
const { recordFinishedCall } = require('../services/calls');
const { book, cancel, takeDetails, hasContact } = require('../services/requests');

// Tools used only by the outbound setter. Built lazily so a missing calendar
// or database setting cannot stop the webhook from loading for the demos.
let outboundTools = null;
function getOutboundTools() {
    if (!outboundTools) {
        outboundTools = createOutboundTools({
            store: require('../services/outbound/store'),
            calendar: require('../services/outbound/owner-calendar'),
        });
    }
    return outboundTools;
}

// Load mock MLS data
const mockMLS = require(path.join(__dirname, '..', 'data', 'mock-mls.json'));

const router = express.Router();

// Verify Vapi webhook secret if configured
// Supports both: Authorization: Bearer <token> (modern) and x-vapi-secret header (legacy)
router.use((req, res, next) => {
    const secret = process.env.VAPI_WEBHOOK_SECRET;
    if (!secret) return next(); // No secret configured — skip verification

    const authHeader = req.headers['authorization'];
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const legacyToken = req.headers['x-vapi-secret'];

    if (bearerToken === secret || legacyToken === secret) {
        return next();
    }

    console.warn('[Vapi Webhook] Unauthorized request — invalid or missing secret');
    return res.status(401).json({ error: 'Unauthorized' });
});

router.post('/', async (req, res) => {
    const startedAt = Date.now();
    try {
        const { message } = req.body;

        if (!message || !message.type) {
            return res.status(400).json({ error: 'Invalid webhook payload' });
        }

        console.log(`[Vapi Webhook] Event: ${message.type}`);

        switch (message.type) {
            case 'function-call':
                return await handleFunctionCall({ ...message, startedAt }, res);

            case 'tool-calls':
                return await handleToolCalls({ ...message, startedAt }, res);

            case 'end-of-call-report':
                return await handleEndOfCallReport(message, res);

            case 'status-update':
                console.log(`[Vapi] Call status: ${message.status}`);
                return res.status(200).send('Status update received');

            case 'transcript':
                // A client's callers are private: their words are never logged.
                if (isDemoCall(message)) console.log(`[Vapi] Transcript update: ${message.role}: ${message.transcript}`);
                return res.status(200).send('Transcript received');

            default:
                console.log(`[Vapi] Unhandled event type: ${message.type}`);
                return res.status(200).send('Event received');
        }
    } catch (error) {
        console.error('[Vapi Webhook] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

/** The Vapi call id and callee number, wherever this payload shape put them. */
function callContext(message) {
    return {
        callId: message.call?.id || null,
        customerNumber: message.call?.customer?.number || message.customer?.number || null,
    };
}

/** Tool arguments arrive as an object or as a JSON string depending on the payload shape. */
function parseToolArguments(raw) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.trim()) return {};
    try {
        return JSON.parse(raw);
    } catch {
        // The parser's own message quotes the text, which can hold a caller's details.
        console.error('[Vapi] Tool arguments were not valid JSON');
        return {};
    }
}

/**
 * Vapi's current tool event. One message can carry several tool calls and
 * expects one result per call.
 *
 * Outbound setter tools are answered here. A single call to any other tool is
 * passed to the original function-call handler in the shape it expects, so the
 * demo personas behave the same under either event type. Anything else gets the
 * acknowledgement this webhook has always sent for events it does not handle.
 */
async function handleToolCalls(message, res) {
    const list = message.toolCallList || message.toolCalls || [];
    const calls = list.map((tc) => ({
        id: tc.id,
        name: tc.function?.name || tc.name,
        args: parseToolArguments(tc.function?.arguments ?? tc.arguments ?? tc.parameters),
    }));

    if (calls.length === 0) {
        return res.status(200).send('Event received');
    }

    const outbound = getOutboundTools();
    if (calls.every((c) => outbound.isOutboundTool(c.name))) {
        const ctx = callContext(message);
        const results = [];
        for (const c of calls) {
            console.log(`[Outbound] Tool call: ${c.name} | call: ${ctx.callId || 'unknown'}`);
            results.push({ toolCallId: c.id, result: await outbound.run(c.name, c.args, ctx) });
        }
        return res.status(200).json({ results });
    }

    if (calls.length === 1) {
        const [only] = calls;
        return handleFunctionCall(
            { ...message, functionCall: { id: only.id, name: only.name, parameters: only.args } },
            res,
        );
    }

    const results = [];
    for (const c of calls) {
        const collect = {
            status() { return this; },
            json(body) { results.push(...(body.results || [])); },
        };
        await handleFunctionCall(
            { ...message, functionCall: { id: c.id, name: c.name, parameters: c.args } },
            collect,
        );
    }
    return res.status(200).json({ results });
}

async function handleFunctionCall(message, res) {
    const { functionCall } = message;

    if (!functionCall) {
        return res.status(400).json({ error: 'Missing functionCall in message' });
    }

    if (getOutboundTools().isOutboundTool(functionCall.name)) {
        const ctx = callContext(message);
        console.log(`[Outbound] Tool call: ${functionCall.name} | call: ${ctx.callId || 'unknown'}`);
        const result = await getOutboundTools().run(functionCall.name, parseToolArguments(functionCall.parameters), ctx);
        return res.status(200).json({ results: [{ toolCallId: functionCall.id, result }] });
    }

    const { business, assistantId, refused } = await resolveBusiness(message);
    const reply = (result) => res.status(200).json({ results: [{ toolCallId: functionCall.id, result }] });

    if (refused) {
        console.error(`[Vapi] Refused ${functionCall.name}: ${refused} | call: ${message.call?.id || 'none'}`);
        if (await allow('refused-alert', 3)) {
            await notifyOwner('A call reached an assistant that is not set up', { notes: `${refused}. Assistant ID: ${assistantId || 'none'}` });
        }
        return reply('This line is not set up, so nothing was looked up, saved or booked. Apologize, say you cannot help on this line, and end the call. Do not promise that anyone will follow up.');
    }

    // Which demo the caller is actually talking to. Clara and clients have no label.
    const demo = demoLabelForAssistantId(assistantId);
    const ctx = {
        business,
        demo,
        callId: message.call?.id || message.chat?.id || null,
        toolCallId: functionCall.id || null,
        startedAt: message.startedAt,
    };
    const args = parseToolArguments(functionCall.parameters);

    if (business.isDemo) console.log(`[Vapi] Function call: ${functionCall.name}`, args, `| demo: ${demo || 'none'}`);
    else console.log(`[Vapi] Function call: ${functionCall.name} | business: ${business.id}`);

    // Mike books on a practice calendar. Only a demo can be labelled as his.
    if (business.isDemo && demo === DEMO_LABELS.trades) {
        return reply(
            PRACTICE_TOOLS.has(functionCall.name)
                ? await practise(functionCall.name, ctx, args)
                : 'That is not available. Nothing was done.',
        );
    }

    const handler = HANDLERS[functionCall.name];
    if (!handler || (!business.isDemo && !CLIENT_TOOLS.has(functionCall.name))) {
        console.log(`[Vapi] Unknown function: ${functionCall.name}`);
        return reply(business.isDemo ? 'Function acknowledged.' : 'That is not available. Nothing was done.');
    }
    return reply(await handler(ctx, args));
}

/**
 * Open times as an instruction to the model. The date and offset travel with each
 * day so it can send back an exact instant instead of a bare "10:00".
 */
function describeAvailability(business, { timezone, days }, purpose) {
    const { name } = business.followUp;
    if (days.length === 0) {
        return business.isDemo
            ? `There are no open times in the next few weeks. Say so, take their name, email, preferred day, time and time zone, send them to ${name} with save_lead or qualify_lead or qualify_buyer, and promise only what its answer allows. Do not say anything is booked.`
            : 'There are no open times in the next few weeks. Say so, take their name, phone number and preferred day and time, and send them with save_lead. Do not say anything is booked.';
    }
    const list = days.map((d) => `${d.dayLabel} [${d.date}, offset ${d.offset}]: ${d.times.join(', ')}`).join('. ');
    const { date, offset } = days[0];
    return `Open times for ${purpose}, in ${timezone} time: ${list}. ` +
        'Offer 2 or 3 and ask which works best. Never read the bracketed codes aloud. ' +
        `To book, send date_time with that day's date and offset, for example ${date}T10:00:00${offset} for 10:00 AM.`;
}

async function checkTimes({ business }, timezone, purpose, onFailure) {
    try {
        const result = describeAvailability(business, await getAvailableSlots(business, timezone), purpose);
        if (business.isDemo) console.log('[Calendar] Returning availability:', result);
        return result;
    } catch (err) {
        console.error('[Calendar] Error checking availability:', err.message);
        return `The calendar cannot be read, so you have no open times. Tell the caller plainly, ${onFailure} Nothing is booked.`;
    }
}

// --- Check Availability ---
function handleCheckAvailability(ctx, { timezone }) {
    const { business } = ctx;
    return checkTimes(
        ctx,
        timezone,
        business.isDemo ? 'a 30-minute session' : `a ${business.appointment.minutes}-minute appointment`,
        business.isDemo
            ? 'take their name, email, preferred day, time and time zone, send them with save_lead or qualify_lead, and promise only what its answer allows.'
            : 'take their name, phone number and preferred day and time, and send them with save_lead.',
    );
}

// --- Book Appointment ---
function handleBookAppointment(ctx, args) {
    const { caller_name, caller_email, caller_phone, date_time, timezone, notes, service, service_area } = args;
    if (ctx.business.isDemo && (!caller_name || !caller_email || !date_time)) {
        return "I need the caller's full name, email address, and preferred date and time to book. Please ask for any missing details.";
    }
    return book(ctx, { caller_name, caller_email, caller_phone, date_time, timezone, notes, service, service_area });
}

// --- Qualify Lead (CushLabs) ---
function handleQualifyLead(ctx, { user_name, contact_info, business_type, ai_interest }) {
    return takeDetails(
        ctx,
        { name: user_name, contact: contact_info, business_type, interest: ai_interest, source: 'cushlabs' },
        `New lead: ${user_name || 'Not provided'}`,
        { user_name, business_type, ai_interest, contact_info },
    );
}

// --- Save Lead (Coaching, and every client) ---
function handleSaveLead(ctx, { caller_name, interest, contact_info }) {
    return takeDetails(
        ctx,
        { name: caller_name, contact: contact_info, interest, source: 'coaching' },
        `Caller to follow up: ${caller_name || 'Not provided'}`,
        { caller_name, interest, contact_info },
    );
}

// --- Lookup Property (Real Estate) ---
function handleLookupProperty(ctx, { propertyId, address }) {
    let property = null;
    if (propertyId) {
        property = mockMLS.find(p => p.id === propertyId);
    }
    if (!property && address) {
        const query = address.toLowerCase();
        property = mockMLS.find(p => p.address.toLowerCase().includes(query));
    }

    if (!property) {
        console.log(`[MLS] Property not found: id=${propertyId}, address=${address}`);
        return "I could not find that property in our listings. Could you double-check the address or MLS ID? Or I can tell you about some great properties we currently have available.";
    }

    const formatted = `${property.address} — $${property.price.toLocaleString()}. ` +
        `${property.beds} bed, ${property.baths} bath, ${property.sqft.toLocaleString()} sqft ${property.propertyType}. ` +
        `Built in ${property.yearBuilt}, lot size ${property.lotSize}. ` +
        `${property.description} ` +
        `Key features: ${property.features.join(', ')}. ` +
        `Listed ${property.daysOnMarket} days ago. MLS ID: ${property.id}.`;

    console.log(`[MLS] Found property: ${property.id} — ${property.address}`);

    return formatted;
}

// --- Qualify Buyer (Real Estate) ---
async function handleQualifyBuyer(ctx, args) {
    const { buyer_name, budget_range, timeline, pre_approved, preferred_areas, beds_baths, contact_info } = args;
    const next = 'Continue the conversation naturally — if they are interested in seeing a property, offer to check tour availability.';

    // The assistant calls this early, often before it has asked for contact details.
    if (!hasContact(contact_info)) {
        return `Noted for this conversation only. Nobody can follow up without an email address or phone number, so do not promise that. ${next}`;
    }
    const result = await takeDetails(
        ctx,
        {
            name: buyer_name,
            contact: contact_info,
            business_type: `Real Estate — Budget: ${budget_range || 'N/A'}, Areas: ${preferred_areas || 'N/A'}`,
            interest: `Timeline: ${timeline || 'N/A'}, Pre-approved: ${pre_approved || 'N/A'}, Beds/Baths: ${beds_baths || 'N/A'}`,
            source: 'realestate',
        },
        `Buyer lead: ${buyer_name || 'Not provided'}`,
        { buyer_name, budget_range, timeline, pre_approved, preferred_areas, beds_baths, contact_info },
    );
    return `${result} ${next}`;
}

// --- Check Tour Availability (Real Estate) ---
function handleCheckTourAvailability(ctx, { timezone }) {
    return checkTimes(
        ctx,
        timezone,
        'a property tour',
        'take their name, email, preferred day, time and time zone, send them with qualify_buyer, and promise only what its answer allows.',
    );
}

// --- Book Tour (Real Estate) ---
function handleBookTour(ctx, { buyer_name, buyer_email, date_time, timezone, property_address, notes }) {
    if (!buyer_name || !buyer_email || !date_time) {
        return "I need the buyer's full name, email address, and preferred date and time to book the tour. Please ask for any missing details.";
    }
    return book(ctx, {
        what: 'property tour',
        caller_name: buyer_name,
        caller_email: buyer_email,
        date_time,
        timezone,
        notes: `Property Tour${property_address ? ` — ${property_address}` : ''}${notes ? `. ${notes}` : ''}`,
    });
}

const HANDLERS = {
    check_availability: handleCheckAvailability,
    book_appointment: handleBookAppointment,
    cancel_booking: cancel,
    qualify_lead: handleQualifyLead,
    save_lead: handleSaveLead,
    lookup_property: handleLookupProperty,
    qualify_buyer: handleQualifyBuyer,
    check_tour_availability: handleCheckTourAvailability,
    book_tour: handleBookTour,
};

// The rest belong to the demos.
const CLIENT_TOOLS = new Set(['check_availability', 'book_appointment', 'cancel_booking', 'save_lead']);

// --- End of Call Report ---
async function handleEndOfCallReport(message, res) {
    const callId = message.call?.id;
    if (!callId) {
        console.error('[Vapi] A call ended without a call ID, so it cannot be recorded');
        return res.status(200).send('Report received');
    }
    console.log(`[Vapi] Call ended (${callId}). Reason: ${message.endedReason || 'unknown'}`);

    if (isDemoCall(message)) {
        const { transcript, summary, endedReason: ended_reason } = message;
        console.log(`[Vapi] Transcript:\n${transcript || 'No transcript available'}`);
        if (summary) console.log(`[Vapi] Summary: ${summary}`);
        // Updates the lead if the call left one. The cache is not consulted, so a
        // cache outage cannot lose the transcript.
        try {
            await updateLeadWithCallData(callId, { transcript, summary, ended_reason });
        } catch (dbErr) {
            console.error('[DB] Failed to update lead with call data:', dbErr.message);
        }
        await deleteLeadData(callId).catch((err) => console.error('[Redis] Failed to clear lead data:', err.message));
    }

    await recordFinishedCall(message);
    return res.status(200).send('Report received');
}

module.exports = router;
