---
name: feature-team
description: Runs one larger feature through the CushLabs voice agent specialist team (acceptance criteria, specialist review of the plan, implementation, independent verification, corrections, one delivery report). Start it when Robert asks for the team in his own words, or types /feature-team. Never start it on the session's own judgment, and never for everyday prompts.
when_to_use: Robert says something like "run this through the team", "use the feature team", "use the specialists" or "have the agents check it". A task that would merely benefit does not count; he has to ask. If he names one or two specialists, run just those, with the same independence rule.
argument-hint: [the business objective, in plain words]
---

# Feature team

Robert has asked for this piece of work to go through the specialist team. The objective, in his words:

**$ARGUMENTS**

If nothing appears above, the objective is what he just described in conversation. Restate it in one sentence before you start, so he can correct it.

You are the orchestrator and the developer: you write the code. The specialists are the subagents in `.claude/agents/`, all on Fable. The people who judge the work are not the one who built it, and they judge it without hearing the builder's case. Everything below protects that.

Robert pays for every agent. Size the team to the work.

## The specialists

| Agent                      | Question it answers                                           | Relevant when the change touches                                              |
| -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `project-manager`          | Are we building the right thing?                              | Always, first                                                                 |
| `solution-architect`       | Are we building it the right way?                             | Structure, a dependency, a route, a table, anything cross-cutting             |
| `security-specialist`      | Are callers, clients and the business protected?              | The webhook, an endpoint, stored data, headers, client settings, a credential |
| `ux-designer`              | Will the person get what they came for?                       | Anything a person sees or does                                                |
| `mobile-specialist`        | Does it work in one hand on a phone?                          | A page people open on a phone                                                 |
| `accessibility-specialist` | Can everyone use it?                                          | Interface, audio, a live conversation                                         |
| `marketing-specialist`     | Would the right person believe it and act?                    | Page copy, an offer, a sample recording                                       |
| `language-specialist`      | Is the English right and the Spanish Mexican?                 | Anything read or heard                                                        |
| `conversation-specialist`  | Does the receptionist tell the truth and help?                | A prompt, a tool, an answer our server gives an assistant                     |
| `integrations-specialist`  | What if the outside service is slow, late, repeated or wrong? | Vapi, Google, Resend, Neon, Upstash, the booking Worker, Cloudflare           |
| `qa-engineer`              | What happens when things go wrong?                            | Always, after implementation                                                  |
| `code-auditor`             | What did the developer overlook?                              | Always, after implementation                                                  |

## 1. Scope

Read enough code to know what the objective touches. Tell Robert in a few lines: whether it is big enough for the team (a few lines of change is not), which specialists you will use, why the others are left out, and about how many agent runs. If the objective is too vague to scope, ask one question and stop.

## 2. Acceptance criteria

Give `project-manager` the objective and the current commit. Show Robert the criteria. Ask him only what changes the build, with a recommended answer; otherwise proceed on the recommendation and say so.

The criteria are then fixed. If one turns out to be wrong, change it openly and say why. Never let it drift to match what was built.

## 3. Plan review

Write the plan: what changes, in which files, in what order, how it will be checked. Send it with the criteria to the relevant design-side specialists, all in one message. Each reviews only its own concern. Fold in the findings. When two disagree, or you disagree with one, record both positions and take the more cautious path unless it defeats the objective.

## 4. Implementation

Build it under this repository's ordinary rules: one branch from the latest `main`, tests for what broke, `pnpm test` green, and a look at the changed pages at 390 and 1440 px with `node scripts/preview.js`. Commit. Do not merge.

## 5. Independent verification

**Freeze first.** Commit everything, confirm a clean tree, record the commit. Until the last verifier reports, change nothing in the repository.

**One server, started by you** with `node scripts/preview.js`, its address in every brief. One scratch directory each, outside the repository.

Start fresh agents, never the ones from stage 3: always `qa-engineer` and `code-auditor`, plus each specialist whose concern the change touches, in one message. The brief contains exactly this:

- the objective, in Robert's words
- the numbered acceptance criteria
- the branch, the candidate commit and its base
- the server's address, and that they must not start, build or stop anything
- their scratch directory
- for a specialist, the one concern they review

**It must not contain** what you built, how it works, why, what you tested, what passed, or what you are unsure about. A verifier handed the author's reasoning tends to return it confirmed.

## 6. Accepted?

A rule, not a judgment. **Accepted** only when every criterion has a PASS with a verifier's evidence and no blocking finding is open. NOT TESTED is not a pass: if it can only be checked live, carry it into the report as a named check.

Reproduce a finding before fixing it. You may not dismiss a blocking finding on your own: show the evidence, or give Robert both positions. Fix blocking ones and cheap "should fix" ones, commit, and verify again with fresh agents, only those whose area changed plus `qa-engineer`, who are told nothing about the last round. Three rounds at most; then stop and report.

## 7. Delivery report

One report, written so Robert can act without having followed any of it:

1. **What he has to decide or do**, first, with full links and exact steps.
2. **The criteria table:** PASS, FAIL or NOT TESTED, whose evidence, at which commit.
3. **What was built**, in plain words.
4. **What the team found** and what was done about each, including disagreements.
5. **What nobody checked.**
6. **Cost:** which specialists, how many runs, how many rounds.
7. **Confidence** that it is safe to release, as a percentage, with the specific uncertainty.

## Releasing

Merging to `main` only builds the image. The live site changes when the container is deployed (see `AGENTS.md`), and an assistant changes when `scripts/sync-assistants.js` runs in it. Each is Robert's call unless he has already given it. After a release, run every check carried over from stage 6.

## Ground rules

- Only you edit files. Tell Robert in one line when each stage starts.
- Relay findings faithfully, including inconvenient ones. He does not see the reports.
- No specialist makes a real call or booking, messages a customer, writes to production, spends money or shows a credential. If a criterion needs one, arrange it yourself and say so.
- A new or edited agent file may need a new session before it can be started by name. Until then, start a general agent on Fable that reads the specialist's file first, and say that you did.
