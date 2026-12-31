# Delivering the voice agent to a client

Discussed 2026-12-30. Nothing here is built unless it says so. Build the client parts when a first
client is named, or earlier to show a prospect their own calendar.

## One product, two front doors

The assistant, the booking logic and the server are the same. Only how the call arrives differs.

|                        | Website button              | Phone                         |
| ---------------------- | --------------------------- | ----------------------------- |
| How the caller arrives | Clicks on the client's site | Dials the client's own number |
| Typed email box        | Yes                         | No screen                     |
| Caller's number known  | No                          | Usually                       |
| State                  | Running for the demos       | Not built for clients         |

## Phone: answering when the client is busy

The client keeps their number. Their phone company forwards unanswered and busy calls to a second
number connected to their assistant (conditional call forwarding). We do not build the forwarding.

1. Give the client a number connected to their assistant.
2. They turn on "forward when unanswered" and "forward when busy" to it.
3. Their phone rings as usual; the assistant answers only if nobody does.

The delay is usually set in seconds (3 rings is roughly 15 to 20). Codes, settings and fees vary by
carrier and phone system, so check the client's before promising it.

Still to build for phone callers:

- Confirmation by text or WhatsApp to the number they call from, with email optional. Booking
  currently requires an email address.
- A number per client, with its monthly and per-minute cost. Requirements for a Mexican number have
  not been checked.

## Calendars

Today every assistant books onto one CushLabs calendar, with one time zone, one set of hours, one
visit length and one event title.

1. A settings record per client: assistant, calendar, time zone, hours, visit length, event title,
   who is notified.
2. Google first: the client shares their calendar with one CushLabs booking account ("make changes
   to events"). No sign-in flow and no per-client keys.
3. Refuse to book when the call's client cannot be identified. Ships with step 1.
4. Microsoft or booking-software adapters only when a client needs one. Expect Microsoft to need the
   client's IT admin for an unverified publisher.

## To ask a first client

- What do they book in: Google Calendar, Outlook or booking software?
- Website button, phone, or both?
- For phone: who is their carrier or phone system, and do callers expect a Mexican or US number?
