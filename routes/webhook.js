const express = require('express');
const path = require('path');
const { storeLeadData, getLeadData, deleteLeadData } = require('../services/redis');
const { getAvailableSlots, bookAppointment, cancelEvent } = require('../services/calendar');
const { demoLabelForAssistantId } = require('../services/assistants');
const { saveLead, saveBooking, updateLeadWithCallData } = require('../services/db');
const { createOutboundTools } = require('../services/outbound/tools');
const { notifyOwner } = require('../services/notify');
const { reserveBooking } = require('../services/booking-limits');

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

// The booking each live call has made, so the same caller can correct or cancel
// it and nobody can touch anyone else's. Held for an hour, longer than any call.
const madeThisCall = new Map();
const MAX_CHANGES = 2;

function remember(callId, booking) {
    if (callId === 'unknown') return;
    madeThisCall.set(callId, booking);
    setTimeout(() => {
        if (madeThisCall.get(callId) === booking) madeThisCall.delete(callId);
    }, 3600000).unref();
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
    try {
        const { message } = req.body;

        if (!message || !message.type) {
            return res.status(400).json({ error: 'Invalid webhook payload' });
        }

        console.log(`[Vapi Webhook] Event: ${message.type}`);

        switch (message.type) {
            case 'function-call':
                return handleFunctionCall(message, res);

            case 'tool-calls':
                return handleToolCalls(message, res);

            case 'end-of-call-report':
                return handleEndOfCallReport(message, res);

            case 'status-update':
                console.log(`[Vapi] Call status: ${message.status}`);
                return res.status(200).send('Status update received');

            case 'transcript':
                console.log(`[Vapi] Transcript update: ${message.role}: ${message.transcript}`);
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
    } catch (err) {
        console.error('[Vapi] Tool arguments were not valid JSON:', err.message);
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

    const callId = message.call?.id || message.chat?.id || 'unknown';

    if (getOutboundTools().isOutboundTool(functionCall.name)) {
        const ctx = callContext(message);
        console.log(`[Outbound] Tool call: ${functionCall.name} | call: ${ctx.callId || 'unknown'}`);
        const result = await getOutboundTools().run(functionCall.name, parseToolArguments(functionCall.parameters), ctx);
        return res.status(200).json({ results: [{ toolCallId: functionCall.id, result }] });
    }

    // Which demo the caller is actually talking to. Vapi has moved this field
    // around across payload shapes, so read every place it has appeared rather
    // than trusting one. Unresolvable is fine and expected — it yields no tag.
    const assistantId =
        message.call?.assistantId ||
        message.call?.assistant?.id ||
        message.assistant?.id ||
        null;
    const demo = demoLabelForAssistantId(assistantId);

    console.log(`[Vapi] Function call: ${functionCall.name}`, functionCall.parameters, `| demo: ${demo || 'none'}`);

    switch (functionCall.name) {
        case 'check_availability':
            return handleCheckAvailability(functionCall, res);

        case 'book_appointment':
            return handleBookAppointment(functionCall, callId, res, demo);

        case 'qualify_lead':
            return handleQualifyLead(functionCall, callId, res);

        case 'save_lead':
            return handleSaveLead(functionCall, callId, res);

        case 'lookup_property':
            return handleLookupProperty(functionCall, res);

        case 'qualify_buyer':
            return handleQualifyBuyer(functionCall, callId, res);

        case 'check_tour_availability':
            return handleCheckTourAvailability(functionCall, res);

        case 'cancel_booking':
            return handleCancelBooking(functionCall, callId, res);

        case 'book_tour':
            return handleBookTour(functionCall, callId, res, demo);

        default:
            console.log(`[Vapi] Unknown function: ${functionCall.name}`);
            return res.status(200).json({
                results: [{
                    toolCallId: functionCall.id,
                    result: "Function acknowledged."
                }]
            });
    }
}

/**
 * Open times as an instruction to the model. The date and offset travel with each
 * day so it can send back an exact instant instead of a bare "10:00".
 */
function describeAvailability({ timezone, days }, purpose) {
    if (days.length === 0) {
        return 'There are no open times in the next few weeks. Say so, take their name, email, preferred day, time and time zone, send them with save_lead or qualify_lead or qualify_buyer, and say Robert will follow up. Do not say anything is booked.';
    }
    const list = days.map((d) => `${d.dayLabel} [${d.date}, offset ${d.offset}]: ${d.times.join(', ')}`).join('. ');
    const { date, offset } = days[0];
    return `Open times for ${purpose}, in ${timezone} time: ${list}. ` +
        'Offer 2 or 3 and ask which works best. Never read the bracketed codes aloud. ' +
        `To book, send date_time with that day's date and offset, for example ${date}T10:00:00${offset} for 10:00 AM.`;
}

/** What the model should do after a booking failed. It must never sound booked. */
function describeBookingFailure(err, notified) {
    if (err.code === 'needs-offset') {
        return "Not booked yet. Send date_time again with the date and offset shown in the availability list, for example 2027-01-05T10:00:00-05:00. If you have no list, check availability first. Don't mention this to the caller.";
    }
    if (err.code === 'unavailable') {
        return 'That time is not available, so nothing is booked. Check availability again and offer the caller another time.';
    }
    if (err.code === 'unconfirmed') {
        return `The calendar did not confirm the booking, so it may or may not exist. Do not say it is booked and do not try again. Tell the caller plainly you could not confirm it. ${followUp(notified)}`;
    }
    return `The booking failed and nothing is booked. Tell the caller plainly that you could not book it. ${followUp(notified)}`;
}

/** What to promise after a failure, depending on whether the owner actually got it. */
function followUp(notified) {
    return notified
        ? 'Their name, email and requested time have been sent to Robert, who will confirm by email.'
        : 'Their details could NOT be sent. Ask them to email robert@cushlabs.ai.';
}

/** The zone's spoken name, only when it agrees with the offset being booked. */
function zoneLabel(dateTime, timezone) {
    const offset = /([+-]\d{2}:\d{2})$/.exec(String(dateTime))?.[1];
    if (!offset) return '';
    try {
        const part = (style) => new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: style })
            .formatToParts(new Date(dateTime)).find((p) => p.type === 'timeZoneName').value;
        const zoneOffset = part('longOffset').replace('GMT', '') || '+00:00';
        if (timezone && zoneOffset === offset) return ` ${part('long')}`;
    } catch {
        // An unknown zone falls through to the offset, which is always right.
    }
    return ` (UTC${offset})`;
}

// --- Check Availability ---
async function handleCheckAvailability(functionCall, res) {
    const timezone = functionCall.parameters?.timezone;

    try {
        const result = describeAvailability(await getAvailableSlots(timezone), 'a 30-minute session');

        console.log('[Calendar] Returning availability:', result);

        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result
            }]
        });
    } catch (err) {
        console.error('[Calendar] Error checking availability:', err.message);
        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: "The calendar cannot be read, so you have no open times. Tell the caller plainly, take their name, email, preferred day, time and time zone, send them with save_lead or qualify_lead, and say Robert will confirm by email. Nothing is booked."
            }]
        });
    }
}

/**
 * Book within the public demo's limits. Resolves to the booking, or to the
 * instruction for the model when nothing was confirmed. The owner is emailed
 * the caller's details for every failure the caller cannot fix by repicking.
 */
async function bookWithLimits(details, { callId, demo, timezone }) {
    const report = () => notifyOwner(`Booking NOT confirmed: ${details.caller_name}`, {
        name: details.caller_name,
        email: details.caller_email,
        requested_time: details.date_time,
        time_zone: timezone || 'not given',
        notes: details.notes || '',
        assistant: demo || 'CushLabs',
    });

    // A second booking in one call replaces the first. It still counts against
    // the email and daily limits, but not the one-per-call limit.
    const earlier = madeThisCall.get(callId);
    const changes = earlier ? earlier.changes + 1 : 0;
    const limit = changes > MAX_CHANGES
        ? { ok: false }
        : await reserveBooking({ callId: earlier ? undefined : callId, email: details.caller_email });
    if (!limit.ok) {
        const notified = await report();
        return { failure: `This demo's booking limit has been reached, so nothing is booked. Tell the caller plainly. ${followUp(notified)}` };
    }
    try {
        const booked = await bookAppointment({ ...details, demo, replaces: earlier?.start });
        // New first, old second: a failure never leaves the caller with neither.
        if (earlier?.eventId) {
            try {
                await cancelEvent(earlier.eventId);
            } catch (err) {
                console.error('[Calendar] Old booking not cancelled:', err.message);
                await notifyOwner(`Delete a duplicate booking: ${details.caller_name}`, { event_id: earlier.eventId });
            }
        }
        remember(callId, { eventId: booked.eventId, start: new Date(details.date_time).getTime(), changes });
        return { booked };
    } catch (err) {
        console.error('[Calendar] Error booking:', err.message);
        // An unconfirmed event may exist, so it keeps its place in the limits.
        if (err.code !== 'unconfirmed') await limit.release();
        const repickable = err.code === 'unavailable' || err.code === 'needs-offset';
        return { failure: describeBookingFailure(err, repickable ? false : await report()) };
    }
}

// --- Cancel the booking made in this call ---
async function handleCancelBooking(functionCall, callId, res) {
    const reply = (result) => res.status(200).json({ results: [{ toolCallId: functionCall.id, result }] });
    const earlier = madeThisCall.get(callId);

    if (!earlier?.eventId) {
        return reply('You can only cancel a booking made during this call, and there is none. Take their name, email and the appointment time, send them with save_lead, and say Robert will cancel it. Do not say it is cancelled.');
    }
    try {
        await cancelEvent(earlier.eventId);
    } catch (err) {
        console.error('[Calendar] Error cancelling:', err.message);
        const notified = await notifyOwner('Cancel a booking by hand', { event_id: earlier.eventId });
        return reply(`It could not be cancelled. Say so plainly. ${followUp(notified)}`);
    }
    remember(callId, { ...earlier, eventId: null, start: undefined });
    return reply('The booking is cancelled and the cancellation has been emailed. Tell the caller.');
}

// --- Book Appointment ---
async function handleBookAppointment(functionCall, callId, res, demo) {
    const { caller_name, caller_email, date_time, timezone, notes } = functionCall.parameters || {};

    if (!caller_name || !caller_email || !date_time) {
        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: "I need the caller's full name, email address, and preferred date and time to book. Please ask for any missing details."
            }]
        });
    }

    const { booked: result, failure } = await bookWithLimits(
        { caller_name, caller_email, date_time, notes },
        { callId, demo, timezone },
    );
    if (failure) {
        return res.status(200).json({ results: [{ toolCallId: functionCall.id, result: failure }] });
    }

    {
        // Store in Redis (session) and Neon (permanent)
        try {
            await storeLeadData(callId, { caller_name, caller_email, date_time, notes: notes || '', call_id: callId });
        } catch (redisErr) {
            console.error('[Redis] Failed to store booking lead:', redisErr.message);
        }
        try {
            await saveBooking({ call_id: callId, caller_name, caller_email, date_time, notes });
        } catch (dbErr) {
            console.error('[DB] Failed to save booking:', dbErr.message);
        }

        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: `The appointment is booked for ${result.friendlyTime}${zoneLabel(date_time, timezone)}. A calendar invite has been sent to ${caller_email}. Tell the caller the date, time and time zone, and to check their email for the invite.`
            }]
        });
    }
}

// --- Qualify Lead (CushLabs) ---
async function handleQualifyLead(functionCall, callId, res) {
    const { user_name, contact_info, business_type, ai_interest } = functionCall.parameters || {};

    const leadData = {
        user_name: user_name || 'Not provided',
        business_type: business_type || 'Not provided',
        ai_interest: ai_interest || 'Not provided',
        contact_info: contact_info || 'Not provided',
        qualified_at: new Date().toISOString(),
        call_id: callId,
    };

    try {
        await storeLeadData(callId, leadData);
        console.log('[Vapi] Lead qualified:', leadData);
    } catch (redisError) {
        console.error('[Redis] Failed to store lead:', redisError.message);
    }
    try {
        await saveLead({ call_id: callId, caller_name: user_name, contact_info, business_type, interest: ai_interest, source: 'cushlabs' });
    } catch (dbErr) {
        console.error('[DB] Failed to save lead:', dbErr.message);
    }

    const sent = await notifyOwner(`New lead: ${leadData.user_name}`, leadData);
    return res.status(200).json({
        results: [{
            toolCallId: functionCall.id,
            result: sent
                ? "Lead saved and sent to Robert. Thank the caller and say Robert will follow up."
                : `The lead could not be sent. ${followUp(false)}`
        }]
    });
}

// --- Save Lead (Coaching) ---
async function handleSaveLead(functionCall, callId, res) {
    const { caller_name, interest, contact_info } = functionCall.parameters || {};

    const leadData = {
        caller_name: caller_name || 'Not provided',
        interest: interest || 'Not provided',
        contact_info: contact_info || 'Not provided',
        saved_at: new Date().toISOString(),
        call_id: callId,
    };

    try {
        await storeLeadData(callId, leadData);
        console.log('[Vapi] Lead saved:', leadData);
    } catch (redisError) {
        console.error('[Redis] Failed to store lead:', redisError.message);
    }
    try {
        await saveLead({ call_id: callId, caller_name, contact_info, interest, source: 'coaching' });
    } catch (dbErr) {
        console.error('[DB] Failed to save lead:', dbErr.message);
    }

    const sent = await notifyOwner(`Caller to follow up: ${leadData.caller_name}`, leadData);
    return res.status(200).json({
        results: [{
            toolCallId: functionCall.id,
            result: sent
                ? "Lead saved and sent to Robert. Thank the caller and say Robert will follow up."
                : `The lead could not be sent. ${followUp(false)}`
        }]
    });
}

// --- Lookup Property (Real Estate) ---
async function handleLookupProperty(functionCall, res) {
    const { propertyId, address } = functionCall.parameters || {};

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
        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: "I could not find that property in our listings. Could you double-check the address or MLS ID? Or I can tell you about some great properties we currently have available."
            }]
        });
    }

    const formatted = `${property.address} — $${property.price.toLocaleString()}. ` +
        `${property.beds} bed, ${property.baths} bath, ${property.sqft.toLocaleString()} sqft ${property.propertyType}. ` +
        `Built in ${property.yearBuilt}, lot size ${property.lotSize}. ` +
        `${property.description} ` +
        `Key features: ${property.features.join(', ')}. ` +
        `Listed ${property.daysOnMarket} days ago. MLS ID: ${property.id}.`;

    console.log(`[MLS] Found property: ${property.id} — ${property.address}`);

    return res.status(200).json({
        results: [{
            toolCallId: functionCall.id,
            result: formatted
        }]
    });
}

// --- Qualify Buyer (Real Estate) ---
async function handleQualifyBuyer(functionCall, callId, res) {
    const { buyer_name, budget_range, timeline, pre_approved, preferred_areas, beds_baths, contact_info } = functionCall.parameters || {};

    const leadData = {
        buyer_name: buyer_name || 'Not provided',
        budget_range: budget_range || 'Not provided',
        timeline: timeline || 'Not provided',
        pre_approved: pre_approved || 'Not provided',
        preferred_areas: preferred_areas || 'Not provided',
        beds_baths: beds_baths || 'Not provided',
        contact_info: contact_info || 'Not provided',
        qualified_at: new Date().toISOString(),
        call_id: callId,
        source: 'realestate',
    };

    try {
        await storeLeadData(callId, leadData);
        console.log('[Vapi] Buyer qualified:', leadData);
    } catch (redisError) {
        console.error('[Redis] Failed to store buyer lead:', redisError.message);
    }
    try {
        await saveLead({
            call_id: callId,
            caller_name: buyer_name,
            business_type: `Real Estate — Budget: ${budget_range || 'N/A'}, Areas: ${preferred_areas || 'N/A'}`,
            interest: `Timeline: ${timeline || 'N/A'}, Pre-approved: ${pre_approved || 'N/A'}, Beds/Baths: ${beds_baths || 'N/A'}`,
            source: 'realestate',
        });
    } catch (dbErr) {
        console.error('[DB] Failed to save buyer lead:', dbErr.message);
    }

    if (contact_info) await notifyOwner(`Buyer lead: ${leadData.buyer_name}`, leadData);

    return res.status(200).json({
        results: [{
            toolCallId: functionCall.id,
            result: "Buyer qualification data saved successfully. Continue the conversation naturally — if they are interested in seeing a property, offer to check tour availability."
        }]
    });
}

// --- Check Tour Availability (Real Estate) ---
async function handleCheckTourAvailability(functionCall, res) {
    const timezone = functionCall.parameters?.timezone;

    try {
        const result = describeAvailability(await getAvailableSlots(timezone), 'a property tour');

        console.log('[Calendar] Returning tour availability:', result);

        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result
            }]
        });
    } catch (err) {
        console.error('[Calendar] Error checking tour availability:', err.message);
        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: "The calendar cannot be read, so you have no open times. Tell the caller plainly, take their name, email, preferred day, time and time zone, send them with qualify_buyer, and say an agent will confirm by email. Nothing is booked."
            }]
        });
    }
}

// --- Book Tour (Real Estate) ---
async function handleBookTour(functionCall, callId, res, demo) {
    const { buyer_name, buyer_email, date_time, timezone, property_address, notes } = functionCall.parameters || {};

    if (!buyer_name || !buyer_email || !date_time) {
        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: "I need the buyer's full name, email address, and preferred date and time to book the tour. Please ask for any missing details."
            }]
        });
    }

    const tourNotes = `Property Tour${property_address ? ` — ${property_address}` : ''}${notes ? `. ${notes}` : ''}`;

    const { booked: result, failure } = await bookWithLimits(
        { caller_name: buyer_name, caller_email: buyer_email, date_time, notes: tourNotes },
        { callId, demo, timezone },
    );
    if (failure) {
        return res.status(200).json({ results: [{ toolCallId: functionCall.id, result: failure }] });
    }

    {
        try {
            await storeLeadData(callId, { buyer_name, buyer_email, date_time, property_address, notes: tourNotes, call_id: callId });
        } catch (redisErr) {
            console.error('[Redis] Failed to store tour booking:', redisErr.message);
        }
        try {
            await saveBooking({ call_id: callId, caller_name: buyer_name, caller_email: buyer_email, date_time, notes: tourNotes });
        } catch (dbErr) {
            console.error('[DB] Failed to save tour booking:', dbErr.message);
        }

        return res.status(200).json({
            results: [{
                toolCallId: functionCall.id,
                result: `The property tour is booked for ${result.friendlyTime}${zoneLabel(date_time, timezone)}. A calendar invite has been sent to ${buyer_email}. Tell them the date, time and time zone, and to check their email.`
            }]
        });
    }
}

// --- End of Call Report ---
async function handleEndOfCallReport(message, res) {
    const callId = message.call?.id || 'unknown';
    const transcript = message.transcript || 'No transcript available';
    const summary = message.summary || '';
    const duration = message.endedReason || 'unknown';

    console.log(`[Vapi] Call ended (${callId}). Reason: ${duration}`);
    console.log(`[Vapi] Transcript:\n${transcript}`);

    if (summary) {
        console.log(`[Vapi] Summary: ${summary}`);
    }

    try {
        const leadData = await getLeadData(callId);
        if (leadData) {
            console.log(`[Vapi] Final lead data for call ${callId}:`, {
                ...leadData,
                transcript,
                summary,
                ended_reason: duration,
            });
            try {
                await updateLeadWithCallData(callId, { transcript, summary, ended_reason: duration });
            } catch (dbErr) {
                console.error('[DB] Failed to update lead with call data:', dbErr.message);
            }
            await deleteLeadData(callId);
        }
    } catch (redisError) {
        console.error('[Redis] Failed to retrieve/clear lead data:', redisError.message);
    }

    return res.status(200).send('Report received');
}

module.exports = router;
