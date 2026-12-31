# Delivering the voice agent to a client

Discussed 2026-12-30. The foundation below is built and tested offline. It has not run against a real
client's calendar, and telephone answering is not built.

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

- Confirmation by text or WhatsApp to the number they call from. A client booking no longer needs an
  email address, but without one the caller gets only the spoken confirmation.
- A number per client, with its monthly and per-minute cost. Requirements for a Mexican number have
  not been checked.

## Built: each client's own settings

Each client is one row of settings: calendar, time zone, hours, visit length, services, areas,
languages, who is told, who gets urgent calls, and limits. `services/businesses.js` lists and checks
them. A call that does not match exactly one switched-on client is refused, and nothing is booked.
The demos keep their own fixed settings.

Adding a client:

1. The client shares their Google calendar with the CushLabs booking account ("make changes to events").
2. Put one to three of the client's email addresses in `alertEmails`. Send one test and have the client
   confirm it is in their inbox and not in spam. All alerts, the contact page and the demos share the
   Resend account's 100 emails a day.
3. Print a blank settings file, fill it in, and check it:

   ```powershell
   node scripts/business.js example
   ```

   ```powershell
   node scripts/business.js check clients/REPLACE-ME.json
   ```

4. Save it switched off with `save`, then `on` when testing is finished.

Keep these files in `clients/`. Git ignores it, because this repository is public.

## Built: nothing gets lost

- Every booking, cancellation and lead is written down before anything is sent to Google.
- Storing it, alerting someone and booking it are reported separately. The assistant only claims what
  happened.
- If Google does not answer, the assistant says so. A few minutes later the system looks for that exact
  event and tells the business what it found.
- If a caller changes the time and the old event cannot be deleted, the caller is told and it is retried.
- Every finished call is recorded, even when nothing was asked.

To see what is still open:

```bash
ssh deploy@178.156.192.117 'docker exec voice-agent node scripts/recover.js'
```

## Not built

- **The client assistant's own wording.** The settings exist; the script that turns them into a voice
  assistant needs paid test calls.
- **Phone:** numbers, forwarding, live transfer to a person, and refusing calls over the allowance.
- **Outlook and booking software.** Added when a client needs one. Expect Microsoft to need the
  client's IT admin for an unverified publisher.
- **More than one copy of the server.** Two callers choosing one time are kept apart inside a single
  process, which is how it runs today.

How clients should share or split Vapi accounts: `docs/VAPI-ACCOUNTS.md`.

## To ask a first client

- What do they book in: Google Calendar, Outlook or booking software?
- Website button, phone, or both?
- For phone: who is their carrier or phone system, and do callers expect a Mexican or US number?

## Which email service sends client alerts

Resend, since 2026-12-31 (`services/email.js`), from `info@cushlabs.ai`. It replaced Formspree, whose
free plan emails 50 messages a month and reports neither spam nor going over the limit.

- **Free plan:** 3,000 a month and 100 a day. Past that it refuses with an error, and we report every
  refusal to Sentry.
- **The remaining risk is spam filtering.** In August 2026 mail from `robert@cushlabs.ai` sent through
  Brevo landed in spam at Yahoo and at an unrelated Gmail. The client portal's
  `docs/EMAIL-DELIVERABILITY.md` blames the domain's low volume. Accepted by Resend does not mean it
  reached the inbox, so test each client's address before going live.

An email that does not arrive never loses a request: it stays in the record, and
`node scripts/recover.js` lists it if the alert was refused.
