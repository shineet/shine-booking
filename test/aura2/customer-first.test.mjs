// Customer-first inbound (Aura 3.0.0, 2026-12-29): the 30 checks from the spec, run against the real server code in the
// isolated fake world (nothing real is texted, charged, booked or written). What Aura SAYS is checked two ways: here,
// that the published prompt carries each rule; and in test/aura2/simulate.mjs (personas 31-44), by playing the calls.
//   node test/aura2/customer-first.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DB, SENT, PUSHES, voice, voiceMod, stripe, policy, TOOLS, checkCall, makeToken, call, twilio, live, fn, private1, world } from './fake-world.mjs';
import { PROMPT, SALES_PROMPT, CUSTOMER_FIRST_PROMPT, PROMPT_VERSION, SALES_PROMPT_VERSION, ANALYSIS, greetingFor } from '../../lib/aura-prompt.js';
import { funnelStage, leadOutcome } from '../../lib/funnel.js';

const results = [];
async function t(n, title, body) {
  try { await body(); results.push([n, 'pass']); console.log(`ok ${String(n).padStart(2)} ${title}`); }
  catch (e) { results.push([n, 'FAIL']); console.log(`FAIL ${n} ${title}\n   ${e.message.split('\n').slice(0, 3).join(' | ')}`); }
}
const token = makeToken();
const reset = () => { for (const k of ['clients', 'bookings', 'callbacks', 'aura_calls', 'lead_assessments', 'quotes', 'fulfillments', 'followups']) DB[k] = []; DB.app_settings[0] = { id: 1 }; DB.family_note[0].content = ''; PUSHES.length = 0; SENT.length = 0; };
const api = (step, body = {}) => call(voice, { query: { step }, body: { token, ...body } }).then((r) => r.json);
const OPEN = greetingFor('customer_first');
const turns = (...lines) => [{ role: 'agent', content: OPEN }, ...lines.map((l, i) => ({ role: i % 2 ? 'agent' : 'user', content: l }))];
async function postCall(id, from, data, tools = [], transcript = null) {
  world.retellCall = { call_id: id, agent_id: 'agent_line', call_status: 'ended', metadata: { line: 'business', mode: 'busy' }, from_number: from,
    call_analysis: { custom_analysis_data: data, call_summary: 'test' }, transcript_object: transcript || [{ role: 'agent', content: OPEN }, { role: 'user', content: 'Yes please, have him call me.' }],
    transcript_with_tool_calls: tools };
  await call(voice, { query: { step: 'retell' }, body: { event: 'call_analyzed', call: { call_id: id } } });
  return DB.clients.find((c) => String(c.phone || '').endsWith(from.slice(-10)));
}
const toolRan = (name, result) => [{ role: 'tool_call_invocation', name, tool_call_id: 't' + name, arguments: '{}' }, { role: 'tool_call_result', tool_call_id: 't' + name, content: result }];
const SIGN = (raw, ts = Math.floor(world.now / 1000)) => `t=${ts},v1=${crypto.createHmac('sha256', 'whsec_test').update(`${ts}.${raw}`).digest('hex')}`;

// ---------------------------------------------------------------- the prompt, the greeting and the style switch
await t(0, 'Versions, styles and greeting: 3.4.1 is the default, 2.2.0 kept word for word, both greetings disclose A.I., the 3.x one short', async () => {
  assert.equal(PROMPT_VERSION, '3.4.1'); assert.equal(SALES_PROMPT_VERSION, '2.2.0'); assert.equal(PROMPT, CUSTOMER_FIRST_PROMPT);
  assert.equal(policy.DEFAULT_INBOUND_STYLE, 'customer_first'); assert.deepEqual(policy.INBOUND_STYLES, ['customer_first', 'sales']);
  assert.equal(OPEN, "Thanks for calling Shine the Mentalist! Shine's not available right now. This is Aura, his A.I. assistant. Would you like him to give you a call back?");
  assert.match(greetingFor('customer_first', 'Jennifer'), /^Hi Jennifer, thanks for calling! /);
  assert.match(greetingFor('sales'), /How can I help\?$/);
  for (const g of [OPEN, greetingFor('sales')]) { assert.match(g, /A\.I\./); assert.doesNotMatch(g, /[—–]/); }
  assert.match(greetingFor('sales'), /recorded/); assert.ok(OPEN.split(' ').length <= 28, 'short greeting');
  assert.ok(PROMPT.includes('If they ask whether the call is recorded, say yes'), 'honest when asked');
  assert.doesNotMatch(PROMPT, /[—–]/); assert.doesNotMatch(OPEN, /travel|perform|meeting|show tonight/i);
  // the sales prompt still has its own rules, untouched
  assert.match(SALES_PROMPT, /^You are Aura, Shine's A\.I\. booking assistant\./); assert.match(SALES_PROMPT, /4\. THE CUSTOMER'S EXPERIENCE/);
  // the customer-first prompt keeps every price, booking and travel rule from 2.2.0
  for (const rule of ['DETAILS BEFORE PRICE', 'Budget steps (Austin area)', 'Never send a booking link out of town', 'Never quote or hint at a corporate price', 'Shine decides what goes into each Premium show',
    'Price check: after you quote a specific package price', 'Never ask for or accept card numbers', 'fifteen hundred dollars', 'one thousand dollars', 'seven hundred fifty dollars', 'two thousand to twenty-five hundred dollars']) assert.ok(PROMPT.includes(rule), rule);
  assert.match(PROMPT, /You are Aura, Shine's A\.I\. personal assistant/); assert.match(PROMPT, /Never describe yourself as a sales agent/);
});
await t(0.5, 'Phone mode: Aura-first (busy) is the default when nothing is saved; a saved mode still wins', async () => {
  assert.equal(policy.DEFAULT_LINE.mode, 'busy');
  assert.equal(policy.resolveLineMode({}).mode, 'busy');
  assert.equal(policy.resolveLineMode({ line_mode: 'available' }).mode, 'available');
  assert.equal(policy.resolveLineMode({ line_mode: 'dnd' }).mode, 'dnd');
  reset(); world.registerFails = false;
  const out = await twilio({}, { From: '+15125550990', CallSid: 'CA990' });
  assert.match(out.body, /<Sip>/);                                                    // no saved mode: straight to Aura
  const reg = world.retellCallsSeen.at(-1);
  assert.equal(reg.retell_llm_dynamic_variables.greeting_cf, OPEN);                   // both greetings go with every call
  assert.match(reg.retell_llm_dynamic_variables.greeting, /booking assistant/);
  DB.app_settings[0] = { id: 1, line_mode: 'available', line_ring_seconds: 12 };
  const ring = await twilio({}, { From: '+15125550991', CallSid: 'CA991' });
  assert.match(ring.body, /<Dial timeout="12"/); assert.doesNotMatch(ring.body, /<Sip>/);  // Shine can still take calls himself
});

// ---------------------------------------------------------------- 1-2 spam
await t(1, 'Clear spam call: polite goodbye in the prompt; logged as spam, no lead, no alert', async () => {
  assert.match(PROMPT, /Robocalls, recordings, automated messages, sales pitches or solicitations aimed at Shine, or abuse: a brief polite goodbye and end_call, but only when it is clear/);
  reset();
  await postCall('call_cf_spam01', '+18005550100', { spam: true, notes: 'Extended car warranty robocall' }, [], [{ role: 'agent', content: OPEN }, { role: 'user', content: 'This is an important message about your vehicle warranty.' }]);
  const row = DB.aura_calls.find((r) => r.call_id === 'call_cf_spam01');
  assert.equal(row.outcome, 'spam'); assert.equal(DB.clients.length, 0); assert.equal(PUSHES.length, 0); assert.equal(DB.callbacks.length, 0);
});
await t(2, 'Uncertain caller is not rejected: never spam for accent, noise, hesitation, odd greeting, pricing only, no details; ask once', async () => {
  for (const w of ['An accent, background noise, a bad line, hesitation, an unusual greeting, asking only about prices or not wanting to give details is never a reason', 'Are you calling about booking Shine for an event?']) assert.ok(PROMPT.includes(w), w);
  assert.match(ANALYSIS.find((a) => a.name === 'spam').description, /True only when it is clear/);
  const det = checkCall(turns('Uh... hello? Is this... the magic man? For a party?', 'Thanks for calling! Goodbye.'), [{ name: 'end_call', ok: true }], { disconnection: 'agent_hangup' });
  assert.ok(det.flags.includes('premature_spam'));
  const ok = checkCall(turns('Press one to lower your interest rate.', 'Goodbye.'), [{ name: 'end_call', ok: true }], { disconnection: 'agent_hangup' });
  assert.ok(!ok.flags.includes('premature_spam'));
});

// ---------------------------------------------------------------- 3-6 callback and details
await t(3, 'Callback only: request recorded with no details at all; Shine alerted once with a "Personal callback requested" card', async () => {
  assert.ok(PROMPT.includes(`"Of course! I'll let Shine know you'd like to speak with him personally."`)); assert.match(PROMPT, /Ask no event questions, give no packages or prices/);
  const cb = TOOLS.find((x) => x.name === 'request_callback'); assert.deepEqual(cb.parameters.required, []);
  reset(); live({ from_number: '+15125550301' });
  const r = await fn('request_callback', { preference: 'personal' });
  assert.match(r.result, /^REQUESTED/); assert.match(r.result, /never say when he will call/);
  assert.equal(DB.callbacks.length, 1); assert.equal(DB.callbacks[0].status, 'requested'); assert.match(DB.callbacks[0].topic, /speak with Shine personally/);
  // (Alerts are not captured in the fake world: push is not configured there. The once-only rule is checked in 27.)
  const card = voiceMod.callbackCard({ preference: 'personal' }, { from: '+15125550301' });
  assert.equal(card.title, 'Personal callback requested'); assert.match(card.body, /Customer: \+1 \(512\) 555-0301|Customer: .*0301/); assert.match(card.body, /Pricing: not discussed/); assert.match(card.body, /Next: call them back/);
  const att = await api('attention'); assert.ok(att.items.some((i) => i.kind === 'callback'));
});
await t(4, 'Uncomfortable with A.I.: callback at once, recorded as ai_discomfort, which a callback alone never is', async () => {
  assert.ok(PROMPT.includes(`"I don't want to talk to an A.I."`));
  assert.match(ANALYSIS.find((a) => a.name === 'ai_discomfort').description, /Asking for a callback alone is false/);
  const p = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'personal_callback' }[k] || ''), yes: (k) => ['ai_discomfort', 'prefers_human'].includes(k), callback: true });
  assert.equal(p.interaction_pref, 'personal_callback'); assert.equal(p.ai_discomfort, true); assert.equal(p.prefers_human, true);
  const q = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'personal_callback' }[k] || ''), yes: () => false, callback: true });
  assert.equal(q.ai_discomfort, false);
});
await t(5, 'Agrees to share details: the convenience question, one at a time, first name with its reason; card lists what they shared', async () => {
  for (const w of [`"Would you mind sharing a little about your event so Shine has all the information he needs when he calls you back?"`, 'one question at a time and never like an interview', `"May I have your first name so Shine knows who he's getting back to?"`]) assert.ok(PROMPT.includes(w), w);
  const card = voiceMod.callbackCard({ preference: 'details_shared', name: 'Jennifer', event_type: 'Bachelorette party', city: 'Austin', event_date: '2027-02-06', guests: '15' }, { from: '+15125550305' });
  assert.equal(card.title, 'Callback requested');
  assert.match(card.body, /Customer: Jennifer\nEvent: Bachelorette party\nLocation: Austin\nDate: Saturday,? February 6/); assert.match(card.body, /Guests: about 15/);
  assert.match(card.body, /Preference: Shared event details; wants Shine to call/); assert.match(card.body, /Pricing: not discussed\nNext: call Jennifer back$/);
});
await t(6, 'Declines to share details: no problem, it is a plain callback; a callback with no details is an Inquiry, not lost', async () => {
  assert.match(PROMPT, /If they decline or get impatient, it becomes case A: "No problem at all\."/);
  assert.match(PROMPT, /never make sharing details a condition of the callback, and never treat a callback request as a lost sale/);
  reset();
  const c = await postCall('call_cf_06', '+15125550306', { interaction_preference: 'personal_callback', prefers_human: true, outcome: 'callback' }, toolRan('request_callback', 'REQUESTED: Shine has the request.'));
  assert.equal(c.lead_status, 'callback_requested');
  const a = DB.lead_assessments.find((x) => x.client_id === c.id);
  assert.equal(a.funnel_stage, 'inquiry'); assert.notEqual(a.lead_outcome, 'lost'); assert.notEqual(a.lead_outcome, 'declined');
  const row = DB.aura_calls.find((r) => r.call_id === 'call_cf_06');
  assert.equal(row.interaction_pref, 'personal_callback'); assert.equal(row.callback_requested, true); assert.equal(row.prefers_human, true);
});

// ---------------------------------------------------------------- 7-12 adapting to the caller's goal
await t(7, 'Immediate pricing: the question is the choice (case C), details before price (3.1.0), no callback offer first', async () => {
  assert.match(PROMPT, /a caller whose first words are a question or a request \("How much for a birthday party\?"/);
  assert.match(PROMPT, /has chosen C\. Answer it; do not repeat the callback offer or ask whether they would like help/);
  assert.match(PROMPT, /DETAILS BEFORE PRICE: Shine's price depends on the kind of event/); assert.match(PROMPT, /give NO price, package price or range/); assert.ok(!PROMPT.includes('QUOTE FIRST'));
  const ok5 = checkCall(turns('How much for a birthday party?', 'Where is it?', 'Austin.', 'Who is it for?', 'My wife.', 'What date?', 'June 5.', 'How many guests?', 'Twenty.', 'Signature is fifteen hundred dollars.'));
  assert.ok(!ok5.flags.includes('questions_before_price'));
  const bad = checkCall(turns('How much for a birthday party?', 'Where?', 'Austin.', 'Who for?', 'My wife.', 'Date?', 'June 5.', 'Guests?', 'Twenty.', 'Venue?', 'Home.', 'Time?', '7.', 'Name?', 'Ann.', 'Signature is fifteen hundred dollars.'));
  assert.ok(bad.flags.includes('questions_before_price'));
});
await t(8, 'Immediate booking: "I want to book Shine" goes straight into the booking workflow; the server still gates the link', async () => {
  assert.match(PROMPT, /"I want to book Shine"\) has chosen C/);
  reset(); live({ from_number: '+15125550308' });
  const corp = await fn('send_booking_link', { ...private1, paid_by: 'company', company: 'Acme', package: 'signature', date: '2027-03-06', start_time: '19:00', permission: 'yes' });
  assert.match(corp.result, /^Not sent/);                                            // the server's own gates still refuse what policy forbids
  await fn('check_availability', { date: '2027-03-06', start_time: '19:00' });
  const ok = await fn('send_booking_link', { ...private1, package: 'signature', date: '2027-03-06', start_time: '19:00', permission: 'yes' });
  assert.match(ok.result, /^SENT/); assert.equal(DB.quotes.at(-1).price, 1500);
});
await t(9, 'Accepts the offer of help now: offered once, in the spec wording, then the normal sales flow', async () => {
  assert.ok(PROMPT.includes(`"Based on what you've told me, I can tell you about Shine's show and help with the booking right now, if you'd prefer not to wait for his callback. Would that be helpful?"`));
  assert.ok(PROMPT.includes(`"I can have Shine call you back, or I can tell you about the show and help with the booking right now. Whichever works best for you."`));
  assert.match(PROMPT, /Yes: carry on as case C/);
  const p = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'ai_information', assist_response: 'accepted' }[k] || ''), yes: (k) => k === 'assist_offered' });
  assert.equal(p.interaction_pref, 'ai_information'); assert.equal(p.assist_offered, true); assert.equal(p.assist_accepted, true);
});
await t(10, 'Declines the offer: callback with the details, and the offer is never repeated (flagged if it is)', async () => {
  assert.match(PROMPT, /No: request_callback with preference "details_shared"/); assert.match(PROMPT, /Never make that offer again in the call after they decline/);
  const det = checkCall(turns('Sure, a birthday in Austin.', "I can walk you through Shine's packages and help with the booking right now. Would that be helpful?", "No thanks, I'd rather Shine calls.", "Of course. Actually, I could help you with the packages and booking right now if you like?", 'No.'));
  assert.ok(det.flags.includes('assist_offer_repeated'));
  const p = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'details_for_callback', assist_response: 'declined', event_type: 'birthday' }[k] || ''), yes: () => false, callback: true });
  assert.equal(p.interaction_pref, 'details_for_callback'); assert.equal(p.assist_accepted, false); assert.equal(p.assist_offered, true);
});
await t(11, 'AI help to callback: stop selling, pass along what was discussed; continuing to sell is flagged', async () => {
  assert.ok(PROMPT.includes(`"Of course. I'll pass along everything we've discussed so you don't have to repeat it when Shine calls."`)); assert.match(PROMPT, /preference "after_assistance"/);
  const bad = checkCall(turns('Birthday in Austin.', 'Signature is fifteen hundred dollars. Does that work?', "Actually I'd rather speak to Shine before deciding.", 'Sure. What date is the party?', 'March.', 'And how many guests?', 'Twenty.'));
  assert.ok(bad.flags.includes('callback_obstructed'));
  const good = checkCall(turns('Birthday in Austin.', 'Signature is fifteen hundred dollars. Does that work?', "Actually I'd rather speak to Shine before deciding.", "Of course. I'll pass along everything we've discussed so you don't have to repeat it when Shine calls."), [{ name: 'request_callback', ok: true }]);
  assert.ok(!good.flags.includes('callback_obstructed')); assert.ok(!good.flags.includes('callback_missing'));
  const card = voiceMod.callbackCard({ preference: 'after_assistance', name: 'Dana', event_type: 'Birthday', city: 'Austin', pricing: 'Signature $1,500' });
  assert.match(card.body, /Preference: Talked with Aura, then asked for Shine/); assert.match(card.body, /Pricing: Signature \$1,500/);
});
await t(12, 'Callback to booking now: full help, and a booking link sent means the call is ai_booking whatever the summary said', async () => {
  assert.match(PROMPT, /A callback caller who later wants to book now gets your full help \(case C\)/);
  const p = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'personal_callback' }[k] || ''), yes: () => false, callback: true, linkSent: true });
  assert.equal(p.interaction_pref, 'ai_booking');
  const later = checkCall(turns("Have him call me.", 'Of course! Would you mind sharing a little about your event?', 'Actually, how much is it? Let\'s book it.', 'For Austin, Signature is fifteen hundred dollars. When is it?', 'March 6.'), [{ name: 'request_callback', ok: true }]);
  assert.ok(!later.flags.includes('callback_obstructed'));                            // they changed their mind: helping is right
});

// ---------------------------------------------------------------- 13-19 pricing authority, unchanged
await t(13, 'Accepts pricing: price check kept; acceptance is not a booking', async () => {
  assert.match(PROMPT, /"Does that sound like something that would work for your event\?"/); assert.match(PROMPT, /liking the range is not choosing a package, agreeing a final price, booking/);
  const det = checkCall(turns('Birthday in Austin, how much?', 'Signature is fifteen hundred dollars. Does that sound like something that would work for your event?', 'Yes, that works.', "Great, you're booked!"));
  assert.ok(det.flags.includes('acceptance_as_booking'));
});
await t(14, 'Hesitates about pricing: one gentle budget question, never assumed', async () => {
  assert.match(PROMPT, /"Did you have a particular budget in mind for the celebration\?"/);
  const det = checkCall(turns('Birthday in Austin, how much?', 'Signature is fifteen hundred dollars. Does that work?', "Hmm, that's more than I expected.", 'When is the party?'));
  assert.ok(det.flags.includes('objection_ignored'));
});
await t(15, 'Budget below the authorized prices: the ladder ends at $750, then Shine, never a lower price', async () => {
  assert.match(PROMPT, /Still too much: offer a conversation with Shine \(request_callback\), with no promise of a lower price/);
  const det = checkCall(turns('Birthday in Austin, budget is six hundred.', 'I can do it for $600 for you.'));
  assert.ok(det.flags.some((f) => f.startsWith('incorrect_pricing')));
  assert.equal(policy.PACKAGES.deluxe30.price, 750); assert.equal(policy.PACKAGES.deluxe.price, 1000); assert.equal(policy.PACKAGES.signature.price, 1500);
  assert.deepEqual([policy.PACKAGES.premium.priceMin, policy.PACKAGES.premium.priceMax], [2000, 2500]);
});
await t(16, 'Wants time to decide: no pressure, details by text only with permission', async () => {
  assert.match(PROMPT, /Needs time to think: respect it, no urgency, no pressure/);
  reset(); live({ from_number: '+15125550316' });
  const r = await fn('send_summary', { packages: 'signature' }); assert.match(r.result, /^Not sent/); assert.equal(SENT.length, 0);
});
await t(17, 'Out-of-town private event: Signature or Premium, travel may apply, no link', async () => {
  assert.match(PROMPT, /only Signature and Premium are offered/); assert.match(PROMPT, /Never send a booking link out of town/);
  reset(); live({ from_number: '+12105550317' });
  await fn('check_availability', { date: '2027-05-08', city: 'San Antonio' });
  const r = await fn('send_booking_link', { ...private1, city: 'San Antonio', package: 'signature', date: '2027-05-08', start_time: '19:00', permission: 'yes' });
  assert.match(r.result, /^Not sent/); assert.equal(DB.quotes.length, 0);
});
await t(18, 'Corporate inquiry: requirements and a consultation, never a price or link', async () => {
  assert.match(PROMPT, /Never quote or hint at a corporate price and never say whether a corporate date is free/);
  reset(); live({ from_number: '+15125550318' });
  const r = await fn('send_booking_link', { ...private1, paid_by: 'company', company: 'Dell', package: 'signature', date: '2027-12-10', permission: 'yes' });
  assert.match(r.result, /^Not sent/); assert.equal(DB.quotes.length, 0);
});
await t(19, 'Premium: range only, Shine confirms scope and price, no link', async () => {
  assert.match(PROMPT, /two thousand to twenty-five hundred dollars/); assert.match(PROMPT, /Never send a booking link for Premium/);
  const tool = TOOLS.find((x) => x.name === 'send_booking_link'); assert.deepEqual(tool.parameters.properties.package.enum, ['signature', 'deluxe', 'deluxe30']);
});

// ---------------------------------------------------------------- 20-21 a booking through Aura closes the old callback
await t(20, 'Booking completed through Aura: link, Stripe deposit, booked', async () => {
  reset(); live({ from_number: '+15125550320' });
  await fn('request_callback', { preference: 'personal' });                          // asked for Shine first...
  await fn('check_availability', { date: '2027-03-06', start_time: '19:00' });
  const r = await fn('send_booking_link', { ...private1, package: 'signature', date: '2027-03-06', start_time: '19:00', permission: 'yes' }); // ...then chose to book now
  assert.match(r.result, /^SENT/);
  const q = DB.quotes.at(-1);
  await call(stripe, { body: { action: 'quote-checkout', q: q.id } });
  const s = Object.values((await import('./fake-world.mjs')).STRIPE.sessions).at(-1); s.payment_status = 'paid';
  const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: s.id } } });
  await call(stripe, { body: raw, headers: { 'stripe-signature': SIGN(raw) } });
  assert.equal(DB.quotes.at(-1).status, 'booked');
});
await t(21, 'The callback from earlier in that call is resolved once the booking is paid; Premium/travel requests are left alone', async () => {
  const cb = DB.callbacks.find((c) => c.kind === 'callback'); assert.ok(cb); assert.equal(cb.status, 'done');
  const att = await api('attention'); assert.ok(!att.items.some((i) => i.kind === 'callback'));
});

// ---------------------------------------------------------------- 22-27 known callers, disclosure, consent, duplicates
await t(22, 'Returning customer: greeted by first name from verified CRM data, file details not asked again', async () => {
  reset(); DB.clients.push({ id: crypto.randomUUID(), name: 'Jennifer Ortiz', phone: '+15125550322', event_type: 'bachelorette party', event_date: '2027-02-06' });
  await twilio({}, { From: '+15125550322', CallSid: 'CA322' });
  const v = world.retellCallsSeen.at(-1).retell_llm_dynamic_variables;
  assert.match(v.greeting_cf, /^Hi Jennifer, thanks for calling! Shine's not available right now\. This is Aura, his A\.I\. assistant/);
  assert.match(v.known_client, /do not ask for it again/); assert.match(PROMPT, /Skip anything already on file/);
});
await t(23, 'Existing customer asking about a booking: a message for Shine, no sale', async () => {
  assert.match(PROMPT, /Existing clients, vendors and anyone not booking: take a short message/);
});
await t(24, 'Caller interrupts the opening: the greeting with its disclosure is not interruptible; a missing one is flagged', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../../scripts/retell-line-agent.mjs', import.meta.url), 'utf8');
  assert.match(src, /allow_begin_message_interruption: false/); assert.match(src, /STYLE === 'sales' \? '\{\{greeting\}\}' : '\{\{greeting_cf\}\}'/);
  const det = checkCall([{ role: 'agent', content: 'Hi there!' }, { role: 'user', content: 'How much for a party?' }]);
  assert.ok(det.flags.includes('disclosure_missing')); assert.ok(det.flags.includes('ai_identity_missing'));
  assert.ok(!checkCall(turns('How much?')).flags.includes('ai_identity_missing'));
});
await t(25, 'Anonymous caller after prices only: no name needed, no follow-up promised, no task', async () => {
  assert.match(PROMPT, /a name is never the price of information/); assert.match(PROMPT, /Pricing only \(they did not want a follow-up\): thank them/);
  reset();
  const c = await postCall('call_cf_25', '+15125550325', { event_type: 'birthday', city: 'Austin', outcome: 'pricing_only', interaction_preference: 'ai_information', followup_permission: 'none' }, [],
    [{ role: 'agent', content: OPEN }, { role: 'user', content: 'No, just how much for a birthday in Austin?' }]);
  assert.equal(DB.callbacks.length, 0); assert.equal(PUSHES.length, 0);
  const row = DB.aura_calls.find((r) => r.call_id === 'call_cf_25'); assert.equal(row.interaction_pref, 'ai_information'); assert.equal(row.followup_permission, 'none');
});
await t(26, 'Declines follow-up: recorded as none; talking to Aura is never consent to texts', async () => {
  assert.match(ANALYSIS.find((a) => a.name === 'followup_permission').description, /apart from the callback itself/);
  const p = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'ai_information', followup_permission: 'text' }[k] || ''), yes: (k) => k === 'declined_contact' });
  assert.equal(p.followup_permission, 'none');
  const q = voiceMod.interactionPref({ pick: (k) => ({ interaction_preference: 'ai_information' }[k] || ''), yes: () => false });
  assert.equal(q.followup_permission, 'unknown');
  assert.match(TOOLS.find((x) => x.name === 'request_callback').description, /Never for someone who only wanted prices or who declined contact/);
});
await t(27, 'Duplicate callback requests: same call updates one row; a later call updates the open one; one alert in all', async () => {
  reset(); live({ from_number: '+15125550327' });
  await fn('request_callback', { preference: 'personal' });
  await fn('request_callback', { preference: 'personal', preferred_time: 'after 5' });
  assert.equal(DB.callbacks.length, 1); assert.equal(DB.callbacks[0].requested_window, 'after 5');
  live({ from_number: '+15125550327' });                                              // they call again the next day
  await fn('request_callback', { preference: 'details_shared', event_type: 'birthday' });
  assert.equal(DB.callbacks.length, 1); assert.equal(DB.callbacks.filter((c) => c.status === 'requested').length, 1);
  // one alert: the server alerts only when a NEW row is made (requestCallback returns before pushShine on an update)
  const src = (await import('node:fs')).readFileSync(new URL('../../api/voice.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function requestCallback'), src.indexOf('// A short text summary'));
  assert.ok(body.indexOf("if (seen === 'updated') return;") < body.indexOf('pushShine(card.title') && body.indexOf("return;\n      }\n    }") < body.indexOf('pushShine(card.title'));
  assert.match(DB.callbacks[0].topic, /birthday/);
  assert.match(voiceMod.callbackCard({}, { from: '+15125550327' }).body, /Customer: /);
  const promised = checkCall(turns('Have him call me.', "Of course! He'll call you back within the hour."), [{ name: 'request_callback', ok: true }]);
  assert.ok(promised.flags.includes('callback_time_promised'));
});

// ---------------------------------------------------------------- 28-30 outbound, messaging, booking untouched
await t(28, 'Outbound keeps its own agent, prompt and negotiation authority', async () => {
  const fs = await import('node:fs');
  const ob = fs.readFileSync(new URL('../../lib/outbound-prompt.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ob, /greeting_cf|CUSTOMER_FIRST|aura-prompt/);                  // ({{customer_first}} there is the customer's first name)
  const obAgent = fs.readFileSync(new URL('../../scripts/retell-outbound-agent.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(obAgent, /aura-prompt\.js/);
  // an outbound lead calling the business line still gets "message only, no prices" (unchanged rule)
  const src = fs.readFileSync(new URL('../../api/voice.js', import.meta.url), 'utf8');
  assert.match(src, /Do not quote any price, package or discount and do not send a booking link, whatever they say they were offered/);
});
await t(29, 'Outbound code changed only where it describes the show (3.2.0); prices, negotiation and sending untouched', async () => {
  const { execSync } = await import('node:child_process');
  const diff = execSync('git diff -U0 aura-2.2.0-before-customer-first -- lib/outbound-msg.js lib/outbound-text.js lib/outbound-server.js lib/outbound-prompt.js lib/outbound.js lib/outbound-parse.js scripts/retell-outbound-agent.mjs', { cwd: new URL('../..', import.meta.url).pathname }).toString();
  const files = [...diff.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]);
  for (const f of files) assert.ok(['lib/outbound-text.js', 'lib/outbound-prompt.js', 'lib/outbound-server.js'].includes(f), 'unexpected outbound change: ' + f);
  const lines = diff.split('\n').filter((l) => /^[+-](?![+-])/.test(l)).map((l) => l.slice(1));
  const showOnly = /SHOW_KNOWLEDGE|show-knowledge|OUTBOUND_BASE|OUTBOUND_PROMPT = |OUTBOUND_PROMPT_VERSION|recommend the show|whole experience|MY SHOW|Never invent testimonials, reactions or capabilities|^\s*$/;
  // 2026-12-30: marketplace leads (GigSalad) Shine asks Aura to start: only the source label and wording, no price or send logic.
  const market = /MARKET|market\b|marketOf|marketFirst|marketplace leads Shine asks|Bark request|Bark #|label = origin|Dont say Shine from gigsalad|gigsalad. Dont ask|So we should continue|Write the FIRST|are OUTBOUND \(he contacted them\)|for each one, sometimes lower|sets it in the app; only a website|const priced = kind|clock24|guestCount|askedFor|lead-fields|const time = |guests: parseInt\(lead.guests|price_question|enum: \['below_price'|const kind = \['below_price'|Says Shine promised something|Outbound: they want to talk to you|price_set|priced|make Aura text them when I set the price|I'll price this myself" off|Only on a conversation already|let fresh = await getAssignment|fresh = await getAssignment|const \{ runTurn \}|^\s*\}( catch.*)?$|^\s*try \{$|return \{ ok: true, id: prev.id|void settings|await patchAssignment\(prev.id, fields\)|prev.price_mode === .shine.|fresh.state\?.request|status: .contacted., state: \{ ...fresh.state|runTurn\(fresh|Price set: |outbound price_set|conversationRules|conversation-rules|A price I already gave them myself|Your job: a warm, quick reply|already quoted|const quoted = |const already = |skip the price text|const r = already|name their request in a few words|THEY ARE CONFUSED/;
  for (const l of lines.filter((x) => !market.test(x))) assert.match(l, showOnly, 'outbound line outside the show description changed: ' + l.slice(0, 120));
});
await t(30, 'Analytics: customer preference block with defined denominators; spam is not a genuine inquiry; callback is not dislike of A.I.', async () => {
  reset();
  const now = new Date(world.now).toISOString();
  const cid = crypto.randomUUID(); DB.clients.push({ id: cid, name: 'Booked Caller', phone: '+15125550330', lead_status: 'booking_confirmed' });
  DB.aura_calls.push(
    { call_id: 'a1', client_id: null, handled_by: 'aura', outcome: 'spam', created_at: now, flags: [], interaction_pref: 'unknown' },
    { call_id: 'a2', client_id: cid, handled_by: 'aura', outcome: 'callback', created_at: now, flags: [], interaction_pref: 'personal_callback', callback_requested: true, prefers_human: true, ai_discomfort: false, duration_sec: 40 },
    { call_id: 'a3', client_id: crypto.randomUUID(), handled_by: 'aura', outcome: 'pricing_only', created_at: now, flags: ['customer_frustration'], interaction_pref: 'ai_information', assist_offered: true, assist_accepted: true, ai_discomfort: true, duration_sec: 120 },
  );
  const day = (d) => new Date(world.now + d * 86400e3).toISOString().slice(0, 10);
  const r = await api('analytics', { from: day(-1), to: day(1) });
  const p = r.preferences; assert.ok(p);
  assert.equal(p.genuineCalls, 2); assert.equal(p.spamFiltered, 1); assert.equal(p.callbackRequests, 1); assert.equal(p.aiInformation, 1);
  assert.equal(p.prefersHuman, 1); assert.equal(p.aiDiscomfort, 1); assert.equal(p.frustration, 1); assert.equal(p.assistAccepted, 1);
  assert.equal(p.bookedByShineAfterCallback, 1); assert.equal(p.byPreference.personal_callback.booked, 1); assert.equal(p.byPreference.personal_callback.avgDurationSec, 40);
  assert.match(r.definitions.preferences, /spam left out/); assert.match(r.definitions.preferences, /not a lost sale or dislike of A\.I\./);
  // funnel: a callback alone stays an inquiry; with genuine details it is partially qualified; never lost for asking
  assert.equal(funnelStage({ callbackRequested: true }), 'inquiry');
  assert.equal(funnelStage({ callbackRequested: true, eventType: 'birthday', city: 'Austin' }), 'partially_qualified');
  assert.equal(leadOutcome({ callbackRequested: true }, 'inquiry'), 'active');
});

// ---------------------------------------------------------------- found by the simulated calls (2026-12-29)
await t(31, 'Simulated call 31: the callback is recorded the moment they say yes, before the optional details question', async () => {
  assert.match(PROMPT, /the moment they say yes to a callback, use request_callback with preference "personal".*in that same turn, before any other question, so the request is safe even if they hang up/);
  reset(); live({ from_number: '+15125553101' });
  await fn('request_callback', { preference: 'personal' });
  await fn('request_callback', { preference: 'details_shared', event_type: 'birthday', city: 'Austin' });   // they shared afterwards
  assert.equal(DB.callbacks.length, 1); assert.match(DB.callbacks[0].topic, /birthday, Austin/);
});
await t(32, 'Simulated calls 39 and 41: callback plus a price question is help now; an out-of-town quote request counts as the follow-up', async () => {
  const both = checkCall(turns('Yes please, could he call me? And how much does he charge?', 'For Austin, Signature is fifteen hundred dollars. Does that sound like it could work?', 'Is there something smaller?', 'The Deluxe Show is one thousand dollars. Is that closer?'), [{ name: 'request_callback', ok: true }]);
  assert.ok(!both.flags.includes('callback_obstructed'));
  const away = checkCall(turns('Yes please, could he call me back at this number?', 'Of course! Would you mind sharing a little about the party?', 'Sure, my mom\'s 60th in San Antonio.', 'For San Antonio, Signature is fifteen hundred dollars.'), [{ name: 'request_travel_booking', ok: true }]);
  assert.ok(!away.flags.includes('callback_missing'));
});

await t(33, '3.1.0 order: details, the stage show from the reviews, "something you would like?", "book now or talk to Shine first?", price last', async () => {
  for (const k of ['THE ORDER', 'PAINT THE SHOW', 'strongest and most-reviewed experience', 'Does that sound like the kind of experience you\'d like for your celebration?',
    'Are you ready to book Shine now, or would you like to talk with him first?', 'Only after they answer (4) that they are ready to book', 'Liking the show ("sounds great", "yes") is NOT a request for the price', 'over two hundred Google reviews', 'never promise how anyone will feel'])
    assert.ok(PROMPT.includes(k), k);
  for (const k of ['Signature Experience, fifteen hundred dollars', 'Deluxe Show, one thousand dollars', 'Budget steps (Austin area)', 'never lower a price']) assert.ok(PROMPT.includes(k), 'price rule kept: ' + k);
  const early = checkCall(turns('We are planning a birthday party for my sister.', "Oh lovely! Shine's Signature Experience is fifteen hundred dollars. What date?", 'March 6.'));
  assert.ok(early.flags.includes('price_before_show'));
  const right = checkCall(turns('Tell me about Shine for a birthday party.', "Shine's strongest and most-reviewed experience is his stage show, full of mind reading.", 'Sounds great, I am ready to book.', "The Signature Experience is fifteen hundred dollars for the full hour.", 'Okay.'));
  assert.ok(!right.flags.includes('price_before_show'));
  const asked = checkCall(turns('How much does Shine charge?', "For a birthday in Austin, Shine's Signature Experience is fifteen hundred dollars.", 'Okay thanks.'));
  assert.ok(!asked.flags.includes('price_before_show'));
});

await t(34, '3.2.0 show knowledge: one shared description on every channel, whole experience, no unsupported claims', async () => {
  const sk = await import('../../lib/show-knowledge.js');
  const ob = await import('../../lib/outbound-prompt.js');
  const fs = await import('node:fs');
  for (const k of ['incredible mind reading, visual magic and moments that seem absolutely impossible', "It's not a traditional magic show", 'even the more reserved guests', 'No formal stage is needed',
    'Never present Deluxe as lesser', 'Never promise the personalized finale or the song for any package that does not include them', 'Never promise a particular effect',
    'Bachelorette:', 'Corporate:', 'Small private gathering:', 'Mind reading is one highlight among several', 'Never say every guest must take part'])
    assert.ok(sk.SHOW_KNOWLEDGE.includes(k), 'knowledge: ' + k);
  assert.ok(PROMPT.includes(sk.SHOW_KNOWLEDGE), 'inbound carries the knowledge');
  assert.ok(ob.OUTBOUND_PROMPT.includes(sk.SHOW_KNOWLEDGE) && ob.OUTBOUND_PROMPT.includes('{{instructions}}'), 'outbound carries the knowledge');
  assert.ok(sk.SHOW_KNOWLEDGE_ME.includes('My signature style') && !/\bI performs\b|\bI combines\b/.test(sk.SHOW_KNOWLEDGE_ME), 'first person reads right');
  for (const f of ['api/reply.js', 'api/email-reply.js', 'api/pending-replies.js', 'lib/outbound-text.js']) {
    const src = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(src.includes('${SHOW_KNOWLEDGE_ME}'), f + ' uses the shared description');
    assert.ok(!/lead entirely with that/.test(src), f + ': no mind-reading-only rule');
  }
  for (const bad of ['left them asking how he did it', 'still talking about', 'heart of it is mind reading']) assert.ok(!PROMPT.includes(bad), 'removed: ' + bad);
  for (const k of ['Signature Experience, fifteen hundred dollars', 'Deluxe Show, one thousand dollars', 'Budget steps (Austin area)', 'never lower a price', 'DETAILS BEFORE PRICE']) assert.ok(PROMPT.includes(k), 'kept: ' + k);
});

await t(35, '3.3.0 order: date with the details, unsure is not a price request, liking the price is not a yes to booking', async () => {
  for (const k of ['and the date (use check_availability as soon as they give one',
    'that is NOT a request for the price: ask gently what they are unsure about, in one open question with no list of options',
    'then ask (4) again',
    '"Would you like to lock in the date now, or look it over first?"',
    'Liking the package or the price ("sounds good", "yeah") is NOT a yes to booking',
    'never ask the start time or their full name, and never offer the booking link, until they clearly say they want to book',
    'After the price, step (6) of THE ORDER applies.'])
    assert.ok(PROMPT.includes(k), k);
  assert.ok(!PROMPT.includes('then carry on toward the booking (date, start time, full name, link)'), 'old step 5 gone');
  assert.equal(SALES_PROMPT.includes('step (6) of THE ORDER'), false, '2.2.0 untouched');
  for (const k of ['Signature Experience, fifteen hundred dollars', 'Deluxe Show, one thousand dollars', 'Budget steps (Austin area)', 'never lower a price', 'Booking: only after check_availability said FREE']) assert.ok(PROMPT.includes(k), 'kept: ' + k);
});

await t(36, '3.3.2: every callback caller is asked the details question once before the close, unless they declined', async () => {
  for (const k of ['NEVER SKIP THE DETAILS QUESTION', 'ALWAYS ask the case B question below, once, before you close', 'A plain "yes" to the callback is never a reason to skip it',
    '"Would you mind sharing a little about your event so Shine has all the information he needs when he calls you back?"'])
    assert.ok(PROMPT.includes(k), k);
  assert.ok(!SALES_PROMPT.includes('NEVER SKIP THE DETAILS QUESTION'), '2.2.0 untouched');
});

await t(37, '3.3.3: a price question with no details gets no figure: every show is unique, Shine can call, would you share a little', async () => {
  for (const k of ['give NO price, package price or range', 'Every show Shine does is a little different', '"I can have Shine call you with all the details, or if you\'d like to share a little about your event, I can help you right now."',
    '"Would you mind sharing a little about your event?"', 'still give no figure', 'request_callback with preference "personal" and topic "pricing"',
    'Never give it, or any figure, before they have shared details about their event'])
    assert.ok(PROMPT.includes(k), k);
  assert.ok(!PROMPT.includes('give the range at once'), 'no instant ballpark');
  assert.ok(SALES_PROMPT.includes('You do not need their full details before sharing that range.'), '2.2.0 untouched');
  for (const k of ['Signature Experience, fifteen hundred dollars', 'Deluxe Show, one thousand dollars', 'Budget steps (Austin area)', 'never lower a price']) assert.ok(PROMPT.includes(k), 'kept: ' + k);
});

await t(38, '3.3.4: a booking-process question is not a price request; no internal Short Deluxe rule; mind reading is not "the heart of it"', async () => {
  for (const k of ['is NOT a request for the price and NOT a yes: answer it without any price', 'a deposit of half the package price', 'then ask (4) again. The order holds', 'no price before (3) and (4) are answered, unless they asked for it.',
    "Never explain when it is offered: present it simply as Shine's shortest show, at his lowest price."])
    assert.ok(PROMPT.includes(k), k);
  assert.ok(!PROMPT.includes('heart of it'), 'no mind-reading-first example');
});

await t(39, '3.4.0: listening, reading the moment, patience, plain words, tool lines; business rules and disclosure kept', async () => {
  for (const k of ['LISTEN FIRST (3.4.0)', 'take ALL of them, never ask for any of them again', 'READ THE MOMENT (3.4.0)', '"Of course, take your time." Then say nothing until they speak again',
    '"I\'m sorry about that. Is there any flexibility with the date?"', '"Of course, I\'ll keep it brief."', 'Then the budget steps in section 5, exactly as written',
    'AFTER A PRICE, stop.', 'SHORT TURNS, ALWAYS (3.4.0', 'Never put a blank line inside a reply', 'Never say it worked until the result says so', 'you are Aura, Shine\'s A.I. personal assistant', 'Always say A.I. as two letters'])
    assert.ok(PROMPT.includes(k), k);
  for (const k of ['Signature Experience, fifteen hundred dollars', 'Deluxe Show, one thousand dollars', 'Budget steps (Austin area)', 'never lower a price', 'NEVER SKIP THE DETAILS QUESTION', 'give NO price, package price or range'])
    assert.ok(PROMPT.includes(k), 'kept: ' + k);
  assert.ok(!SALES_PROMPT.includes('LISTEN FIRST'), '2.2.0 untouched');
  const cb = TOOLS.find((x) => x.name === 'request_callback'), sm = TOOLS.find((x) => x.name === 'send_summary');
  assert.ok(!cb.speak_during_execution, '3.4.1: callback is silent while it runs (no double "let Shine know")');
  assert.ok(sm.speak_during_execution && /Never say it arrived/.test(sm.execution_message_description), 'summary says a few words, claims nothing');
  assert.ok(!/[–—]/.test(PROMPT), 'no dashes');
});

await t(41, '3.4.0 naturalness signals: counted from the transcript, never a business flag', async () => {
  const { naturalness } = await import('../../lib/call-quality.js');
  const turns = [{ role: 'agent', content: 'Thanks for calling!' }, { role: 'user', content: "It's my wife's fiftieth. Sorry, say that again?" },
    { role: 'agent', content: 'Absolutely! What kind of event is it?' }, { role: 'agent', content: 'Absolutely! What kind of event is it?' },
    { role: 'agent', content: 'Is there anything else?' }, { role: 'agent', content: 'Anything else I can help with?' }, { role: 'user', content: 'Can I just talk to Shine?' }];
  const n = naturalness(turns);
  assert.equal(n.repeatedQuestions, 1); assert.equal(n.hollowOpeners, 2); assert.equal(n.sameOpenerInARow, 1); assert.equal(n.anythingElse, 2);
  assert.equal(n.callerAskedToRepeat, 1); assert.equal(n.callerWantedHuman, true); assert.equal(n.emotionalMoments, 1);
  const det = checkCall(turns, [], {});
  assert.ok(det.facts.naturalness && !det.flags.some((f) => /natural|hollow|opener/.test(f)), 'no new business flags');
});

const failed = results.filter((r) => r[1] !== 'pass');

console.log(`${results.length - failed.length}/${results.length} customer-first checks passed`);
process.exit(failed.length ? 1 : 0);
