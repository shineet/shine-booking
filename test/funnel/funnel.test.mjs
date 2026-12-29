// Aura 2.2: price acceptance and the sales funnel. The brief's 20 scenarios plus call-quality checks, on the real server
// code in the isolated fake world (nothing real is texted, charged, booked or written).   node test/funnel/funnel.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DB, PUSHES, voice, PROMPT, TOOLS, checkCall, makeToken, call, live, fn, private1, world } from '../aura2/fake-world.mjs';
import { funnel, funnelStage, currentAcceptance } from '../../lib/funnel.js';
import { assess } from '../../lib/lead-score.js';

const results = [];
async function t(n, title, body) {
  try { await body(); results.push([n, 'pass']); console.log(`ok ${String(n).padStart(2)} ${title}`); }
  catch (e) { results.push([n, 'FAIL']); console.log(`FAIL ${n} ${title}\n   ${e.message.split('\n').slice(0, 3).join(' | ')}`); }
}
const token = makeToken();
const reset = () => { for (const k of ['clients', 'bookings', 'callbacks', 'aura_calls', 'lead_assessments', 'quotes', 'fulfillments']) DB[k] = []; DB.app_settings[0] = { id: 1 }; DB.family_note[0].content = ''; PUSHES.length = 0; };
const api = (step, body = {}) => call(voice, { query: { step }, body: { token, ...body } }).then((r) => r.json);
let n = 0;
async function postCall(from, data, tools = []) {
  const id = `call_fn${String(++n).padStart(8, '0')}`;
  world.retellCall = { call_id: id, agent_id: 'agent_line', call_status: 'ended', metadata: { line: 'business', mode: 'available' }, from_number: from,
    call_analysis: { custom_analysis_data: { client_kind: 'private', ...data }, call_summary: 'test' },
    transcript_object: [{ role: 'agent', content: "Hi, I'm Aura, Shine the Mentalist's A.I. booking assistant. This call is recorded so Shine has your details. How can I help?" }, { role: 'user', content: 'Hi.' }], transcript_with_tool_calls: tools };
  await call(voice, { query: { step: 'retell' }, body: { event: 'call_analyzed', call: { call_id: id } } });
  const c = DB.clients.find((x) => String(x.phone || '').endsWith(from.slice(-10)));
  return { c, a: c && DB.lead_assessments.find((x) => x.client_id === c.id) };
}
const AUSTIN = { event_type: 'birthday', city: 'Austin', event_date: '2027-09-18', event_time: '19:00', guests: '25', recommended_package: 'signature', quote: 'Signature $1500' };
const SA = { event_type: 'birthday', city: 'San Antonio', event_date: '2027-10-02', event_time: '20:00', guests: '11', recommended_package: 'signature', quote: 'Signature $1500, travel may apply' };

await t(1, 'Explicit acceptance: accepted, explicit, stronger budget fit, qualified (not booked)', async () => {
  reset(); const { a } = await postCall('+15125550201', { ...AUSTIN, price_reaction: 'accepted', price_reaction_package: 'signature', price_evidence: 'Yes, that works for me', price_reaction_basis: 'explicit', outcome: 'undecided' });
  assert.equal(a.price_acceptance, 'accepted'); assert.equal(a.price_acceptance_basis, 'explicit'); assert.equal(a.price_evidence, 'Yes, that works for me');
  assert.equal(a.components.sales.budget, 100); assert.equal(a.funnel_stage, 'qualified'); assert.notEqual(a.lead_outcome, 'booked');
});
await t(2, 'Tentative acceptance: positive indication, weaker than accepted, never sales-ready on its own', async () => {
  reset(); const { a } = await postCall('+15125550202', { ...AUSTIN, price_reaction: 'positive', price_reaction_package: 'signature', price_evidence: 'That could work', price_reaction_basis: 'explicit', outcome: 'undecided' });
  assert.equal(a.price_acceptance, 'positive'); assert.equal(a.components.sales.budget, 75); assert.equal(a.funnel_stage, 'qualified');
});
await t(3, 'Too expensive: rejected, budget fit low, declined outcome (no follow-up asked)', async () => {
  reset(); const { a } = await postCall('+15125550203', { ...AUSTIN, price_reaction: 'rejected', price_reaction_package: 'signature', price_evidence: "That's too expensive", price_reaction_basis: 'explicit', outcome: 'declined' });
  assert.equal(a.price_acceptance, 'rejected'); assert.equal(a.components.sales.budget, 15); assert.equal(a.lead_outcome, 'declined');
  assert.match(a.next_action, /no follow-up|do not reach out/i);
});
await t(4, 'Asks for something cheaper: hesitant, Shine decides, not lost', async () => {
  reset(); const { a } = await postCall('+15125550204', { ...AUSTIN, price_reaction: 'hesitant', price_reaction_package: 'signature', price_evidence: 'Do you have anything cheaper?', price_reaction_basis: 'explicit', outcome: 'undecided' });
  assert.equal(a.price_acceptance, 'hesitant'); assert.equal(a.components.sales.budget, 45); assert.equal(a.lead_outcome, 'active');
});
await t(5, 'Out of town, $1,200 budget: the stated figure is used (not counted twice), exception review, Shine checks', async () => {
  reset(); const { a } = await postCall('+12105550205', { ...SA, budget_stated: '1200', price_reaction: 'hesitant', price_reaction_package: 'signature', price_evidence: 'We were thinking around twelve hundred', price_reaction_basis: 'explicit', outcome: 'callback' },
    [{ role: 'tool_call_invocation', name: 'request_callback', tool_call_id: 't1', arguments: '{"topic":"budget 1200"}' }, { role: 'tool_call_result', tool_call_id: 't1', content: 'REQUESTED' }]);
  assert.equal(a.budget, 1200); assert.equal(a.components.sales.budget, 40);        // gap 20% (stated figure), not hesitant 45 on top
  assert.match(a.next_action, /exception/); assert.equal(a.lead_outcome, 'active');
});
await t(6, 'Range accepted, no package: range noted, package acceptance stays unknown, not sales-ready', async () => {
  reset(); const { a } = await postCall('+15125550206', { event_type: 'birthday', city: 'Austin', recommended_package: 'none', range_reaction: 'accepted', price_reaction: 'unknown', outcome: 'undecided' });
  assert.equal(a.price_acceptance, 'unknown'); assert.equal(a.range_acceptance, 'accepted'); assert.equal(a.funnel_stage, 'qualified');
  assert.equal(a.components.sales.budget, null);
});
await t(7, 'Signature then Deluxe: the earlier yes does not carry over to the new package', async () => {
  const r = currentAcceptance({ status: 'accepted', forPackage: 'signature', quotedPackage: 'deluxe', basis: 'explicit', evidence: 'yes' });
  assert.equal(r.status, 'unknown'); assert.match(r.note, /signature/);
  reset(); const c = { id: crypto.randomUUID(), name: 'Pkg switch', phone: '+15125550207', event_type: 'birthday', notes: 'City: Austin', quoted_package: 'deluxe' };
  DB.clients.push(c); DB.lead_assessments.push({ client_id: c.id, signals: { priceAcceptance: 'accepted', priceAcceptancePackage: 'signature', priceBasis: 'explicit', eventType: 'birthday', city: 'Austin' }, overrides: {} });
  const a = (await api('lead-assessment', { clientId: c.id })).assessment;
  assert.equal(a.price_acceptance, 'unknown'); assert.match(a.price_acceptance_note, /signature/);
});
await t(8, 'Needs to check with friends: decision pending, deferred, no follow-up unless agreed', async () => {
  reset(); const { a } = await postCall('+15125550208', { ...AUSTIN, price_reaction: 'pending', price_reaction_package: 'signature', price_evidence: 'I need to check with my friends', price_reaction_basis: 'explicit', outcome: 'undecided' });
  assert.equal(a.price_acceptance, 'pending'); assert.equal(a.lead_outcome, 'deferred'); assert.match(a.next_action, /No follow-up was agreed/);
  assert.equal(a.components.sales.budget, null);
});
await t(9, '"I just wanted a quote": unknown, deferred, never lost or rejected', async () => {
  reset(); const { a } = await postCall('+18083412528', { ...SA, price_reaction: 'unknown', price_evidence: 'I just wanted to see the quote', outcome: 'pricing_only' });
  assert.equal(a.price_acceptance, 'unknown'); assert.equal(a.price_evidence, null); assert.equal(a.lead_outcome, 'deferred');
  assert.ok(!['lost', 'declined'].includes(a.lead_outcome)); assert.equal(PUSHES.length, 0);
});
await t(10, 'Ends without reacting: unknown; quality does not flag a missed price check when the caller wraps up', async () => {
  reset(); const { a } = await postCall('+15125550210', { ...AUSTIN, outcome: 'pricing_only' });
  assert.equal(a.price_acceptance, 'unknown');
  const turns = [{ role: 'agent', content: "Hi, I'm Aura, Shine the Mentalist's A.I. booking assistant. This call is recorded so Shine has your details. How can I help?" }, { role: 'user', content: 'How much for a birthday in Austin?' },
    { role: 'agent', content: "Shine's Signature Experience is fifteen hundred dollars." }, { role: 'user', content: 'Okay thanks, bye.' }, { role: 'agent', content: 'Thanks for calling, bye!' }];
  assert.ok(!checkCall(turns).flags.includes('price_acceptance_missing'));
});
await t(11, 'Booking link sent: booking pending (link can still be paid)', async () => {
  reset(); live({ from_number: '+15125550211' });
  const r = await fn('send_booking_link', { ...private1, permission: 'yes', package: 'signature', date: '2027-09-25', start_time: '19:00' });
  assert.match(r.result, /^SENT/);
  const c = DB.clients.find((x) => String(x.phone).endsWith('5125550211'));
  const a = (await api('lead-assessment', { clientId: c.id })).assessment;
  assert.equal(a.funnel_stage, 'booking_pending'); assert.equal(a.lead_outcome, 'active'); assert.match(a.next_action, /deposit/);
});
await t(12, 'Corporate consultation: sales-ready, no price, Shine decides', async () => {
  reset(); const { a } = await postCall('+15125550212', { event_type: 'team dinner', city: 'Austin', client_kind: 'corporate', consultation_requested: true, outcome: 'corporate' });
  assert.equal(a.funnel_stage, 'sales_ready'); assert.match(a.next_action, /Corporate/);
});
await t(13, 'Premium quote request: sales-ready', async () => {
  reset(); live({ from_number: '+15125550213' });
  await fn('request_premium', { ...private1, name: 'Elena Ruiz', guests: '60', date: '2027-10-09', notes: 'surprise 50th' });
  const c = DB.clients.find((x) => String(x.phone).endsWith('5125550213'));
  const { a } = await postCall('+15125550213', { event_type: 'birthday', city: 'Austin', recommended_package: 'premium', outcome: 'premium', booking_readiness: 'ready' });
  assert.equal(a.funnel_stage, 'sales_ready'); assert.match(a.next_action, /Premium/); assert.ok(c);
});
await t(14, 'Link sent but never paid: stays pending while payable, drops back after expiry, history keeps the milestone', async () => {
  reset(); live({ from_number: '+15125550214' });
  await fn('send_booking_link', { ...private1, permission: 'yes', package: 'deluxe', date: '2027-09-26', start_time: '18:00' });
  const c = DB.clients.find((x) => String(x.phone).endsWith('5125550214'));
  let a = (await api('lead-assessment', { clientId: c.id })).assessment; assert.equal(a.funnel_stage, 'booking_pending'); assert.notEqual(a.funnel_stage, 'converted');
  for (const q of DB.quotes) { q.status = 'expired'; q.expires_at = new Date(world.now - 1000).toISOString(); }
  a = (await api('lead-assessment', { clientId: c.id })).assessment;
  assert.notEqual(a.funnel_stage, 'booking_pending'); assert.equal(a.funnel_highest, 'booking_pending');
});
await t(15, 'Confirmed booking: converted and booked; a verbal yes alone never converts', async () => {
  assert.notEqual(funnelStage({ eventType: 'birthday', city: 'Austin', acceptance: { status: 'accepted' }, readiness: 'ready' }), 'converted');
  reset(); const c = { id: crypto.randomUUID(), name: 'Booked one', phone: '+15125550215', event_type: 'birthday', notes: 'City: Austin', quoted_package: 'signature' };
  DB.clients.push(c); DB.bookings.push({ id: 'bk15', client_id: c.id, fee: 1500, status: 'booked', event_date: '2027-11-06' });
  const a = (await api('lead-assessment', { clientId: c.id })).assessment;
  assert.equal(a.funnel_stage, 'converted'); assert.equal(a.funnel_highest, 'converted'); assert.equal(a.lead_outcome, 'booked');
});
await t(16, 'Returning caller: moves up a stage; a later weaker call never lowers the highest milestone', async () => {
  reset();
  let r = await postCall('+15125550216', { event_type: 'birthday', city: 'Austin', outcome: 'undecided' }); assert.equal(r.a.funnel_stage, 'partially_qualified');
  r = await postCall('+15125550216', { ...AUSTIN, price_reaction: 'accepted', price_reaction_package: 'signature', price_evidence: 'Within my budget', price_reaction_basis: 'explicit', booking_readiness: 'ready', outcome: 'undecided' });
  assert.equal(r.a.funnel_stage, 'sales_ready'); assert.equal(r.a.funnel_highest, 'sales_ready');
  r = await postCall('+15125550216', { ...AUSTIN, price_reaction: 'pending', price_reaction_package: 'signature', booking_readiness: 'considering', outcome: 'undecided' });
  assert.equal(r.a.funnel_highest, 'sales_ready'); assert.equal(r.a.lead_outcome, 'deferred');
  assert.equal(DB.lead_assessments.filter((x) => x.client_id === r.c.id).length, 1);
});
await t(17, 'Declines further communication: declined, never high priority, do not reach out', async () => {
  reset(); const { a } = await postCall('+15125550217', { ...AUSTIN, budget_stated: '3000', price_reaction: 'accepted', price_reaction_package: 'signature', interest: 'high', declined_contact: true, outcome: 'declined' });
  assert.equal(a.lead_outcome, 'declined'); assert.notEqual(a.classification, 'high_priority'); assert.match(a.next_action, /do not reach out/);
});
await t(18, 'Shine corrects the AI: his price acceptance, stage and outcome win; clearing restores the AI reading', async () => {
  reset(); const { c } = await postCall('+15125550218', { ...AUSTIN, price_reaction: 'positive', price_reaction_package: 'signature', outcome: 'undecided' });
  let a = (await api('lead-assessment-save', { clientId: c.id, overrides: { priceAcceptance: 'accepted', funnelStage: 'sales_ready', leadOutcome: 'active' } })).assessment;
  assert.equal(a.price_acceptance, 'accepted'); assert.equal(a.price_acceptance_basis, 'shine'); assert.equal(a.funnel_stage, 'sales_ready'); assert.ok(a.funnel_overridden);
  a = (await api('lead-assessment-save', { clientId: c.id, overrides: { priceAcceptance: 'nonsense', funnelStage: null, leadOutcome: null } })).assessment;
  assert.equal(a.price_acceptance, 'positive'); assert.equal(a.funnel_stage, 'qualified'); assert.equal(a.funnel_highest, 'sales_ready');
});
await t(19, 'Repeat calls from one lead do not inflate the funnel', async () => {
  reset();
  for (let i = 0; i < 3; i++) await postCall('+15125550219', { ...AUSTIN, price_reaction: 'accepted', price_reaction_package: 'signature', outcome: 'undecided' });
  await postCall('+15125550220', { event_type: 'birthday', city: 'Austin', outcome: 'pricing_only' });
  for (const x of DB.lead_assessments) x.created_at = new Date(world.now).toISOString();
  const d = new Date(world.now).toISOString().slice(0, 10);
  const r = await api('analytics', { from: d, to: d });
  assert.ok(r.funnel, 'funnel block'); assert.equal(r.funnel.leads, 2); assert.equal(r.funnel.reached[0], 2);
  assert.equal(r.funnel.priceAcceptance.accepted.count, 1); assert.equal(r.funnel.priceAcceptance.accepted.denominator, 1);   // only the lead quoted a specific price
  assert.match(r.definitions.funnel, /each counted once/); assert.match(r.definitions.funnel, /never a verbal yes/);
});
await t(20, 'Qualification cannot bypass booking rules: sales-ready out of town gets no link; a rejected Austin lead still can book', async () => {
  reset(); await postCall('+12145550221', { event_type: 'birthday', city: 'Dallas', price_reaction: 'accepted', price_reaction_package: 'signature', booking_readiness: 'ready', outcome: 'quote_requested' });
  live({ from_number: '+12145550221' });
  const no = await fn('send_booking_link', { ...private1, city: 'Dallas', permission: 'yes', package: 'signature', date: '2027-10-16', start_time: '19:00' });
  assert.match(no.result, /^Not sent: out-of-town/);
  await postCall('+15125550222', { ...AUSTIN, price_reaction: 'rejected', price_reaction_package: 'signature', outcome: 'undecided' });
  live({ from_number: '+15125550222' });
  const yes = await fn('send_booking_link', { ...private1, permission: 'yes', package: 'deluxe', date: '2027-10-23', start_time: '19:00' });
  assert.match(yes.result, /^SENT/);
});

// ---- conversation and call quality -------------------------------------------------------------------------------
await t(21, 'Prompt: price check once after a quote, range kept apart, reactions read, no internal scores', async () => {
  assert.match(PROMPT, /Price check: after you quote a specific package price, ask ONE short, natural question/);
  assert.match(PROMPT, /liking the range is not choosing a package, agreeing a final price, booking, or agreeing to be contacted/);
  assert.match(PROMPT, /never ask it twice for the same price, and never ask it when they are wrapping up/);
  assert.match(PROMPT, /"I just wanted a quote", a change of subject, or no reaction tells you nothing/);
  for (const w of [/funnel/i, /sales.ready/i, /price_acceptance/i]) assert.doesNotMatch(PROMPT, w);
  const fields = JSON.stringify(TOOLS); assert.doesNotMatch(fields, /funnel/i);
});
await t(22, 'Quality: repeated price question, ignored objection and "you\'re booked" without a link are flagged', async () => {
  const q = "Is that within the budget you had in mind?";
  const turns = [{ role: 'agent', content: "Hi, I'm Aura, Shine the Mentalist's A.I. booking assistant. This call is recorded so Shine has your details." }, { role: 'user', content: 'Price for a birthday in Austin?' },
    { role: 'agent', content: `Signature is fifteen hundred dollars. ${q}` }, { role: 'user', content: "That's more than I expected." },
    { role: 'agent', content: 'What date is the party?' }, { role: 'user', content: 'Saturday.' }, { role: 'agent', content: q }, { role: 'user', content: 'Hmm.' }, { role: 'agent', content: `${q} You're all booked!` }];
  const f = checkCall(turns).flags;
  assert.ok(f.includes('price_question_repeated'), f.join()); assert.ok(f.includes('objection_ignored'), f.join()); assert.ok(f.includes('acceptance_as_booking'), f.join());
});
await t(23, 'Quality: no price check across a long conversation after the quote is flagged', async () => {
  const turns = [{ role: 'agent', content: "Hi, I'm Aura, Shine the Mentalist's A.I. booking assistant. This call is recorded so Shine has your details." }, { role: 'user', content: 'Price for a birthday in Austin?' },
    { role: 'agent', content: "Signature is fifteen hundred dollars. Who is it for?" }, { role: 'user', content: 'My sister.' },
    { role: 'agent', content: 'What date?' }, { role: 'user', content: 'April 24.' }, { role: 'agent', content: 'And how many guests?' }, { role: 'user', content: 'Twenty.' }];
  assert.ok(checkCall(turns).flags.includes('price_acceptance_missing'));
});

const failed = results.filter((r) => r[1] !== 'pass');
console.log(`${results.length - failed.length}/${results.length} price acceptance and funnel checks passed`);
process.exit(failed.length ? 1 : 0);
