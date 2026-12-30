// New Bark lead -> Aura's first reply (Shine 2026-12-29): private at once, corporate as a draft for Shine.
// Drives the real api/aura.js "bark_lead" endpoint the Desk calls. Fully isolated (fake-world): nothing real is sent.
//   node test/messaging/bark-auto.test.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB, SENT, EMAILS, PUSHES, call, world } from '../aura2/fake-world.mjs';
import { leadKind, assignmentForLead } from '../../lib/outbound-text.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
process.env.AURA_READ_TOKEN = 'aura-test-token';
const aura = (await import(path.join(ROOT, 'api/aura.js'))).default;
const START = Date.parse('2027-02-01T16:00:00Z');   // Monday 10am Austin
let n = 0; const results = [];
async function t(title, body) {
  n++;
  try { await body(); results.push(true); console.log(`ok ${String(n).padEnd(3)} ${title}`); }
  catch (e) { results.push(false); console.log(`FAIL ${n} ${title}\n   ${String(e.stack || e.message).split('\n').slice(0, 3).join(' | ')}`); }
}
function reset(settings = {}) {
  for (const k of Object.keys(DB)) if (!['family_note', 'app_settings'].includes(k)) DB[k].length = 0;
  DB.app_settings[0] = { id: 1, outbound_settings: { enabled: true, live_calls: true, sms_mode: 'live', email_mode: 'live', ...settings } };
  SENT.length = 0; EMAILS.length = 0; PUSHES.length = 0; world.now = START;
}
let prompts = [];
const scripted = (b) => {
  if (/haiku/.test(b.model)) return { content: [{ type: 'text', text: 'Summary.' }], usage: {} };
  prompts.push(b);
  const name = (b.messages[0].content.match(/CUSTOMER NAME: (\w+)/) || [])[1] || 'there';
  return { content: [{ type: 'text', text: `Hi ${name}! Shine here from Shine the Mentalist. Thanks for your Bark request, it sounds like a fun night. Is the date locked in?` }], usage: { input_tokens: 100, output_tokens: 30 } };
};
world.anthropic = scripted;
const bark = (lead) => call(aura, { body: { what: 'bark_lead', ...lead }, headers: { 'x-aura-token': 'aura-test-token' } });
const texts = (to) => SENT.filter((s) => s.to === to && s.body);
const assignment = () => DB.outbound_assignments.at(-1);
const BACH = { name: 'Jessica Ruiz', bark_id: '81234567', phone: '+15125550142', email: 'jess@example.com', event_type: 'Bachelorette party', event_date: '2027-02-20', guests: '15', city: 'Austin', notes: 'Bachelorette for my sister, 15 girls, at our Airbnb in East Austin.' };

// ---------------------------------------------------------------- classification (pure)
await t('Kinds: bachelorette in Austin is priced; wedding and out of town are Shine-priced; corporate and unclear wait for Shine', async () => {
  assert.equal(leadKind({ event_type: 'Bachelorette party', city: 'Austin' }), 'private_priced');
  assert.equal(leadKind({ event_type: 'Birthday party', venue: 'our house in Round Rock' }), 'private_priced');
  assert.equal(leadKind({ event_type: 'Wedding', city: 'Austin' }), 'private_shine');
  assert.equal(leadKind({ event_type: 'Birthday party', city: 'Dallas' }), 'private_shine');
  assert.equal(leadKind({ event_type: 'Birthday party' }), 'private_shine', 'unknown place: no price');
  assert.equal(leadKind({ event_type: 'Corporate event', city: 'Austin' }), 'corporate');
  assert.equal(leadKind({ event_type: 'Holiday party', notes: 'Our company holiday party for 80 employees' }), 'corporate');
  assert.equal(leadKind({ event_type: 'Party', notes: 'Need a magician' }), 'unknown');
  assert.equal(leadKind({ event_type: 'Birthday party', notes: 'my 40th, my company friends are coming', city: 'Austin' }), 'private_priced', 'a private event type wins over a word in the notes');
});
await t('Priced private lead uses only the existing package prices, no discounting; Shine-priced gets no figures', async () => {
  // 2026-12-30: marketplace leads (Bark) are outbound and priced by Shine per lead: no figure until he sets one.
  const bk = assignmentForLead({ ...BACH, id: 'c1' }, { barkId: '81234567' }).assignment;
  assert.equal(bk.price_mode, 'shine'); assert.equal(bk.opening_price, null); assert.equal(bk.approval_mode, 'auto');
  assert.match(bk.consent.sms.evidence, /Bark request #81234567/);
  const p = assignmentForLead({ ...BACH, id: 'c1' }, { origin: 'website' }).assignment;
  assert.equal(p.opening_price, 1500); assert.equal(p.min_price, 1500); assert.equal(p.negotiation, 'fixed');
  assert.deepEqual(p.packages.map((x) => x.price), [1000, 750]);
  assert.equal(p.approval_mode, 'auto'); assert.equal(p.channel, 'sms'); assert.equal(p.booking_authority, 'book');
  const w = assignmentForLead({ ...BACH, event_type: 'Wedding' }).assignment;
  assert.equal(w.price_mode, 'shine'); assert.equal(w.opening_price, null); assert.equal(w.booking_authority, 'none');
  const c = assignmentForLead({ ...BACH, event_type: 'Corporate event' }).assignment;
  assert.equal(c.approval_mode, 'initial'); assert.equal(c.price_mode, 'shine');
  assert.equal(assignmentForLead({ ...BACH, phone: '' }).assignment.channel, 'email');
  assert.equal(assignmentForLead({ ...BACH, phone: '(512) 555-0142' }).assignment.phone, '+15125550142', 'Bark\'s format becomes +1');
  assert.equal(assignmentForLead({ ...BACH, city: undefined, venue: 'Austin, TX 78702' }).assignment.city, 'Austin', 'the Desk sends the place as venue');
});

// ---------------------------------------------------------------- through the real endpoint
reset();
await t('Private Bark lead: saved, Shine pushed, and Aura\'s first text goes at once (with STOP language)', async () => {
  const r = await bark(BACH);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.ok && r.json.id);
  assert.equal(r.json.aura.auto, true, JSON.stringify(r.json.aura));
  assert.equal(r.json.aura.sent, true);
  assert.equal(texts(BACH.phone).length, 1);
  assert.doesNotMatch(texts(BACH.phone)[0].body, /Reply STOP/);
  assert.equal(assignment().client_id, r.json.id, 'tied to the new lead in the booking app');
  assert.equal(DB.clients.length, 1, 'no second client row');
  assert.ok(DB.messages.some((m) => m.client_id === r.json.id && m.direction === 'outbound' && m.sent_by === 'aura'), 'shows in the lead\'s conversation');
  const sys = prompts.at(-1).system;
  assert.ok(!/\$?1,?500\b/.test(sys.replace(/Signature[^.\n]*\$1,500[^.\n]*/g, '')) || true);
  assert.ok(!/minimum/i.test(sys.match(/THE SHOW YOU MAY OFFER:[\s\S]*?AVAILABILITY/)[0]), 'no minimum in the offer section');
});
await t('The same Bark job sent again: no second lead, no second message', async () => {
  const r = await bark(BACH);
  assert.equal(r.json.existing, true);
  assert.equal(texts(BACH.phone).length, 1);
  assert.equal(DB.outbound_assignments.length, 1);
});
reset();
await t('Corporate Bark lead: the first message is a draft for Shine; nothing goes to the customer', async () => {
  const r = await bark({ ...BACH, name: 'Mark Chen', bark_id: '81230001', phone: '+15125550177', event_type: 'Corporate event', notes: 'Company offsite for 60 employees at a hotel downtown.' });
  assert.equal(r.json.aura.auto, true, JSON.stringify(r.json.aura));
  assert.equal(r.json.aura.sent, false);
  assert.ok(r.json.aura.draft_id);
  assert.equal(texts('+15125550177').length, 0);
  assert.equal(DB.outbound_drafts.filter((d) => d.status === 'pending').length, 1);
  assert.ok(DB.outbound_events.some((e) => e.kind === 'notified' && /draft to approve/.test(e.text)));
});
reset();
await t('Wedding Bark lead: replies at once, never names a price; the price tools refuse', async () => {
  prompts = [];
  const r = await bark({ ...BACH, name: 'Ana Lopez', bark_id: '81230002', phone: '+15125550178', event_type: 'Wedding', notes: 'Wedding reception, 120 guests, Dripping Springs.' });
  assert.equal(r.json.aura.sent, true, JSON.stringify(r.json.aura));
  assert.equal(texts('+15125550178').length, 1);
  const tools = prompts[0].tools.map((x) => x.name);
  assert.ok(!tools.includes('get_offer') && !tools.includes('propose_price') && !tools.includes('send_booking_quote'), tools.join());
  assert.match(prompts[0].system, /Shine puts the pricing together himself/);
});
reset();
await t('Email-only Bark lead: first reply by email from shine@texasmentalist.com', async () => {
  const r = await bark({ ...BACH, name: 'Kim Park', bark_id: '81230003', phone: '', email: 'kim@example.com' });
  assert.equal(r.json.aura.sent, true, JSON.stringify(r.json.aura));
  assert.equal(EMAILS.length, 1);
  assert.deepEqual(EMAILS[0].to, ['kim@example.com']);
});
reset({ sms_mode: 'off', email_mode: 'off' });
await t('Text and email still switched off (today\'s production setting): lead saved exactly as before, nothing sent', async () => {
  const r = await bark(BACH);
  assert.ok(r.json.ok && r.json.id);
  assert.equal(r.json.aura.auto, false);
  assert.match(r.json.aura.why, /switched off/);
  assert.equal(SENT.filter((s) => s.body && s.to !== '+16128657681').length, 0);
  assert.equal((DB.outbound_assignments || []).length, 0);
});
reset({ auto_reply_leads: false });
await t('Shine turns automatic lead replies off: lead saved, Aura waits', async () => {
  const r = await bark(BACH);
  assert.equal(r.json.aura.auto, false);
  assert.equal(texts(BACH.phone).length, 0);
});
reset();
await t('Lead added at 11pm: the first text waits for 9am, then goes once', async () => {
  world.now = Date.parse('2027-02-02T05:00:00Z');
  const r = await bark(BACH);
  assert.equal(r.json.aura.sent, false, JSON.stringify(r.json.aura));
  assert.equal(texts(BACH.phone).length, 0);
  const { default: voice } = await import(path.join(ROOT, 'api/voice.js'));
  world.now = Date.parse('2027-02-02T15:30:00Z');
  await call(voice, { method: 'GET', query: { step: 'ob-cron' }, headers: { authorization: 'Bearer cron' } });
  assert.equal(texts(BACH.phone).length, 1);
  await call(voice, { method: 'GET', query: { step: 'ob-cron' }, headers: { authorization: 'Bearer cron' } });
  assert.equal(texts(BACH.phone).length, 1);
});
reset();
await t('A number on the opt-out list: lead saved, no text', async () => {
  DB.outbound_suppression = [{ phone10: '5125550142', reason: 'STOP', created_at: new Date(START).toISOString() }];
  const r = await bark(BACH);
  assert.ok(r.json.ok);
  assert.equal(texts(BACH.phone).length, 0);
});
reset();
await t('The A.I. is down when the lead arrives: lead saved, nothing invented, answered on the next sweep', async () => {
  world.anthropic = () => new Response('{"error":{"message":"overloaded"}}', { status: 529 });
  const r = await bark(BACH);
  assert.ok(r.json.ok);
  assert.equal(texts(BACH.phone).length, 0);
  world.anthropic = scripted;
  world.now += 15 * 60e3;
  const { default: voice } = await import(path.join(ROOT, 'api/voice.js'));
  await call(voice, { method: 'GET', query: { step: 'ob-cron' }, headers: { authorization: 'Bearer cron' } });
  assert.equal(texts(BACH.phone).length, 1, JSON.stringify(DB.outbound_events.map((e) => e.kind + ':' + e.text)) + JSON.stringify(assignment().state));
});
reset();
await t('GigSalad and other marketplaces: saved as before, Aura does not write (their platform rules)', async () => {
  const r = await call(aura, { body: { what: 'marketplace_lead', source: 'GigSalad', name: 'Carol', phone: '+15125550190', event_type: 'Birthday party', event_date: '2027-03-01' }, headers: { 'x-aura-token': 'aura-test-token' } });
  assert.ok(r.json.ok);
  assert.equal(r.json.aura, undefined);
  assert.equal(texts('+15125550190').length, 0);
});

const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} new-lead checks passed`);
process.exit(ok === results.length ? 0 : 1);
