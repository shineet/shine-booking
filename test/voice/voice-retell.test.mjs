// Local harness for api/voice.js Retell path. Network is stubbed: Retell, Supabase, Twilio SMS.
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

process.env.TWILIO_TOKEN = 'tok';
process.env.TWILIO_SID = 'AC1';
process.env.SUPABASE_URL = 'https://sb.test';
process.env.SUPABASE_SECRET_KEY = 'k';
process.env.RETELL_API_KEY = 'rk';
process.env.RETELL_LINE_AGENT = 'agent_line';

const calls = [];
let registerFails = false;
let getCall = null;
let dupRows = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push({ url, init });
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  if (url.includes('/v2/register-phone-call')) return registerFails ? json({ error: 'x' }, 500) : json({ call_id: 'call_abc1234567890' }, 201);
  if (url.includes('/v2/get-call/')) return json(getCall);
  if (url.startsWith('https://sb.test/rest/v1/messages?')) return json(dupRows);
  if (url.startsWith('https://sb.test/rest/v1/clients?') && (init.method || 'GET') === 'GET') return json([]);
  if (url.startsWith('https://sb.test/rest/v1/clients') && init.method === 'POST') return json([{ id: 'cl1', name: 'Jenny' }]);
  if (url.startsWith('https://sb.test')) return json([]);
  if (url.includes('api.twilio.com')) return json({ sid: 'SM1' }, 201);
  return json({});
};

const { default: handler } = await import(process.argv[2]);

function sign(url, params) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return crypto.createHmac('sha1', 'tok').update(data).digest('base64');
}
async function run(query, body, { twilio = true } = {}) {
  const qs = new URLSearchParams(query).toString();
  const path = `/api/voice${qs ? `?${qs}` : ''}`;
  const headers = { host: 'shine-booking.vercel.app' };
  if (twilio) headers['x-twilio-signature'] = sign(`https://shine-booking.vercel.app${path}`, body);
  const req = { method: 'POST', url: path, query, headers, body };
  let out = { status: 0, body: '', headers: {} };
  const res = { setHeader: (k, v) => (out.headers[k] = v), status(c) { out.status = c; return this; }, send(b) { out.body = b; return this; } };
  await handler(req, res);
  return out;
}

// 1. Not bridged, Retell configured: Dial Sip to Retell
let r = await run({ step: 'after' }, { From: '+15125550100', DialBridged: 'false', CallSid: 'CA1' });
assert.match(r.body, /<Sip>sip:call_abc1234567890@sip\.retellai\.com<\/Sip>/);
assert.match(r.body, /step=retell-done/);
const reg = calls.find((c) => c.url.includes('register-phone-call'));
const regBody = JSON.parse(reg.init.body);
assert.equal(regBody.agent_id, 'agent_line');
assert.equal(regBody.to_number, '+17372715308');
assert.match(regBody.retell_llm_dynamic_variables.greeting, /Shine the Mentalist.s A\.I\. booking assistant/);
console.log('ok 1 after -> Retell SIP');

// 2. Register fails: Claude Gather fallback
registerFails = true;
r = await run({ step: 'after' }, { From: '+15125550100', DialBridged: 'false', CallSid: 'CA2' });
assert.match(r.body, /<Gather input="speech"/);
assert.doesNotMatch(r.body, /<Sip>/);
registerFails = false;
console.log('ok 2 register fails -> Claude assistant');

// 3. SIP leg failed: Claude fallback; completed: hang up
r = await run({ step: 'retell-done' }, { From: '+15125550100', DialCallStatus: 'failed', CallSid: 'CA3' });
assert.match(r.body, /<Gather input="speech"/);
r = await run({ step: 'retell-done' }, { From: '+15125550100', DialCallStatus: 'completed', CallSid: 'CA3' });
assert.match(r.body, /<Hangup\/>/);
console.log('ok 3 retell-done fallback / hangup');

// 4. Unsigned Twilio request still refused
r = await run({ step: 'after' }, { From: '+15125550100' }, { twilio: false });
assert.equal(r.status, 403);
console.log('ok 4 unsigned refused');

// 5. Retell webhook: reads the call back, saves lead + transcript + text
getCall = {
  call_id: 'call_abc1234567890', agent_id: 'agent_line', metadata: { line: 'business', client_id: null }, from_number: '+15125550100',
  transcript_object: [{ role: 'agent', content: 'Hi, this is Aura...' }, { role: 'user', content: "I'm Jenny, bachelorette party March 14 in Austin, about 15 people." }],
  call_analysis: { call_summary: 'Jenny wants a bachelorette show.', custom_analysis_data: { name: 'Jenny', event_type: 'bachelorette party', event_date: '2027-03-14', city: 'Austin', guests: '15', spam: false } },
};
calls.length = 0;
r = await run({ step: 'retell' }, { event: 'call_analyzed', call: { call_id: 'call_abc1234567890' } }, { twilio: false });
assert.equal(r.status, 200);
assert.match(r.body, /saved/);
const lead = calls.find((c) => c.url === 'https://sb.test/rest/v1/clients' && c.init.method === 'POST');
const leadRow = JSON.parse(lead.init.body)[0];
assert.equal(leadRow.name, 'Jenny'); assert.equal(leadRow.event_date, '2027-03-14'); assert.equal(leadRow.lead_source, 'Phone call');
const msg = calls.find((c) => c.url.endsWith('/rest/v1/messages') && c.init.method === 'POST');
assert.match(JSON.parse(msg.init.body)[0].content, /taken by Aura \[retell 1234567890\]/);
const sms = calls.find((c) => c.url.includes('api.twilio.com'));
assert.match(decodeURIComponent(sms.init.body.toString()), /Jenny/);
console.log('ok 5 webhook -> lead, transcript, text');

// 6. Duplicate delivery ignored; foreign agent ignored; spam ignored; other events ignored
dupRows = [{ id: 'm1' }];
r = await run({ step: 'retell' }, { event: 'call_analyzed', call: { call_id: 'call_abc1234567890' } }, { twilio: false });
assert.match(r.body, /already saved/);
dupRows = [];
getCall.agent_id = 'agent_other';
r = await run({ step: 'retell' }, { event: 'call_analyzed', call: { call_id: 'call_abc1234567890' } }, { twilio: false });
assert.match(r.body, /not ours/);
getCall.agent_id = 'agent_line';
getCall.call_analysis.custom_analysis_data.spam = true;
r = await run({ step: 'retell' }, { event: 'call_analyzed', call: { call_id: 'call_abc1234567890' } }, { twilio: false });
assert.match(r.body, /spam/);
r = await run({ step: 'retell' }, { event: 'call_ended', call: { call_id: 'call_abc1234567890' } }, { twilio: false });
assert.match(r.body, /ignored/);
console.log('ok 6 dedupe / foreign / spam / other events');

// 7. Live-call date check: trusted only for a live call on our agent
getCall = { call_id: 'call_abc1234567890', agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business' } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (url.includes('family_note')) return new Response(JSON.stringify([{ content: 'Jan 12 - Jan 15 Chicago trip (travel)\nJan 20 Magic show' }]), { status: 200 });
  if (url.includes('/rest/v1/bookings?')) return new Response(JSON.stringify(url.includes('2027-03-06') ? [{ client_name: 'Jen', status: 'booked' }] : []), { status: 200 });
  return realFetch(url, init);
};
const fn = async (date) => JSON.parse((await run({ step: 'fn' }, { name: 'check_availability', call: { call_id: 'call_abc1234567890' }, args: { date } }, { twilio: false })).body);
assert.equal((await fn('2027-01-13')).status, 'away');
assert.equal((await fn('2027-01-20')).status, 'hold');
assert.equal((await fn('2027-03-06')).status, 'hold');
assert.equal((await fn('2027-03-07')).status, 'free');
getCall.call_status = 'ended';
assert.equal((await fn('2027-03-07')).status, undefined);
getCall.call_status = 'ongoing'; getCall.agent_id = 'agent_other';
assert.equal((await fn('2027-03-07')).status, undefined);
globalThis.fetch = realFetch;
console.log('ok 7 live date check (away/hold/free, refused when not live or not ours)');

// 8. send_booking_link
{
  getCall = { call_id: 'call_link1234567', agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business' }, from_number: '+15125550199' };
  const sent = [];
  const quotesMade = [];
  const realFetch2 = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.includes('family_note')) return new Response(JSON.stringify([{ content: 'Jan 20 Magic show' }]), { status: 200 });
    if (url.includes('/rest/v1/bookings?')) return new Response('[]', { status: 200 });
    if (url.includes('api.twilio.com')) { sent.push(decodeURIComponent(String(init.body).replace(/\+/g, " "))); return new Response('{}', { status: 201 }); }
    if (url.includes('/rest/v1/quotes?') && (init.method || 'GET') === 'GET') return new Response('[]', { status: 200 });
    if (url.endsWith('/rest/v1/quotes') && init.method === 'POST') { const b = JSON.parse(init.body); quotesMade.push(b); return new Response(JSON.stringify([{ ...b, id: `0000000${quotesMade.length}-aaaa-4aaa-8aaa-aaaaaaaaaaaa` }]), { status: 201 }); }
    return realFetch2(url, init);
  };
  const link = async (args) => JSON.parse((await run({ step: 'fn' }, { name: 'send_booking_link', call: { call_id: 'call_link1234567' }, args }, { twilio: false })).body).result;
  let out = await link({ package: 'signature', date: '2027-03-06', name: 'Jenny Lee', event_type: 'bachelorette party', guest_of_honor: 'Amy', paid_by: 'person', city: 'Austin' });
  assert.match(out, /^SENT/);
  assert.match(sent[0], /pricing\.html\?qt=00000001-aaaa/);                 // only an opaque quote id in the link
  assert.doesNotMatch(sent[0], /price=|dep=|only=/);                        // no price in the URL any more
  assert.equal(quotesMade[0].price, 1500); assert.equal(quotesMade[0].deposit, 750); assert.equal(quotesMade[0].package, 'signature');
  assert.match(sent[0], /To=\+15125550199/);
  assert.match(sent[0], /Hi Jenny, this is Aura/);
  out = await link({ package: 'deluxe', date: '2027-01-20', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person', city: 'Austin' });
  assert.match(out, /date is not confirmed/);                                    // a gig that day: no link
  out = await link({ package: 'deluxe', date: '2027-03-06', name: 'Jenny', event_type: 'wedding' , paid_by: 'person', city: 'Austin' });
  assert.match(out, /only for private birthday/);
  out = await link({ package: 'deluxe', date: '2027-03-06', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person', city: 'Dallas' });
  assert.match(out, /out of town Shine offers the Signature Experience or Premium only/);   // Deluxe in Dallas: Austin only
  out = await link({ package: 'cheap', date: '2027-03-06', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person' });
  assert.match(out, /only deluxe, deluxe30 or signature/);
  out = await link({ package: 'premium', date: '2027-03-06', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person', city: 'Austin' });
  assert.match(out, /only deluxe, deluxe30 or signature/);                 // Premium never gets a fixed-price link
  out = await link({ package: 'deluxe30', date: '2027-03-06', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person', city: 'Round Rock' });
  assert.equal(quotesMade[1].price, 750); assert.equal(quotesMade[1].minutes, 30);
  out = await link({ package: 'deluxe', date: '2027-03-06', name: 'Jenny', event_type: 'birthday party' , paid_by: 'person', city: 'Austin' });
  assert.match(out, /Already sent twice/);
  linksSent_reset: {
    getCall.call_id = 'call_link2222222';
  }
  out = JSON.parse((await run({ step: 'fn' }, { name: 'send_booking_link', call: { call_id: 'call_link2222222' }, args: { package: 'deluxe', date: '2027-03-06', name: 'Bob', event_type: 'birthday party', paid_by: 'company' } }, { twilio: false })).body).result;
  assert.match(out, /corporate/);
  out = JSON.parse((await run({ step: 'fn' }, { name: 'send_booking_link', call: { call_id: 'call_link2222222' }, args: { package: 'deluxe', date: '2027-03-06', name: 'Bob', event_type: 'birthday party', paid_by: 'person', company: 'Dell' } }, { twilio: false })).body).result;
  assert.match(out, /corporate/);
  globalThis.fetch = realFetch2;
  console.log('ok 8 booking link: quote id only / hold / wrong type / outside area / premium refused / 30-min / max two');
}

// 9. event research: runs with the date check only when a company or venue was named; no personal profiling
{
  getCall = { call_id: 'call_res12345678', agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business' }, from_number: '+15125550111' };
  const seen = { inject: null, patch: null, asked: null, searches: 0 };
  const realFetch3 = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.includes('api.anthropic.com')) { seen.searches++; seen.asked = JSON.parse(init.body); return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"corporate":true,"venue_type":"hotel ballroom","venue_area":"Austin","company_note":"A software company.","confidence":"high"}' }] }), { status: 200 }); }
    if (url.includes('update-live-call')) { seen.inject = JSON.parse(init.body); return new Response('{}', { status: 200 }); }
    if (url.includes('/rest/v1/clients?id=eq.') && init.method === 'PATCH') { seen.patch = JSON.parse(init.body); }
    if (url.includes('family_note')) return new Response(JSON.stringify([{ content: '' }]), { status: 200 });
    return realFetch3(url, init);
  };
  const fn = (args, id) => run({ step: 'fn' }, { name: 'check_availability', call: { call_id: id }, args }, { twilio: false });
  await fn({ date: '2027-03-07', name: 'Frank Diaz', event_type: 'birthday party', city: 'Westlake' }, 'call_res12345678');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.searches, 0);                                           // a name and a city alone: no search at all
  getCall.call_id = 'call_res22222222';
  await fn({ date: '2027-03-07', name: 'Frank Diaz', event_type: 'birthday party', company: 'Acme Software', venue: 'Fairmont' }, 'call_res22222222');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.searches, 1);
  assert.doesNotMatch(seen.asked.messages[0].content, /Frank|Diaz/);       // the person is never searched
  assert.match(seen.asked.system, /never judge anyone's wealth/i);
  assert.match(seen.inject.call_control.additional_context, /handle it as corporate/);
  assert.doesNotMatch(seen.inject.call_control.additional_context, /affordab|wealth|income|Signature/i);
  assert.equal(seen.inject.call_control.trigger_response, false);
  assert.match(seen.patch.notes, /Event context \(web, high confidence\): corporate yes; venue hotel ballroom/);
  globalThis.fetch = realFetch3;
  console.log('ok 9 event research: only company/venue, no person, no affordability, injected quietly');
}

// 10. request_premium: no price sent, Shine pushed, private only
{
  getCall = { call_id: 'call_prem1234567', agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business' }, from_number: '+15125550122' };
  let texted = false;
  const realFetch4 = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { if (String(url).includes('api.twilio.com')) texted = true; return realFetch4(url, init); };
  let out = JSON.parse((await run({ step: 'fn' }, { name: 'request_premium', call: { call_id: 'call_prem1234567' }, args: { name: 'Ann Lee', event_type: 'birthday party', date: '2027-03-06', paid_by: 'person' } }, { twilio: false })).body).result;
  assert.match(out, /^NOTED/); assert.match(out, /booking form/); assert.equal(texted, false);
  out = JSON.parse((await run({ step: 'fn' }, { name: 'request_premium', call: { call_id: 'call_prem1234567' }, args: { name: 'Ann Lee', event_type: 'birthday party', paid_by: 'person' } }, { twilio: false })).body).result;
  assert.match(out, /^UPDATED/);
  getCall.call_id = 'call_prem7654321';
  out = JSON.parse((await run({ step: 'fn' }, { name: 'request_premium', call: { call_id: 'call_prem7654321' }, args: { name: 'Bo', event_type: 'office party', paid_by: 'company' } }, { twilio: false })).body).result;
  assert.match(out, /^Not taken/);
  globalThis.fetch = realFetch4;
  console.log('ok 10 premium: noted without a price, once per call, private only');
}

// 11. Pricing switch off (app_settings.voice_settings.pricing=false): told at call start, and no link or travel quote.
{
  const realFetch3 = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('select=voice_settings')) return new Response(JSON.stringify([{ voice_settings: { pricing: false } }]), { status: 200 });
    return realFetch3(url, init);
  };
  registerFails = false; calls.length = 0;
  await run({ step: 'after' }, { From: '+15125550111', DialBridged: 'false', CallSid: 'CA11' });
  const b = JSON.parse(calls.find((c) => c.url.includes('register-phone-call')).init.body);
  assert.equal(b.metadata.pricing, false);
  assert.match(b.retell_llm_dynamic_variables.known_client, /PRICING IS OFF ON THE PHONE LINE/);
  getCall = { call_id: 'call_off12345678', agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business', pricing: false }, from_number: '+15125550111' };
  for (const name of ['send_booking_link', 'request_travel_booking']) {
    const out = JSON.parse((await run({ step: 'fn' }, { name, call: { call_id: 'call_off12345678' }, args: { package: 'signature', date: '2027-03-06', name: 'Al', event_type: 'birthday party', paid_by: 'person', city: 'Austin' } }, { twilio: false })).body).result;
    assert.match(out, /pricing is off on the phone line/);
  }
  globalThis.fetch = realFetch3;
  // Switch on (default): no pricing text.
  calls.length = 0;
  await run({ step: 'after' }, { From: '+15125550112', DialBridged: 'false', CallSid: 'CA12' });
  const b2 = JSON.parse(calls.find((c) => c.url.includes('register-phone-call')).init.body);
  assert.equal(b2.metadata.pricing, true);
  assert.doesNotMatch(b2.retell_llm_dynamic_variables.known_client, /PRICING IS OFF/);
  console.log('ok 11 pricing switch: off = told at call start, no link, no travel quote; on = unchanged');
}

// 7. Retell not configured: straight to Claude
delete process.env.RETELL_API_KEY;
console.log('all passed');
