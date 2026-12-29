# Outbound Aura by text and email

Aura follows up leads by text and email, using the same sales brain as her phone calls: the same per-lead
authority, the same pricing tools on the server, the same calendar check, the same booking link and Stripe flow.
Phone calls are unchanged.

## What happens when a Bark lead comes in

1. You press Contact on Bark. The Desk reads Bark's emails and adds the lead to the booking app (as before).
2. The booking app hands the lead to Aura straight away:

| Lead | What Aura does | Prices she may give |
|---|---|---|
| Birthday, bachelor or bachelorette party in the Austin area | Texts them at once (emails if Bark gave no phone) | Signature $1,500 (60 min). If they push back: Deluxe $1,000 (45 min), then the 30-minute $750 only for a real budget concern. No discounts. |
| Wedding, anniversary, reunion, other private party, or anywhere outside Austin | Texts them at once, gathers the details | None. She says you will send a personal quote and flags it to you. |
| Corporate (company, office, conference, gala, school, church, charity...) or an event type she cannot tell | Writes the first message as a DRAFT and pushes it to you | None. |

These are the prices inbound Aura already uses on her own (lib/aura-policy.js). Nothing new was invented.

3. A first text goes only between 9am and 9pm Austin time (Sunday from noon). A lead added at 11pm is answered at
   9am. First texts carry no STOP footer (Shine: it reads as a robo text); STOP and plain-language opt-outs are still honoured, by every sender (lib/opt-out.js, 2026-12-28).
4. The conversation shows on the lead in the booking app, like any other message. Aura's messages are marked as hers.

## Who writes what

- **Aura** writes as Shine's business. If asked whether Shine himself is writing, or whether this is a bot, she
  says honestly that she is Aura, Shine's assistant, and that Shine reads the conversation.
- **You** can write at any time, from the app or by texting from your phone as you do now. As soon as you write,
  Aura steps back (no replies, no follow-ups) and tells you when they answer. Press **Resume Aura** to hand it
  back; she reads what you wrote first.

## What is checked before anything is sent

Every message Aura writes is checked by code (not by the A.I.) before it goes:

- every price must be one the server already offered or approved (plus its 50% deposit); never the minimum
- no "lowest", "best I can do" or similar
- links only to the booking link the server created, or texasmentalist.com
- never "you're booked" before the deposit is paid
- never denies being an assistant; never asks for card details by text or email
- no made-up reason for why Shine is not writing
- no long dashes; length limits (text 480 characters, email 2,200)

A message that fails is rewritten once. If it still fails, it is held as a draft for you, with the reason.

## Stopping and opting out

- STOP, UNSUBSCRIBE and similar keywords: the number is blocked at once; Aura does not answer (the carrier confirms).
- "Please stop texting me", "don't email me again": one short confirmation, then nothing on any channel.
- Bounced emails, spam complaints and Twilio's STOP errors also block the contact.
- Out-of-office replies, automatic acknowledgments and Bark/GigSalad notices are logged and never answered.

## Follow-ups

One follow-up after 24 hours of silence, another after 72 hours, then she stops. Never if they replied, opted out,
declined, booked, have an open booking link (that has its own reminders), if you took over, or if the event date
has passed. Each follow-up is written from the actual conversation.

## Settings (Outbound settings in the app)

| Setting | Default | Meaning |
|---|---|---|
| Text sending | Off | Off / Test numbers only / Live |
| Email sending | Off | Off / Test addresses only / Live |
| Reply to new Bark leads automatically | On | Needs text or email sending to be on |
| Default approval | Approve the first message | Every message / first message / only exceptions / fully automatic. New Bark leads: private = automatic, corporate = first message |
| Follow-up hours | 24, 72 | |
| Messages per lead per day | 8 | |
| Email signature | Shine / Shine the Mentalist / (737) 271-5308 / www.texasmentalist.com | |
| Postal address | empty | Added to the foot of Aura's emails if set (US anti-spam law asks commercial email to carry one) |

## Turning it on (in this order)

1. Run `migrations/2026-12-29-outbound-messaging.sql` in the Supabase SQL editor (MyCRM). It only adds.
2. Deploy (merge `aura-messaging` to main).
3. In Resend, add the events `email.bounced`, `email.complained` and `email.delivered` to the existing webhook
   (the one pointing at /api/email-reply).
4. Set Text sending and Email sending to **Test**, add your own number and email as test contacts, and try it.
5. Set them to **Live**.

Rollback: set both to Off (instant, nothing else changes). Code: `git revert` the merge and redeploy.

## Tests

- `node test/messaging/messaging.test.mjs`: rules, text, email and cross-channel (49 checks)
- `node test/messaging/bark-auto.test.mjs`: the new Bark lead hook (13 checks)
- `node test/messaging/simulate-text.mjs <1-52>`: simulated conversations with Claude playing both sides;
  transcripts in `docs/messaging-simulations/`

All run in the isolated fake world: nothing real is texted, emailed, charged or booked.


## One flow for every source (2026-12-28 audit)

- Website form leads (direct form and the Wix email backup) get the same automatic first reply as Bark leads
  (autoFromLead with origin 'website'): private and priced answered at once, Shine-priced answered with no figures,
  corporate (a company named) or unclear held as a draft.
- One opt-out list: lib/opt-out.js. Every sender checks it (inbound text and email replies, the Replies queue, the
  app's compose, phone follow-ups, Aura). Every opt-out writes outbound_suppression and clients.followup_optout.
- Automatic messages carry sent_by ('aura_voice' for the phone line's texts, 'system' for show reminders), so they no
  longer count as Shine taking over an Aura conversation.
- Phone follow-ups skip anyone Aura is already following up, and keep Aura's hours (Sunday from noon).
- One price brief for every writer outside Aura's engine: PRICE_BRIEF in lib/aura-policy.js.
- Identity (Shine 2026-12-28: "I want it be Shine. Not as someone else on my behalf."): Aura's texts and emails are
  written as Shine in the first person ("Hi Dana! Shine here."), never "Shine the Mentalist's team". If a customer
  sincerely asks whether it is a bot or really Shine typing, she never denies it (the denies_ai check stays). The
  phone voice is still Aura, introduced as Shine's A.I. assistant.
- Research looks the person up again (social media) to identify them; price position still comes from the event
  facts only, never from personal characteristics.
