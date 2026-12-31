# One Vapi account per client, or one for everybody?

Written 2026-12-30. Prices and rules were read from Vapi's pages that day; the sources are at the end.
No account was created or changed.

## Recommendation

**Two Vapi accounts: one for the demos, one for all paying clients. Each client's limits are kept by
our own application.** Confidence 80%. The other 20% is which of Vapi's two billing systems this
account is on, because their documents describe them differently.

This replaces the earlier suggestion of one account per client.

## Why not Vapi's own "organizations"

They look like the answer and are not. Vapi says organizations under one subscription share one credit
balance and one pool of call lines. A second documentation page says each organization has its own
subscription. Which one applies here can be read on the billing page of the dashboard. No reseller or
subaccount product was found.

## The four options

|                              | Account per client                      | Demo + clients (recommended)              | One account for everything | Organizations in one account       |
| ---------------------------- | --------------------------------------- | ----------------------------------------- | -------------------------- | ---------------------------------- |
| Can a demo stop a client?    | No                                      | No                                        | Yes                        | Yes, shared balance                |
| Can a client stop a client?  | No                                      | Yes, if the balance or call lines run out | Yes                        | Yes                                |
| Fixed monthly cost           | $0 base each                            | $0 base each                              | $0 base                    | $20 for each one beyond the plan's |
| Balances and cards to manage | One per client                          | 2                                         | 1                          | 1                                  |
| Code change needed           | Keys and webhook secret for each client | A second set of keys for the demos        | None                       | Keys for each organization         |

Talk time costs the same in every option. The test calls on 2026-12-30 came to roughly 11 to 12 cents
a minute, before any phone line charges.

## At 10, 25, 50 and 100 clients

Assumes 400 minutes a month each, all inside about 200 office hours.

| Clients | Balances: per client / recommended | Extra organizations, if used | Minutes a month | Average calls at once |
| ------- | ---------------------------------- | ---------------------------- | --------------- | --------------------- |
| 10      | 10 / 2                             | about $160 a month           | 4,000           | 0.3                   |
| 25      | 25 / 2                             | about $460 a month           | 10,000          | 0.8                   |
| 50      | 50 / 2                             | about $960 a month           | 20,000          | 1.7                   |
| 100     | 100 / 2                            | about $1,960 a month         | 40,000          | 3.3                   |

The average hides the real risk. Roofers in one city all get calls after the same storm. The
pay-as-you-go plan lists 4 lines, and extra lines are $10 a month each, so lines should be bought
for the busy hour, not the average.

## What clients would still share

Two accounts keep the demos away from clients. They do not keep clients away from each other.

| Shared by every client       | What happens                                                    | Control                                                                                     | Today                                     |
| ---------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Credit balance               | At zero, no client's phone is answered                          | Low-balance alert, and a refill rule Robert approves                                        | Not set up. Needed before the first client |
| Call lines (4 on this plan)  | A fifth call at the same moment is not answered by the assistant | Count the busiest hour, buy lines at $10 a month, send overflow to the client's own number | Not set up. Needed before the first client |
| One client's heavy month     | It spends the shared balance faster                             | Minutes counted per client, two alerts                                                      | Built. It alerts, it does not refuse       |
| Vapi itself                  | No client's phone is answered                                   | Forwarding set at the client's phone company, not in Vapi                                   | Telephone phase                           |
| The account's keys           | Whoever holds them can reach every client's calls               | Keep them only on the server, and replace them if exposed                                   | Same practice as the demos                |

No new account and no automatic payment has been set up or approved.

## If the credit runs out

With automatic refill off, Vapi freezes the subscription and no new call can start. For the demos that
is the right spending limit. For clients it means unanswered phones, so the client account needs
automatic refill, a low-balance alert, and somewhere for calls to go when Vapi does not answer.

## If something goes down

- **Our application:** Vapi still answers, but cannot check a calendar or save anything. The assistant
  has to give the client's fallback number. That wording belongs in the telephone phase.
- **Vapi:** no option above helps. Only the client's own phone company can send the call elsewhere.

## What our application does and does not limit

- Bookings per day and per caller are counted for each client separately.
- Minutes are counted per client, with one alert at the warning level and one at the allowance.
- **It does not refuse calls over the allowance.** Vapi answers before asking us. Its
  `assistant-request` message would let us decide first, but we must reply within 7.5 seconds, and if
  our server is down the call fails. That trade is a decision for the telephone phase.

## Sources

- https://vapi.ai/pricing
- https://docs.vapi.ai/billing/pricing-and-success-packages.md
- https://docs.vapi.ai/billing/manage-organizations-and-capacity.md
- https://docs.vapi.ai/billing/manage-billing-and-credits.md
- https://docs.vapi.ai/server-url/events.md
