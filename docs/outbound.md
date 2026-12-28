# Outbound Aura 1.0: technical notes

Delegated sales for single leads Shine assigns (Bark, GigSalad, referrals, other). Separate from inbound Aura in
every place that matters: its own Retell agent, prompt, tools, tables, steps and analytics.

## Shape

```
ShineBooking app (Outbound Sales)  --token-->  /api/voice?step=ob-*   (lib/outbound-server.js)
                                                 | ob-action call: callGate -> outbound_calls row (one live per assignment)
                                                 v
Twilio REST call from the business number --answer--> ob-answer (Twilio signature + per-call HMAC leg token)
   machine -> voicemail only if allowed, no price          | human
                                                 v
               Retell register-phone-call (agent = RETELL_OUTBOUND_AGENT, direction outbound,
               metadata {line: outbound, assignment_id, call_row}) -> <Dial><Sip>call_id@sip.retellai.com
                                                 |
Aura's tools -> ob-fn: get-call must show the OUTBOUND agent, line outbound, live, the call row we placed,
                and the assignment's own number; then lib/outbound.js decides
Retell call_analyzed -> ob-done (re-read from Retell, claimed once, quality checks, summary event)
Hourly ob-cron: expiry, paid quotes -> confirmed + welcome task, scheduled calls (only when enabled)
```

## Files

- `lib/outbound.js`: pure rules. Settings, assignment cleaning, authority diff, consent, call gate, negotiation
  (`onBudget`, `offerCheck`, `onPropose`, `onReaction`), `quoteCheck`, economics and strategic value, greetings and
  delegation context (personal touch), welcome and consent-request drafts, outbound funnel stage, post-call summary,
  deterministic quality checks (`checkOutboundCall`).
- `lib/outbound-prompt.js`: the outbound prompt, tools, analysis fields, `callVariables` (everything the model gets
  per call; never the minimum or ladder), `noPrices` (strips figures from Shine's notes before Aura sees them).
- `lib/outbound-server.js`: every network step and the router `handleOutbound`.
- `lib/outbound-parse.js`: plain English -> proposed assignment (deterministic; Claude only fills descriptive text).
- `lib/quotes.js`: `createAssignmentQuote` (new); `publicView` shows label/inclusions for outbound quotes.
- `pricing.html`: one-card view for `page: custom` (only for a server quote).
- `api/voice.js`: `ob-` router; outbound quotes excluded from inbound analytics; inbound hand-off note.
- `migrations/2026-12-28-outbound.sql`; `scripts/retell-outbound-agent.mjs`; `vercel.json` cron `ob-cron`.
- Tests: `test/outbound/outbound.test.mjs` (55), `test/outbound/simulate.mjs` (12 conversations),
  `test/concurrency/outbound.sh` (real Postgres).

## Invariants (each has a test)

1. No call unless: outbound enabled, live calls on or a test number, 10-digit phone, written A.I.-call consent with
   evidence (or Shine's own test number), not suppressed, not paused/closed/expired, inside the calling window
   (clipped to 9am-9pm, Sunday noon-9pm, Central), attempts left, 4h since the last attempt, no live call, pricing
   set, date not taken (unless alternatives are allowed).
2. The model never has the minimum or the ladder. A price is offered only after `propose_price` approves it: never
   above opening, never below minimum, never before pushback, one approved step at a time (budget matched only once
   every step above it was offered), never back up.
3. Only an `accepted` reaction at the price on the table sets `agreed_price`. A booking link uses that server value
   only, re-checked against the assignment (range, expiry, booking authority, date free, start time, area, phone).
4. One open link per assignment (unique index); `created_by='outbound'`, `sms_consent=false` so inbound follow-ups
   never act on it; `assignment_id` and `authority_version` stored on the quote.
5. Authority changes need the app's confirmation (and Face ID in the app), bump `authority_version`, are logged with
   before/after, and never touch an issued quote.
6. Opt-out (tool or call analysis) suppresses the number across all assignments at once.
7. Inbound agent tools refuse outbound calls and vice versa (agent id + metadata.line checks).

## Switches

- `OUTBOUND_DISABLED=1` (Vercel env): every outbound call refused at once.
- `RETELL_OUTBOUND_AGENT` unset: same.
- `app_settings.outbound_settings.enabled` / `live_calls`: both false by default; set in the app.

## Costs

No new service. Uses the existing Twilio number (per-minute calls, plus answering-machine detection at a small
per-call Twilio charge), the existing Retell account (per-minute, like inbound) and the existing Anthropic key for
optional parsing (Claude Haiku, a fraction of a cent per assignment).
