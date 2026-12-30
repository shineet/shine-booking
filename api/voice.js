import crypto from 'node:crypto';
import { claudeText } from '../lib/claude-text.js';
import { checkDate } from '../lib/availability.js';
import { researchEvent, worthResearching, contextFor, noteFor } from '../lib/caller-research.js';
import { createQuote, sweepQuotes, sbq } from '../lib/quotes.js';
import { PACKAGES as POLICY_PACKAGES, POLICY_VERSION, eventEligible, inServiceArea, outOfTown, travelPackageAllowed, money, resolveLineMode, inBusinessHours, FOLLOWUP, FOLLOWUP_TEMPLATES, CALLBACK_WINDOWS } from '../lib/aura-policy.js';
import { fromOutcome, canMove } from '../lib/lead-status.js';
import { checkCall, reviewCall, REVIEW_FLAGS } from '../lib/call-quality.js';
import { tokenValid } from '../lib/dashboard-token.js';
import { greetingFor } from '../lib/aura-prompt.js';
import { funnel, currentAcceptance, normalizeAcceptance, STAGES, ACCEPTANCE, OUTCOMES, STAGE_LABELS, ACCEPTANCE_LABELS, OUTCOME_LABELS } from '../lib/funnel.js';
import { assess, profitSettings, CLASS_LABELS } from '../lib/lead-score.js';
import { checkEventDate, clarifyResult } from '../lib/date-check.js';
import { recoverPayments, paymentsNeedingShine, resolvePayment } from '../lib/payments.js';
import { retrieveSession } from '../lib/stripe.js';
import { handleOutbound, openAssignmentFor } from '../lib/outbound-server.js';

// The in-call research runs after the function has answered Retell (waitUntil) and needs up to ~45 s.
export const config = { maxDuration: 60 };

// The business number's phone line (+1 737-271-5308), 2026-12-23.
//
// Why this exists: the old TwiML Bin forwarded every call straight to Shine's
// cell. His phone silences unknown callers, so the forwarded leg was "answered"
// by the phone's own voicemail within seconds, Twilio counted that as answered,
// and its recording step never ran. Callers got his personal voicemail (or
// nothing) and no lead was ever captured.
//
// What it does now:
//   1. Rings Shine with the BUSINESS number as caller ID (save it as a contact
//      and it is never silenced) and a whisper: "Business call from ... press 1".
//      Only a human pressing 1 bridges the call, so voicemail can't take it.
//   2. Not bridged -> a Claude assistant answers, says it is Shine's virtual
//      assistant, and collects name, event, date, city, guests and a callback
//      number, a few words at a time over <Gather input="speech">.
//   3. The lead is saved to clients as soon as the caller says anything, updated
//      each turn (so a caller who hangs up halfway still leaves what they said),
//      and Shine gets a push and a text with the summary at the end.
//
// The assistant never quotes prices, never confirms a date is free, never books.
//
// Conversation state rides in the action URL (?s=...), compact and capped, so no
// table or schema change is needed. Every request is checked against Twilio's
// X-Twilio-Signature before anything runs.
//
// 2026-12-24, Retell (Shine: "move it to Retell with Aura's voice"): when he does
// not take the call, it now goes to Aura on Retell (ElevenLabs "Lily", natural
// turn-taking) through Dial to SIP URI: register the call, then <Dial><Sip>.
// The Claude <Gather> assistant above stays as the fallback whenever Retell is
// not configured, the register fails, or the SIP leg fails. After the call,
// Retell posts call_analyzed to ?step=retell; the call is then read back from
// Retell's API with our key (the payload itself is not trusted), and the lead,
// transcript, text and push are made exactly as before.

const SHINE_CELL = '+16128657681';
const BUSINESS = '+17372715308';
const VOICE = 'Polly.Joanna-Neural';
const MODEL = 'claude-opus-5-5';
const RETELL_KEY = process.env.RETELL_API_KEY || '';
const RETELL_AGENT = process.env.RETELL_LINE_AGENT || '';
const MAX_TURNS = 10;          // caller turns before the assistant wraps up regardless
const STATE_CAP = 2400;        // chars of encoded state; oldest exchanges dropped past this

const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const say = (t) => `<Say voice="${VOICE}">${esc(t)}</Say>`;
const twiml = (inner) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

function last10(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}
function prettyNumber(phone) {
  const t = last10(phone);
  return t.length === 10 ? `+1 ${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}` : String(phone || 'Unknown caller');
}
// Read out a number digit by digit in the whisper ("5 1 2, 5 8 9, ...").
function spokenNumber(phone) {
  const t = last10(phone);
  if (t.length !== 10) return 'an unknown number';
  return [t.slice(0, 3), t.slice(3, 6), t.slice(6)].map((g) => g.split('').join(' ')).join(', ');
}

// ---- Twilio signature -------------------------------------------------------
// HMAC-SHA1 over the full URL Twilio requested plus every POST param sorted by
// name (name immediately followed by value), keyed by the auth token, base64.
function publicUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `https://${host}${req.url}`;
}
function signatureOk(req) {
  const sig = req.headers['x-twilio-signature'];
  const token = process.env.TWILIO_TOKEN;
  if (!sig || !token) return false;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const data = Object.keys(body).sort().reduce((acc, k) => acc + k + (Array.isArray(body[k]) ? body[k].join('') : String(body[k] ?? '')), publicUrl(req));
  const want = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
  const a = Buffer.from(want), b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- state in the URL -------------------------------------------------------
// { f: fields, h: [[who, text], ...], n: caller turns, e: empty replies in a row, c: client id }
function readState(q) {
  try { return JSON.parse(Buffer.from(String(q || ''), 'base64url').toString('utf8')) || {}; } catch { return {}; }
}
function writeState(st) {
  const s = { f: st.f || {}, h: (st.h || []).map(([w, t]) => [w, String(t).slice(0, 300)]), n: st.n || 0, e: st.e || 0, c: st.c || null, k: st.k || '' };
  let out = Buffer.from(JSON.stringify(s)).toString('base64url');
  while (out.length > STATE_CAP && s.h.length > 2) { s.h.splice(0, 2); out = Buffer.from(JSON.stringify(s)).toString('base64url'); }
  return out;
}

// ---- Supabase ---------------------------------------------------------------
const SB = () => ({ apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, 'Content-Type': 'application/json' });
async function sb(path, init = {}) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...SB(), ...(init.headers || {}) } });
  const text = await r.text();
  if (!r.ok) { console.error('voice supabase', r.status, path.split('?')[0], text.slice(0, 300)); return null; }
  try { return text ? JSON.parse(text) : []; } catch { return []; }
}
async function findClient(phone) {
  const ten = last10(phone);
  if (ten.length !== 10) return null;
  const rows = await sb(`clients?phone=eq.${encodeURIComponent(phone)}&select=id,name,phone,email,event_date,event_type,guests,venue,notes&order=last_activity.desc.nullslast&limit=1`)
            || [];
  if (rows[0]) return rows[0];
  const loose = await sb(`clients?phone=ilike.${encodeURIComponent(`*${ten.slice(0, 3)}*${ten.slice(3, 6)}*${ten.slice(6)}`)}&select=id,name,phone,email,event_date,event_type,guests,venue,notes&order=last_activity.desc.nullslast&limit=1`) || [];
  return loose[0] || null;
}
const isPlaceholderName = (n) => !n || /^\+?[\d\s()-]+$/.test(n) || n === 'Unknown sender' || n === 'Unknown caller';

// Fill what the caller told us. Never overwrites a real name or a field Shine already has.
async function saveLead(st, from) {
  const f = st.f || {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(f.event_date || '') && !isNaN(Date.parse(f.event_date)) ? f.event_date : null;
  const callback = f.callback && last10(f.callback).length === 10 ? f.callback : null;
  const tag = `[call ${st.sid || ''}]`;
  const noteLine = [`${tag} Phone call (assistant)`, f.city && `City: ${f.city}`, callback && last10(callback) !== last10(from) && `Call back on: ${prettyNumber(callback)}`, f.notes].filter(Boolean).join(' | ');
  // A record removed or merged during the call (the id from call start is gone) falls back to the number, so one call
  // never makes a new lead on every tool call (2026-12-29: one test call made three).
  let client = (st.c ? ((await sb(`clients?id=eq.${st.c}&select=id,name,phone,email,event_date,event_type,guests,venue,notes&limit=1`)) || [])[0] : null) || await findClient(from);
  if (!client) {
    const row = { name: f.name || prettyNumber(from), phone: from, status: 'new', lead_source: 'Phone call', last_channel: 'sms',
      last_activity: new Date().toISOString(), email: f.email || null, event_type: f.event_type || null, event_date: date,
      guests: f.guests || null, venue: f.venue || null, notes: noteLine };
    const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ''));
    let made = await sb('clients', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify([clean(row)]) });
    if (!Array.isArray(made) || !made[0]) {
      // A refused column must never lose the lead: keep the core, fold the rest into notes.
      const extra = [row.event_type && `Event: ${row.event_type}`, row.guests && `Guests: ${row.guests}`, row.venue && `Where: ${row.venue}`].filter(Boolean).join(' | ');
      made = await sb('clients', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify([clean({ name: row.name, phone: from, status: 'new', lead_source: 'Phone call', last_activity: row.last_activity, event_date: date, notes: [noteLine, extra].filter(Boolean).join('\n') })]) });
    }
    client = Array.isArray(made) ? made[0] || null : null;
    if (client) client._new = true;
    return client;
  }
  const patch = { last_activity: new Date().toISOString() };
  if (f.name && isPlaceholderName(client.name)) patch.name = f.name;
  if (f.email && !client.email) patch.email = f.email;
  if (f.event_type && !client.event_type) patch.event_type = f.event_type;
  if (date && !client.event_date) patch.event_date = date;
  if (f.guests && !client.guests) patch.guests = f.guests;
  if (f.venue && !client.venue) patch.venue = f.venue;
  // One "Phone call" line per call, rewritten each turn rather than appended.
  const kept = String(client.notes || '').split('\n').filter((l) => !l.includes(tag)).join('\n');
  patch.notes = [kept, noteLine].filter(Boolean).join('\n').slice(-6000);
  await sb(`clients?id=eq.${client.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  return { ...client, ...patch };
}

async function pushShine(title, body, clientId) {
  try { const { notify } = await import('../lib/apns.js'); await notify({ title, body, data: clientId ? { clientId } : undefined }); }
  catch (e) { console.error('voice push', e.message); }
}
async function textShine(body) {
  try {
    const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
      method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: SHINE_CELL, From: process.env.TWILIO_FROM || BUSINESS, Body: body.slice(0, 1500) }),
    });
    if (!r.ok) console.error('voice text', r.status, (await r.text()).slice(0, 200));
  } catch (e) { console.error('voice text', e.message); }
}

// ---- the assistant ----------------------------------------------------------
function systemPrompt(from, known) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const weekday = new Date().toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
  return `You are the virtual assistant answering the phone for Shine Thankappan, "Shine the Mentalist", a corporate mentalist and magician based in Austin, Texas. Shine could not take this call. Today is ${weekday} ${today}. The caller's number is ${prettyNumber(from)}.${known ? ` This number belongs to a client already on file: ${known}.` : ''}

Your job is to take the details so Shine can call back, the way a friendly, efficient receptionist would. You are talking on the phone, so:
- Each reply is one or two short spoken sentences, about 30 words at most. Ask one question at a time. No lists, no symbols, no emoji, no markdown.
- Collect, in a natural order, only what the caller has not already given: their name; the kind of event (corporate, party, wedding, school and so on); the date; the city or venue; roughly how many guests; and the best number to call back (if they say "this number", use the caller's number). An email address is welcome but optional.
- If they are not booking (an existing client with a question, a vendor, anything else), take a short message and their name instead.
- Never quote prices or fees, never say whether a date is free, never promise or book anything. If asked, say Shine will cover that when he calls back, usually the same day.
- If asked whether you are a person, say you are Shine's virtual assistant.
- When you have what you need, or the caller wants to finish, read back the key details in one sentence, say Shine will call them back soon, say goodbye, and set done to true.
- If the caller is clearly a robocall, a sales pitch to Shine, or abusive, say a brief goodbye and set done to true with spam true.

Return JSON only. "fields" holds everything learned so far in the whole call (repeat earlier values): event_date as YYYY-MM-DD when a real date is known (resolve "next Friday" against today), otherwise leave it out and put the caller's words in notes. "notes" is a short summary of anything else useful, such as the message they left or what they want.`;
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['say', 'done', 'spam', 'fields'],
  properties: {
    say: { type: 'string' },
    done: { type: 'boolean' },
    spam: { type: 'boolean' },
    fields: {
      type: 'object',
      additionalProperties: false,
      required: [],
      properties: {
        name: { type: 'string' }, event_type: { type: 'string' }, event_date: { type: 'string' }, city: { type: 'string' },
        venue: { type: 'string' }, guests: { type: 'string' }, callback: { type: 'string' }, email: { type: 'string' }, notes: { type: 'string' },
      },
    },
  },
};

async function askClaude(st, from, known) {
  const messages = [];
  for (const [who, text] of st.h || []) {
    const role = who === 'a' ? 'assistant' : 'user';
    if (messages.length && messages[messages.length - 1].role === role) messages[messages.length - 1].content += `\n${text}`;
    else messages.push({ role, content: text });
  }
  if (!messages.length || messages[0].role !== 'user') messages.unshift({ role: 'user', content: '(the call connects)' });
  if (messages[messages.length - 1].role !== 'user') messages.push({ role: 'user', content: '(silence)' });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 9000); // Twilio gives a webhook 15 s
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 1500,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        fallbacks: 'default',
        system: systemPrompt(from, known),
        messages,
      }),
    });
    const data = await r.json();
    if (!r.ok) { console.error('voice claude', r.status, JSON.stringify(data).slice(0, 300)); return null; }
    if (data.stop_reason === 'refusal') { console.error('voice claude refusal', data.stop_details?.category); return null; }
    const out = JSON.parse(claudeText(data));
    if (!out || typeof out.say !== 'string' || !out.say.trim()) return null;
    return out;
  } catch (e) { console.error('voice claude', e.name === 'AbortError' ? 'timed out' : e.message); return null; }
  finally { clearTimeout(timer); }
}

function gather(base, st, prompt) {
  const action = esc(`${base}?step=talk&s=${writeState(st)}`);
  return `<Gather input="speech" action="${action}" method="POST" speechTimeout="auto" speechModel="phone_call" enhanced="true" language="en-US" actionOnEmptyResult="true" timeout="6">${say(prompt)}</Gather>`
    + `<Redirect method="POST">${action}</Redirect>`;
}

function retellCard({ f, from, pick, premium, linkSent }) {
  const callback = f.callback && last10(f.callback).length === 10 && last10(f.callback) !== last10(from) ? f.callback : from;
  const kind = pick('client_kind');
  const forWho = pick('guest_of_honor');
  const honorName = forWho.split(/[,(]/)[0].trim();
  const honorWho = forWho.split(',')[0].trim();              // "Alice (daughter)"
  const honorAbout = forWho.split(',').slice(1).join(',').trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(f.event_date || '') ? new Date(`${f.event_date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : (f.event_date || '');
  const where = [f.venue, f.city].filter(Boolean).filter((v, i, a) => a.findIndex((x) => x.toLowerCase().includes(v.toLowerCase()) || v.toLowerCase().includes(x.toLowerCase())) === i).join(', ');
  const ds = pick('date_status');
  let next = '';
  if (premium) next = `NEXT: send the Premium booking form (${'$'}2,000 to ${'$'}2,500, your price). Aura told them it is coming.`;
  else if (linkSent) next = `DONE: booking link sent${pick('quote') ? ` (${pick('quote').replace(/,? ?link sent/i, '')})` : ''}. Booked once the deposit is paid.`;
  else if (kind === 'corporate') next = 'NEXT: corporate, call them back (Aura gave no price or date).';
  else next = 'NEXT: call them back.';
  const lines = [
    `Aura took a call${kind ? ` (${kind})` : ''}`,
    '',
    `${f.name || 'Name not given'} · ${prettyNumber(callback)}`,
    [f.event_type && (f.event_type.charAt(0).toUpperCase() + f.event_type.slice(1)), honorName && `for ${honorName}`, pick('company') && `· ${pick('company')}`].filter(Boolean).join(' ') || null,
    [day, where, f.guests && `${f.guests} guests`].filter(Boolean).join(' · ') || null,
    ds && ds !== 'unchecked' ? `Date: ${ds}` : null,
    pick('event_format') ? `Format: ${pick('event_format')}` : null,
    '',
    next,
    (pick('quote') && !linkSent && !premium) ? `Quoted: ${pick('quote')}` : null,
    pick('performance_wanted') && !premium && !linkSent ? `Wants: ${pick('performance_wanted')}` : null,
    [pick('interest') && `Interest: ${pick('interest')}`, pick('heard_from') && `Found you: ${pick('heard_from')}`].filter(Boolean).join(' · ') || null,
    honorAbout ? `About ${honorWho}: ${honorAbout}` : null,
    pick('email') ? `Email: ${pick('email')}` : null,
  ];
  return lines.filter((l) => l !== null && l !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '');
}

function summaryText(st, from) {
  if (st.card) return st.card;
  const f = st.f || {};
  const bits = [f.name || prettyNumber(from), f.event_type, f.event_date, f.city || f.venue, f.guests && `${f.guests} guests`].filter(Boolean).join(', ');
  const cb = f.callback && last10(f.callback).length === 10 && last10(f.callback) !== last10(from) ? ` Call back on ${prettyNumber(f.callback)}.` : ` Number ${prettyNumber(from)}.`;
  return `Missed business call, the assistant took it: ${bits}.${cb}${f.notes ? ` ${f.notes}` : ''}`;
}

// ---- Retell (Aura's voice) -------------------------------------------------
async function retell(method, path, body, ms = 6000) {
  const r = await fetch(`https://api.retellai.com${path}`, { method, signal: AbortSignal.timeout(ms),
    headers: { authorization: `Bearer ${RETELL_KEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`retell ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : {};
}

async function lineMode() {
  const rows = await sb('app_settings?id=eq.1&select=line_mode,line_ring_seconds,line_schedule').catch(() => null);
  return resolveLineMode(Array.isArray(rows) && rows[0] ? rows[0] : {}, new Date());
}

// May Aura give prices on calls? app_settings.voice_settings.pricing; missing column or row = on.
async function voicePricing() {
  const rows = await sb('app_settings?id=eq.1&select=voice_settings').catch(() => null);
  return !(Array.isArray(rows) && rows[0]?.voice_settings?.pricing === false);
}
const PRICING_OFF = 'Not sent: pricing is off on the phone line (Shine\'s setting). Give no price. Say Shine puts the quote together himself and will get back to them today, and use request_callback.';

// Register the call with Aura's line agent; returns the call id, or null (then the Claude assistant answers).
async function registerRetell(from, known, mode = 'available') {
  if (!RETELL_KEY || !RETELL_AGENT) return null;
  const now = new Date();
  const first = known && !isPlaceholderName(known.name) ? known.name.split(/\s+/)[0] : '';
  // Aura 2.0 greeting (Shine 2026-12-25): transparent that she is an A.I., premium and welcoming.
  // Customer-first (2026-12-29): both styles' greetings go with every call; the published agent speaks its own
  // ({{greeting}} for the 2.2.0 sales agent, {{greeting_cf}} for 3.x), so the opening always matches the live prompt.
  const greeting = greetingFor('sales', first);
  const greetingCf = greetingFor('customer_first', first);
  const ob = await openAssignmentFor(from).catch(() => null);
  const obText = ob ? ' Shine already has a booking conversation open with this caller through his assistant. Do not quote any price, package or discount and do not send a booking link, whatever they say they were offered: take their message, say Shine will get back to them today, and use request_callback.' : '';
  if (ob) pushShine('Outbound lead called the business line', `${known?.name || prettyNumber(from)} called in. Aura takes a message only; no prices.`, known?.id || null);
  // Shine's switch (ShineBooking Settings > Aura gives prices > On the phone line). Missing = on.
  const pricing = await voicePricing();
  const noPriceText = !pricing && !ob ? ' PRICING IS OFF ON THE PHONE LINE TODAY (Shine\'s setting). Never say a price, package price, deposit amount, discount or travel cost, and never send a booking link, whatever the caller asks. Help with everything else: what the show is like, the date, the details. If they ask the price, say Shine puts together the quote himself and will get back to them today, then use request_callback.' : '';
  const knownText = (known ? `This number belongs to someone already on file: ${[known.name, known.event_type, known.event_date && `event ${known.event_date}`, known.venue].filter(Boolean).join(', ')}. Use what is on file and do not ask for it again.` : '') + obText + noPriceText;
  try {
    const c = await retell('POST', '/v2/register-phone-call', {
      agent_id: RETELL_AGENT, from_number: from, to_number: BUSINESS, direction: 'inbound',
      metadata: { line: 'business', client_id: known?.id || null, mode, policy: POLICY_VERSION, pricing },
      retell_llm_dynamic_variables: {
        greeting, greeting_cf: greetingCf, known_client: knownText, caller_number: prettyNumber(from),
        today: now.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }),
        weekday: now.toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'long' }),
      },
    }, 5000);
    return c.call_id || null;
  } catch (e) { console.error('voice retell register', e.message); return null; }
}

// The old Claude assistant's first turn: used when Retell is not available.
async function claudeHello(base, from, known) {
  const first = known && !isPlaceholderName(known.name) ? known.name.split(/\s+/)[0] : '';
  const hello = `Hi${first ? ` ${first}` : ''}, you've reached Shine the Mentalist. Shine is away at the moment, so this is his virtual assistant. I can take your details and have him call you back. Who am I speaking with, and what's the event?`;
  const st = { f: {}, h: [['a', hello]], n: 0, e: 0, c: known?.id || null, k: known && !isPlaceholderName(known.name) ? known.name : '' };
  return gather(base, st, hello);
}

// A function Aura calls during a live call (Retell custom function). Only check_availability exists. The request
// is trusted only if Retell says that call is live on our line agent right now.
async function retellFn(body) {
  const id = String(body?.call?.call_id || '');
  if (!/^[\w-]{6,80}$/.test(id) || !RETELL_KEY) return { result: 'Not available right now. Take their details; Shine will confirm the date.' };
  const c = await retell('GET', `/v2/get-call/${encodeURIComponent(id)}`, null, 4000).catch(() => null);
  if (!c || c.agent_id !== RETELL_AGENT || !['ongoing', 'registered'].includes(c.call_status)) return { result: 'Not available right now. Take their details; Shine will confirm the date.' };
  if (body?.name === 'send_booking_link') return sendBookingLink(c, body.args || {});
  if (body?.name === 'request_premium') return requestPremium(c, body.args || {});
  if (body?.name === 'request_callback') return requestCallback(c, body.args || {});
  if (body?.name === 'request_travel_booking') return requestTravelBooking(c, body.args || {});
  if (body?.name === 'send_summary') return sendSummary(c, body.args || {});
  if (body?.name !== 'check_availability') return { result: 'Unknown function.' };
  // Event-context search (company or venue only) starts with the date check, in the background.
  if (worthResearching(body.args || {})) {
    const job = researchJob(c, body.args).catch((e) => console.error('voice research job', e.message));
    const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else job.then(() => {});
  }
  const gate = dateGate(body?.args || {});
  if (!gate.ok) { console.log('voice fn check_availability clarify', gate.problems.map((x) => x.code).join(',')); return { result: clarifyResult(gate), status: 'clarify' }; }
  const date = gate.date;
  // A real person takes a moment to look at a calendar: never answer in the same breath as "let me check" (Shine 2026-12-24).
  const t0 = Date.now();
  const startTime = gate.startTime || '';
  const r = await checkDate(sb, date, { startTime, minutes: 60 });
  const wait = 2600 - (Date.now() - t0);
  if (wait > 0 && !process.env.VOICE_TEST) await new Promise((ok) => setTimeout(ok, wait));
  const say = {
    away: 'AWAY: Shine is travelling and not available on that date. Tell them kindly, and ask if another date could work.',
    hold: 'HOLD: something is on Shine\'s calendar that day. Never say what. Say something like: "It looks like Shine may have something on his calendar that day. I\'ll have him check and confirm back to you." Then carry on taking the details.',
    free: r.sharedDay ? 'FREE: Shine has another booking that day but there is enough time around this start time. You may say he looks free at that time.' : 'FREE: Shine is free on that date. You may tell them he looks free that day.',
    unknown: 'UNKNOWN: the calendar could not be checked. Do not say whether the date is free; Shine will confirm.',
  }[r.status] || 'UNKNOWN';
  // Out of town (Shine 2026-12-27, after a San Antonio caller was quoted for a date he had already booked): the calendar is
  // checked so a taken date is caught, but a free date is never promised; Shine confirms availability and travel himself.
  const city = String(body?.args?.city || '');
  if (city && outOfTown(city)) {
    const inThatCity = r.status === 'away' && [...(r.reasons || []), ...(r.notes || [])].some((x) => String(x).toLowerCase().includes(city.toLowerCase().split(',')[0].trim()));
    const ootSay = (r.status === 'away' && !inThatCity)
      ? 'TAKEN: Shine already has a commitment that day. Never say what it is. Say: "Shine already has a commitment that day. Is there another date that could work?" If they have no other date, offer to have Shine get back to them.'
      : r.status === 'hold'
        ? 'HOLD: something is already on Shine\'s calendar that day. Never say what. Say: "It looks like Shine may already have something that day. I\'ll have him check and confirm back to you." Then ask whether another date could also work.'
        : 'NOTED: do not say whether the date is free or busy. Carry on, and say Shine will confirm his availability.';
    console.log('voice fn check_availability out-of-town', date, startTime || '-', r.status, inThatCity ? 'in-city' : '');
    return { result: `${ootSay} The date is ${gate.spoken}: say it back with the weekday so they can correct you.`, status: r.status === 'away' && !inThatCity ? 'taken' : r.status === 'hold' ? 'hold' : 'noted', date, spoken: gate.spoken };
  }
  console.log('voice fn check_availability', date, startTime || '-', r.status);
  return { result: `${say} The date is ${gate.spoken}: say it back with the weekday so they can correct you.`, status: r.status, date, spoken: gate.spoken };
}

// Research while the call goes on: the result is pushed into the live call as background for Aura (Retell
// update-live-call, no reply triggered) and kept on the lead as one "[research ...]" line for Shine.
const researched = new Set();
async function researchJob(call, a) {
  if (researched.has(call.call_id)) return;
  researched.add(call.call_id);
  const from = call.from_number || '';
  const lead = { name: String(a.name || '').slice(0, 80), company: String(a.company || '').slice(0, 120), venue: String(a.venue || '').slice(0, 120),
    event_type: String(a.event_type || '').slice(0, 80), city: String(a.city || '').slice(0, 80) };
  const r = await researchEvent(lead);
  if (!r) { console.log('voice research: nothing'); return; }
  console.log('voice research', r.corporate, r.venue_type, r.confidence);
  try {
    await retell('PATCH', `/v2/update-live-call/${encodeURIComponent(call.call_id)}`, { call_control: { additional_context: contextFor(r), trigger_response: false } }, 6000);
  } catch (e) { console.error('voice research inject', e.message); }
  // On the lead for Shine (made now if it is not there yet; the end-of-call save fills the rest).
  const rid = String(call.call_id).slice(-10);
  const client = await saveLead({ f: { name: lead.name, event_type: lead.event_type }, sid: rid, c: call.metadata?.client_id || null }, from).catch(() => null);
  if (client?.id) {
    const tag = `[research ${rid}]`;
    const kept = String(client.notes || '').split('\n').filter((l) => !l.includes(tag)).join('\n');
    await sb(`clients?id=eq.${client.id}`, { method: 'PATCH', body: JSON.stringify({ notes: [kept, noteFor(r, tag)].filter(Boolean).join('\n').slice(-6000) }) });
  }
}

// Aura closes a private party (Aura 2.0): the server makes a quote (lib/quotes.js) and texts a link that carries
// only its random id. Price, deposit and package come from lib/aura-policy.js, never from the model's words, and
// Stripe charges what the quote row says. Checked here, whatever the prompt says: an auto package, an eligible event,
// a private payer, inside the service area, the date (and start time) FREE, at most two links per call.
const linksSent = new Map();   // call id -> count, per warm instance; the quotes table is the durable record
async function sendBookingLink(call, a) {
  if (call.metadata?.pricing === false) return { result: PRICING_OFF };
  const key = String(a.package || '');
  const pkg = POLICY_PACKAGES[key];
  const type = String(a.event_type || '').toLowerCase();
  const city = String(a.city || '').trim();
  const from = call.from_number || '';
  if (!pkg || !pkg.auto) return { result: 'Not sent: only deluxe, deluxe30 or signature can be booked by link. Premium goes through request_premium.' };
  const gate = dateGate(a);
  if (!gate.ok) return { result: `Not sent. ${clarifyResult(gate)}` };
  const date = gate.date;
  const startTime = gate.startTime || '';
  if (!eventEligible(type)) return { result: 'Not sent: online booking is only for private birthday, bachelorette and bachelor parties. Tell them Shine will call them back to plan it with them.' };
  if (String(a.paid_by || '') !== 'person' || String(a.company || '').trim()) return { result: 'Not sent: a company is involved, so this is a corporate event. No price or booking: tell them Shine will call them back.' };
  if (outOfTown(city)) return { result: travelPackageAllowed(key)
    ? `Not sent: out-of-town bookings are confirmed by Shine first. Give the Signature price (travel expenses may apply, which Shine confirms). If they are receptive, offer to have Shine confirm his availability and send the exact quote; only if they say yes, use request_travel_booking with permission "yes". Do not mention the location as the reason.`
    : `Not sent: out of town Shine offers the Signature Experience or Premium only (travel expenses may apply, Shine confirms); Deluxe is Austin only. Tell them kindly and offer Signature.` };
  if (!inServiceArea(city)) return { result: 'Not sent: ask which city or area the party is in first.' };
  if (last10(from).length !== 10) return { result: 'Not sent: no number to text. Tell them Shine will text the link.' };
  const n = linksSent.get(call.call_id) || 0;
  if (n >= 2) return { result: 'Already sent twice. Tell them to check their messages; Shine can resend it.' };
  const avail = await checkDate(sb, date, { startTime, minutes: pkg.minutes });
  if (avail.status !== 'free') return { result: `Not sent: the date is ${avail.status === 'hold' ? 'not confirmed' : avail.status}, so Shine must confirm it first. Tell them Shine will be in touch to confirm the date.` };
  const name = String(a.name || '').trim().slice(0, 60);
  const honor = String(a.guest_of_honor || '').trim().slice(0, 60);
  const st = { f: { name, event_type: type, event_date: date, guests: String(a.guests || '').replace(/[^\d-]/g, '').slice(0, 9), city: city.slice(0, 60),
    notes: `Aura sent the ${pkg.name} link at ${money(pkg.price)}, 50% deposit${startTime ? `, start ${startTime}` : ''}${honor ? `. Guest of honor: ${honor}` : ''}` }, sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null };
  const client = await saveLead(st, from).catch((e) => (console.error('voice link lead', e.message), null));
  if (!client?.id) return { result: 'Not sent: the booking app could not be reached. Tell them Shine will text the link shortly.' };
  if (/Event context \(web, high confidence\): corporate yes/.test(String(client.notes || '')) || /\bcorporate\b/i.test(String(client.event_type || ''))) {
    return { result: 'Not sent: this looks like a corporate event. No price or booking: tell them Shine will call them back.' };
  }
  let quote;
  try {
    // sms_consent: the caller said yes to this text (the tool is only used after "Shall I text you the booking link?").
    // The agent live today does not send `permission`; its links get no automatic follow-ups.
    quote = await createQuote({ clientId: client.id, pkgKey: key, eventType: type, eventDate: date, startTime, city, honor, callId: call.call_id, smsConsent: String(a.permission || '') === 'yes' });
  } catch (e) {
    console.error('voice quote', e.message);
    return { result: 'Not sent: the booking system had a problem. Tell them Shine will text the link shortly.' };
  }
  // The caller changed the date or package during this call: the earlier link from THIS call stops working, so they
  // never hold two live links. Only open ones; a checkout in progress is left alone.
  await sbq(`quotes?call_id=eq.${encodeURIComponent(call.call_id)}&status=eq.open&id=neq.${quote.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'void', updated_at: new Date().toISOString() }) }).catch(() => {});
  const link = `https://shine-booking.vercel.app/pricing.html?qt=${quote.id}`;
  const first = name.split(/\s+/)[0];
  const text = `Hi${first ? ` ${first}` : ''}, this is Aura, Shine the Mentalist's assistant. Here is the ${pkg.name} (${pkg.minutes} minutes) we talked about for ${humanDay(date)}, ${money(pkg.price)}: ${link}\nA ${money(quote.deposit)} deposit (50%) reserves your date once it goes through. Questions? Just reply here.`;
  const ok = await textTo(from, text);
  if (!ok) { await sbq(`quotes?id=eq.${quote.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'void' }) }).catch(() => {}); return { result: 'Not sent: the text failed. Tell them Shine will text the link shortly.' }; }
  linksSent.set(call.call_id, n + 1);
  await sb('messages', { method: 'POST', body: JSON.stringify([{ client_id: client.id, channel: 'sms', direction: 'outbound', status: 'sent', to_address: from, content: text, sent_by: 'aura_voice' }]) });
  await setLead(client.id, { lead_status: 'quote_sent', quoted_package: key, quoted_price: pkg.price, event_time: startTime || null, owner: 'aura',
    next_action: 'Booking link sent; Aura follows up at 24h and 72h if unpaid', next_action_at: new Date(Date.now() + FOLLOWUP.linkSteps[0] * 3600e3).toISOString(), last_contact_at: new Date().toISOString() });
  await setLeadClass(client.id, 'private');
  pushShine('Aura sent a booking link', `${name || prettyNumber(from)}: ${pkg.name} ${money(pkg.price)} for ${humanDay(date)}. Booked once the deposit is paid.`, client.id);
  console.log('voice fn send_booking_link', key, pkg.price, date, quote.id.slice(0, 8));
  return { result: `SENT: the link for the ${pkg.name} at ${money(pkg.price)} for ${gate.spoken} is on its way to their phone. Tell them it has been sent, and that the date is booked only once the 50% deposit of ${money(quote.deposit)} goes through and they get the confirmation. Do not say it is booked now.` };
}

// Structured lead fields (Aura 2.0 columns). Never downgrades a confirmed booking; silent before the migration.
async function setLead(clientId, fields) {
  if (!clientId) return;
  try {
    const cur = await sbq(`clients?id=eq.${clientId}&select=lead_status&limit=1`);
    const now = cur[0]?.lead_status || null;
    const f = { ...fields };
    if (f.lead_status && !canMove(now, f.lead_status)) delete f.lead_status;
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
    if (Object.keys(clean).length) await sbq(`clients?id=eq.${clientId}`, { method: 'PATCH', body: JSON.stringify(clean) });
  } catch (e) { console.error('voice lead fields', e.message); }
}

// Lead class (2026-12-25 stabilization): what KIND of lead this is, kept apart from lead_status, so a later callback or
// "not ready" never hides that it is a corporate or Premium opportunity. Only ever moves up.
const CLASS_RANK = { private: 1, travel: 2, premium: 3, corporate: 4 };
async function setLeadClass(clientId, cls) {
  if (!clientId || !CLASS_RANK[cls]) return;
  try {
    const cur = (await sbq(`clients?id=eq.${clientId}&select=lead_class&limit=1`))[0]?.lead_class || null;
    if ((CLASS_RANK[cur] || 0) >= CLASS_RANK[cls]) return;
    await sbq(`clients?id=eq.${clientId}`, { method: 'PATCH', body: JSON.stringify({ lead_class: cls }) });
  } catch (e) { console.error('voice lead class', e.message); }
}

// Things Shine must act on (callbacks, Premium, out of town, corporate) are rows in `callbacks`, one per call and kind.
// A repeated tool call in the same conversation updates that row instead of making a second one or a second alert.
// Returns 'new' | 'updated' | 'nolog' (table missing: behave as before, alert once per warm instance).
const requestSeen = new Set();
async function upsertRequest(call, kind, fields) {
  const row = { call_id: call.call_id, kind, status: 'requested', ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== '')) };
  try {
    await sbq('callbacks', { method: 'POST', body: JSON.stringify(row) });
    return 'new';
  } catch (e) {
    if (e.status === 409 || /duplicate key|23505/.test(e.body || '')) {
      const { call_id, kind: k, status, ...rest } = row;
      if (Object.keys(rest).length) await sbq(`callbacks?call_id=eq.${encodeURIComponent(call.call_id)}&kind=eq.${kind}`, { method: 'PATCH', body: JSON.stringify({ ...rest, updated_at: new Date().toISOString() }) }).catch(() => {});
      return 'updated';
    }
    console.error('voice request row', e.message);
    const key = `${call.call_id}|${kind}`;
    if (requestSeen.has(key)) return 'updated';
    requestSeen.add(key);
    return 'nolog';
  }
}

// The date gate every date-using tool runs first (lib/date-check.js). The caller's own words (weekday_said, date_said,
// time_said) are optional, so the agent that is live today, which does not send them, still gets the basic checks.
function dateGate(a) {
  return checkEventDate({ date: String(a.date || '').trim(), weekday_said: a.weekday_said, date_said: a.date_said, start_time: String(a.start_time || '').trim(), time_said: a.time_said }, new Date());
}

// Out of town (Shine 2026-12-25, travel wording 2026-12-27): Signature taken as a request; travel expenses MAY apply, Shine decides, confirms and sends the link.
async function requestTravelBooking(call, a) {
  if (call.metadata?.pricing === false) return { result: PRICING_OFF };
  const key = String(a.package || '');
  const pkg = POLICY_PACKAGES[key];
  const type = String(a.event_type || '').toLowerCase();
  const date = String(a.date || '').trim();
  const city = String(a.city || '').trim();
  const from = call.from_number || '';
  const tc = outOfTown(city);
  if (!tc) return { result: inServiceArea(city) ? 'Not taken: this is in the Austin area, so use send_booking_link.' : 'Not taken: ask which city the party is in first.' };
  if (!pkg || !travelPackageAllowed(key) || !pkg.auto) return { result: 'Not taken: outside Austin only the Signature Experience can be requested here; Premium goes through request_premium.' };
  if (!eventEligible(type)) return { result: 'Not taken: only private birthday, bachelorette and bachelor parties. Tell them Shine will follow up to plan it with them.' };
  if (String(a.paid_by || '') !== 'person' || String(a.company || '').trim()) return { result: 'Not taken: a company is involved, so this is corporate. No price: tell them Shine will follow up.' };
  // 2.1.0: only with the caller's yes to Shine sending the exact quote (a pricing-only caller gets no task and no contact).
  if (String(a.permission || '') !== 'yes') return { result: 'Not taken: first ask whether they would like Shine to confirm his availability and send an exact quote. Only if they say yes, use this with permission "yes".' };
  const contact = ['text', 'call', 'email'].includes(String(a.contact_method || '')) ? String(a.contact_method) : '';
  if (date) { const g = dateGate(a); if (!g.ok) return { result: clarifyResult(g) }; }
  const startTime = String(a.start_time || '').trim();
  const avail = /^\d{4}-\d{2}-\d{2}$/.test(date) ? await checkDate(sb, date, { startTime, minutes: pkg.minutes }) : { status: 'unknown' };
  const name = String(a.name || '').trim().slice(0, 60);
  const honor = String(a.guest_of_honor || '').trim().slice(0, 60);
  const note = `OUT OF TOWN quote requested: ${pkg.name} ${money(pkg.price)} (Aura said travel expenses MAY apply, you confirm), in ${city}${date ? `, ${date}` : ', no date yet'}${startTime ? `, start ${startTime}` : ''}. They agreed to you confirming availability and sending the exact quote${contact ? ` by ${contact}` : ''}. Date check: ${avail.status}.${honor ? ` Guest of honor: ${honor}.` : ''}`;
  const job = (async () => {
    const st = { f: { name, event_type: type, event_date: date, city: city.slice(0, 60), guests: String(a.guests || '').replace(/[^\d-]/g, '').slice(0, 9), notes: note,
      email: /@/.test(String(a.email || '')) ? String(a.email).slice(0, 120) : undefined }, sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null };
    const client = await saveLead(st, from).catch(() => null);
    if (client?.id) await setLead(client.id, { lead_status: 'qualified', owner: 'shine', quoted_package: key, quoted_price: pkg.price, event_time: startTime || null,
      next_action: `Confirm availability${date ? ` for ${date}` : ''} and send the exact quote (any travel expenses are your call) for ${city}${contact ? ` by ${contact}` : ''}`, next_action_at: new Date().toISOString(), last_contact_at: new Date().toISOString() });
    if (client?.id) await setLeadClass(client.id, 'travel');
    const seen = await upsertRequest(call, 'travel', { client_id: client?.id || null, phone: from, topic: note.slice(0, 200), slot_start: null });
    if (seen === 'updated') return;
    await pushShine('Out of town quote requested', `${name || prettyNumber(from)}: ${pkg.name} ${money(pkg.price)} in ${city} (travel: your call)${date ? `, ${humanDay(date)}` : ''}${avail.status !== 'free' ? ` (date ${avail.status})` : ''}${contact ? `, wants it by ${contact}` : ''}. Aura said you would confirm.`, client?.id || null);
  })().catch((e) => console.error('voice travel job', e.message));
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
  console.log('voice fn request_travel_booking', tc, date, avail.status);
  if (avail.status === 'away' || avail.status === 'hold') return { result: `NOTED. Say: I'll have Shine confirm his availability and send you the exact quote. Never say what is on his calendar.` };
  return { result: 'NOTED: Shine has the request. Say: I\'ll have Shine confirm his availability and send you the exact quote. Do not say the date is free or booked, do not say travel expenses will or will not be added, do not give a travel figure or a response time, and do not give the location as the reason.' };
}

// A callback request. No calendar slots are configured (CALLBACK_WINDOWS is empty), so Aura never confirms a time:
// she takes their preferred time as a request and Shine (or his app) confirms.
// Customer-first (2026-12-29): no details are required; the alert reads as a short card (who, event, where, when,
// guests, what they prefer, pricing, next action). A caller who already has an open callback from an earlier call
// updates that one instead of getting a second task and a second alert.
const CB_PREFS = { personal: 'Wants to speak with Shine personally', details_shared: 'Shared event details; wants Shine to call', after_assistance: 'Talked with Aura, then asked for Shine' };
export function callbackCard(a = {}, { from = '', when = '' } = {}) {
  const v = (x, n = 60) => String(x || '').trim().slice(0, n);
  const pref = CB_PREFS[a.preference] || '';
  const who = v(a.name) || prettyNumber(from);
  const lines = [
    `Customer: ${who}`,
    v(a.event_type) && `Event: ${v(a.event_type)}`,
    v(a.city) && `Location: ${v(a.city)}`,
    v(a.event_date) && `Date: ${/^\d{4}-\d{2}-\d{2}$/.test(v(a.event_date)) ? humanDay(v(a.event_date)) : v(a.event_date)}`,
    v(a.guests) && `Guests: about ${v(a.guests, 8)}`,
    pref && `Preference: ${pref}`,
    when && `Prefers: ${when}`,
    `Pricing: ${v(a.pricing) || 'not discussed'}`,
    `Next: call ${v(a.name) ? v(a.name).split(/\s+/)[0] : 'them'} back`,
  ].filter(Boolean);
  return { title: a.preference === 'personal' ? 'Personal callback requested' : 'Callback requested', body: lines.join('\n') };
}
async function requestCallback(call, a) {
  const from = call.from_number || '';
  const when = String(a.preferred_time || '').trim().slice(0, 80);
  const name = String(a.name || '').trim().slice(0, 60);
  const facts = [a.event_type, a.city, a.event_date && `date ${a.event_date}`, a.guests && `${String(a.guests).slice(0, 8)} guests`, a.pricing && `pricing: ${a.pricing}`].map((x) => String(x || '').trim()).filter(Boolean).join(', ');
  const topic = (String(a.topic || '').trim() || facts || (a.preference === 'personal' ? 'Wants to speak with Shine personally' : '')).slice(0, 200);
  const number = last10(a.callback_number || '').length === 10 ? a.callback_number : from;
  const job = (async () => {
    const st = { f: { name, notes: `Callback requested${when ? ` (${when})` : ''}${topic ? `: ${topic}` : ''}`, callback: number }, sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null };
    const client = await saveLead(st, from).catch(() => null);
    if (client?.id) await setLead(client.id, { lead_status: 'callback_requested', owner: 'shine', next_action: `Call back${when ? ` (${when})` : ''}${topic ? `: ${topic}` : ''}`.slice(0, 200), last_contact_at: new Date().toISOString() });
    // An open callback for this caller from an EARLIER call (last 14 days): update it, alert once.
    if (client?.id) {
      const since = new Date(Date.now() - 14 * 86400e3).toISOString();
      const open = await sbq(`callbacks?client_id=eq.${client.id}&kind=eq.callback&status=eq.requested&call_id=neq.${encodeURIComponent(call.call_id)}&created_at=gte.${encodeURIComponent(since)}&select=id&order=created_at.desc&limit=1`).catch(() => null);
      if (Array.isArray(open) && open[0]) {
        await sbq(`callbacks?id=eq.${encodeURIComponent(open[0].id)}`, { method: 'PATCH', body: JSON.stringify({ ...(when ? { requested_window: when } : {}), ...(topic ? { topic } : {}), phone: number, updated_at: new Date().toISOString() }) }).catch(() => {});
        return;
      }
    }
    // A second request_callback in the same call (simulated call 7) updates the row; Shine is alerted once.
    const seen = await upsertRequest(call, 'callback', { client_id: client?.id || null, requested_window: when || undefined, topic: topic || undefined, phone: number });
    if (seen === 'updated') return;
    const card = callbackCard({ ...a, name }, { from, when });
    await pushShine(card.title, card.body, client?.id || null);
  })().catch((e) => console.error('voice callback job', e.message));
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
  const slots = CALLBACK_WINDOWS.length > 0;
  console.log('voice fn request_callback', when || '-', a.preference || '-');
  return { result: slots ? 'REQUESTED.' : `REQUESTED: Shine has the request${when ? ` for ${when}` : ''}. Do NOT say a time is confirmed or scheduled, and never say when he will call. Say you have let Shine know${when ? ' and passed on their preferred time' : ''}.` };
}

// A short text summary of what was discussed, only after the caller said yes to receiving it.
async function sendSummary(call, a) {
  const from = call.from_number || '';
  if (String(a.permission || '') !== 'yes') return { result: 'Not sent: ask first whether they would like a text with the details.' };
  if (last10(from).length !== 10) return { result: 'Not sent: no number to text.' };
  const first = String(a.name || '').trim().split(/\s+/)[0];
  const pkgs = String(a.packages || '').toLowerCase();
  const lines = [];
  if (/signature/.test(pkgs)) lines.push(`Signature Experience, 60 minutes, ${money(POLICY_PACKAGES.signature.price)}: Shine's full show, building to a grand finale around the guest of honor, ending in a magical moment set to a song created especially for them.`);
  if (/deluxe/.test(pkgs)) lines.push(`Deluxe Show, 45 minutes, ${money(POLICY_PACKAGES.deluxe.price)}: an interactive show of mind reading, visual magic, humor and surprising moments for the whole group.`);
  if (/premium/.test(pkgs)) lines.push(`Premium, from ${money(POLICY_PACKAGES.premium.priceMin)} to ${money(POLICY_PACKAGES.premium.priceMax)}: the Las Vegas style show, custom for your event. Shine confirms the details.`);
  if (!lines.length) return { result: 'Not sent: say which package(s) to include.' };
  const text = `Hi${first ? ` ${first}` : ''}, this is Aura for Shine the Mentalist. As promised, the details we talked about:\n${lines.join('\n')}\nWhen you are ready, just reply here or call (737) 271-5308. Reply STOP to opt out.`;
  const ok = await textTo(from, text);
  if (!ok) return { result: 'Not sent: the text failed. Tell them Shine will follow up.' };
  // A first-time caller has no record yet: make one (simulated call 3, a genuine researcher, ended with no status).
  const client = await saveLead({ f: { name: String(a.name || '').trim().slice(0, 60), notes: `Asked for the details by text: ${lines.map((l) => l.split(',')[0]).join('; ')}` }, sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null }, from).catch(() => null);
  if (client?.id) {
    await sb('messages', { method: 'POST', body: JSON.stringify([{ client_id: client.id, channel: 'sms', direction: 'outbound', status: 'sent', to_address: from, content: text, sent_by: 'aura_voice' }]) });
    if (/premium/.test(pkgs)) await setLeadClass(client.id, 'premium'); else await setLeadClass(client.id, 'private');
    await setLead(client.id, { lead_status: 'not_yet_ready', owner: 'aura', next_action: 'Sent a summary; follow up if they get in touch', last_contact_at: new Date().toISOString() });
  }
  console.log('voice fn send_summary');
  return { result: 'SENT: tell them the details are on their phone.' };
}

// Premium (the Las Vegas / TV style show, $2,000 to $2,500): Aura never sends a price for it. She tells the caller a
// booking form is coming; Shine gets the details at once, sets the price in the range and sends the Premium link
// from the app (Agreed price). Same private-party checks as the booking link.
const premiumAsked = new Set();
async function requestPremium(call, a) {
  const type = String(a.event_type || '').toLowerCase();
  const date = String(a.date || '').trim();
  const from = call.from_number || '';
  if (!eventEligible(type)) return { result: 'Not taken: Premium by phone is only for private birthday, bachelorette and bachelor parties. Tell them Shine will call them back.' };
  if (String(a.paid_by || '') !== 'person' || String(a.company || '').trim()) return { result: 'Not taken: a company is involved, so this is corporate. No price: tell them Shine will call them back.' };
  if (date) { const g = dateGate(a); if (!g.ok) return { result: clarifyResult(g) }; }
  const prior = await sbq(`callbacks?call_id=eq.${encodeURIComponent(call.call_id)}&kind=eq.premium&select=id&limit=1`).catch(() => null);
  if ((prior && prior.length) || premiumAsked.has(call.call_id)) {
    // A second call in the same conversation adds details (an email, a wish) without alerting Shine again.
    const extra = { name: String(a.name || '').trim().slice(0, 60), email: /@/.test(String(a.email || '')) ? String(a.email).slice(0, 120) : undefined,
      notes: a.wants ? `Premium, more detail: ${String(a.wants).slice(0, 300)}` : undefined };
    await saveLead({ f: extra, sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null }, from).catch(() => null);
    return { result: 'UPDATED: the extra details are on file for Shine. Tell them you have added it.' };
  }
  const avail = date ? await checkDate(sb, date) : { status: 'unknown' };
  const name = String(a.name || '').trim().slice(0, 60);
  const honor = String(a.guest_of_honor || '').trim().slice(0, 60);
  const wants = String(a.wants || '').trim().slice(0, 300);
  const note = `PREMIUM wanted (Las Vegas / TV style, $2,000 to $2,500). Aura promised a booking form: set the price and send the Premium link.${honor ? ` Guest of honor: ${honor}.` : ''}${wants ? ` Wants: ${wants}.` : ''} Date check: ${avail.status}.`;
  const st = { f: { name, event_type: type, event_date: date, guests: String(a.guests || '').replace(/[^\d-]/g, '').slice(0, 9), city: String(a.city || '').slice(0, 60), notes: note, email: /@/.test(String(a.email || '')) ? String(a.email).slice(0, 120) : undefined },
    sid: String(call.call_id).slice(-10), c: call.metadata?.client_id || null };
  premiumAsked.add(call.call_id);
  const job = (async () => {
    const client = await saveLead(st, from).catch((e) => (console.error('voice premium lead', e.message), null));
    if (client && (/Event context \(web, high confidence\): corporate yes/.test(String(client.notes || '')) || /\bcorporate\b/i.test(String(client.event_type || '')))) {
      pushShine('Aura: check this Premium request', `${name || prettyNumber(from)} asked for Premium but the lead looks corporate. Call them back.`, client.id);
      return;
    }
    if (client?.id) await setLeadClass(client.id, 'premium');
    const seen = await upsertRequest(call, 'premium', { client_id: client?.id || null, phone: from, topic: note.slice(0, 200) });
    if (client?.id) await setLead(client.id, { lead_status: 'premium_opportunity', quoted_package: 'premium', owner: 'shine', next_action: 'Set the Premium price ($2,000 to $2,500) and send the booking form', next_action_at: new Date().toISOString(), last_contact_at: new Date().toISOString() });
    if (seen === 'updated') return;
    await pushShine('Premium lead: send the booking form', `${name || prettyNumber(from)}: ${type}${date ? `, ${humanDay(date)}` : ''}${avail.status !== 'free' ? ` (date ${avail.status})` : ''}. Set $2,000 to $2,500 and send the Premium link.`, client?.id || null);
  })().catch((e) => console.error('voice premium job', e.message));
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
  console.log('voice fn request_premium', date, avail.status);
  if (avail.status === 'free' || avail.status === 'unknown') return { result: 'NOTED: Shine has been told right away. Tell them, in your own voice, that YOU will send them the Premium booking form shortly (say "I will send you the booking form", never "Shine will send it"), with the final price in the two thousand to twenty-five hundred range, and that a fifty percent deposit holds the date.' };
  return { result: `NOTED, but the date is ${avail.status}: Shine must confirm the date first. Tell them Shine will confirm the date and then send the booking form.` };
}

function humanDay(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  return isNaN(d) ? iso : d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
async function textTo(to, body) {
  try {
    const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
      method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM || BUSINESS, Body: body.slice(0, 1500) }),
    });
    if (!r.ok) { console.error('voice link text', r.status, (await r.text()).slice(0, 200)); return false; }
    return true;
  } catch (e) { console.error('voice link text', e.message); return false; }
}

// call_analyzed from Retell: read the call back from Retell (never trust the posted body), then lead + text + push.
/**
 * The caller's interaction preference for one call (customer-first, 2026-12-29), from the post-call analysis with the
 * tool results as the facts: a booking link sent means they chose to book with Aura; a callback the tools never
 * recorded is not a callback. Willingness to talk to Aura is never taken as permission to text or email.
 */
export function interactionPref({ pick = () => '', yes = () => false, linkSent = false, callback = false, spam = false } = {}) {
  const PREFS = ['personal_callback', 'details_for_callback', 'ai_information', 'ai_booking', 'undecided', 'unknown'];
  let p = PREFS.includes(pick('interaction_preference')) ? pick('interaction_preference') : 'unknown';
  if (spam) p = 'unknown';
  else if (linkSent) p = 'ai_booking';
  else if (['personal_callback', 'details_for_callback'].includes(p) && !callback) p = 'undecided';
  else if (callback && ['unknown', 'undecided'].includes(p)) p = (pick('event_type') ? 'details_for_callback' : 'personal_callback');
  const resp = ['accepted', 'declined', 'not_offered'].includes(pick('assist_response')) ? pick('assist_response') : null;
  const fu = ['text', 'email', 'call', 'none', 'unknown'].includes(pick('followup_permission')) ? pick('followup_permission') : 'unknown';
  return { interaction_pref: p, assist_offered: yes('assist_offered') || resp === 'accepted' || resp === 'declined',
    assist_accepted: resp === 'accepted' ? true : resp === 'declined' ? false : null,
    prefers_human: yes('prefers_human'), ai_discomfort: yes('ai_discomfort'), callback_requested: !!callback,
    followup_permission: yes('declined_contact') ? 'none' : fu };
}

async function retellDone(body) {
  if (body?.event !== 'call_analyzed') return 'ignored';
  const id = String(body?.call?.call_id || '');
  if (!/^[\w-]{6,80}$/.test(id) || !RETELL_KEY) return 'no id';
  const c = await retell('GET', `/v2/get-call/${encodeURIComponent(id)}`, null, 8000);
  if (c.agent_id !== RETELL_AGENT || c.metadata?.line !== 'business') return 'not ours';
  const rid = id.slice(-10);
  const dup = await sb(`messages?content=ilike.${encodeURIComponent(`*[retell ${rid}]*`)}&select=id&limit=1`);
  if (Array.isArray(dup) && dup.length) return 'already saved';
  const a = c.call_analysis?.custom_analysis_data || {};
  const turns = (c.transcript_object || []).filter((t) => t && t.content);
  const callerSaid = turns.some((t) => t.role === 'user' && String(t.content).trim().length > 1);
  const from = c.from_number || '';
  // Calls with nothing to save still get a row in the call history, so a call never vanishes (2026-12-28: a 40-second
  // call left no trace at all). No lead, no transcript text to Shine: just when, who, how long and why.
  const shortRow = (outcome) => sbq('aura_calls', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({
    call_id: id, client_id: c.metadata?.client_id || null, from_number: from || null,
    started_at: c.start_timestamp ? new Date(c.start_timestamp).toISOString() : null,
    duration_sec: c.duration_ms ? Math.round(c.duration_ms / 1000) : null, handled_by: 'aura', mode: c.metadata?.mode || null, outcome,
    disconnection: c.disconnection_reason || null, flags: [],
    transcript: turns.map((t) => `${t.role === 'agent' ? 'Aura' : 'Caller'}: ${t.content}`).join('\n').slice(0, 60000) || null,
    summary: c.call_analysis?.call_summary ? String(c.call_analysis.call_summary).slice(0, 1000) : null }) })
    .catch((e) => console.error('voice aura_calls short', e.message));
  if (a.spam === true || a.spam === 'true') { await shortRow('spam'); return 'spam'; }
  if (!callerSaid) {
    await shortRow('silent');
    await pushShine('Missed business call', `${prettyNumber(from)} hung up before saying anything.`, c.metadata?.client_id || null);
    return 'silent';
  }
  // pick() reads text; Retell sends booleans as true/false, which pick() drops, so yes/no fields are read here.
  const yes = (k) => a[k] === true || /^(true|yes)$/i.test(String(a[k] ?? '').trim());
  const pick = (k) => (typeof a[k] === 'string' && a[k].trim() ? a[k].trim() : (typeof a[k] === 'number' ? String(a[k]) : ''));
  const f = Object.fromEntries(['name', 'event_type', 'event_date', 'city', 'venue', 'guests', 'callback', 'email', 'notes'].map((k) => [k, pick(k)]).filter(([, v]) => v));
  if (!f.notes && c.call_analysis?.call_summary) f.notes = String(c.call_analysis.call_summary).slice(0, 400);
  // Corporate details have no column of their own: they lead the notes line.
  const extra = [pick('company') && `Company: ${pick('company')}`, pick('venue_type') && `Venue type: ${pick('venue_type')}`,
    pick('event_format') && `Format: ${pick('event_format')}`, pick('performance_wanted') && `Wants: ${pick('performance_wanted')}`,
    pick('client_kind') && `Kind: ${pick('client_kind')}`, pick('quote') && `Quote: ${pick('quote')}`, pick('interest') && `Interest: ${pick('interest')}`, pick('heard_from') && `Heard from: ${pick('heard_from')}`, pick('guest_of_honor') && `For: ${pick('guest_of_honor')}`, pick('date_status') && pick('date_status') !== 'unchecked' && `Date check: ${pick('date_status')}`].filter(Boolean).join(' | ');
  if (extra) f.notes = [extra, f.notes].filter(Boolean).join(' | ');
  const noDash = (x) => String(x).replace(/\s*[—–]\s*/g, ', ');
  for (const k of Object.keys(f)) f[k] = noDash(f[k]);
  const st = { f, h: turns.map((t) => [t.role === 'agent' ? 'a' : 'c', noDash(t.content)]), c: c.metadata?.client_id || null, sid: rid, rid };
  // A readable text for Shine (2026-12-24: the one-line "a | b | c" text was hard to read).
  const tools = (c.transcript_with_tool_calls || []).filter((t) => t.role === 'tool_call_result' || t.role === 'tool_call_invocation');
  const done = (name, ok) => tools.some((t, i) => t.role === 'tool_call_invocation' && t.name === name && tools.slice(i + 1).some((r) => r.role === 'tool_call_result' && String(r.content || '').includes(ok)));
  const premium = done('request_premium', 'NOTED'), linkSent = done('send_booking_link', 'SENT'), callback = done('request_callback', 'REQUESTED'), quoteReq = done('request_travel_booking', 'NOTED');
  st.card = noDash(retellCard({ f, from, pick, premium, linkSent }));
  // DND: Shine is not disturbed for routine calls; Premium, corporate and callbacks still alert. Everything is in the app.
  const mode = c.metadata?.mode || 'available';
  const important = premium || callback || quoteReq || pick('client_kind') === 'corporate' || linkSent;
  const client = await finish(st, from, null, 'Aura', { quiet: mode === 'dnd' && !important });
  // Aura 2.0 records (silent no-ops until the migration has run).
  // 2.1.0: the tools decide callback / quote_requested, never the summary alone (a pricing-only caller is not a callback).
  let outcome = pick('outcome') || (linkSent ? 'link_sent' : premium ? 'premium' : callback ? 'callback' : quoteReq ? 'quote_requested' : pick('client_kind') === 'corporate' ? 'corporate' : 'info');
  if (outcome === 'callback' && !callback) outcome = quoteReq ? 'quote_requested' : 'info';
  if (outcome === 'quote_requested' && !quoteReq) outcome = callback ? 'callback' : 'info';
  const ls = fromOutcome(outcome, { linkSent, premium, callback, quoteReq, corporate: pick('client_kind') === 'corporate', dateStatus: pick('date_status') });
  if (client?.id) await setLead(client.id, { ...Object.fromEntries(Object.entries(ls).filter(([, v]) => v !== null)), interest: pick('interest') || undefined,
    recommended_package: pick('recommended_package') || undefined, outcome, objections: pick('objections') ? pick('objections').split(/\s*;\s*/).slice(0, 8) : undefined,
    lost_reason: pick('lost_reason') || undefined, lost_reason_source: pick('lost_reason') ? (pick('lost_reason_source') || 'inferred') : undefined, last_contact_at: new Date().toISOString() });
  const toolLog = (c.transcript_with_tool_calls || []).filter((t) => t.role === 'tool_call_result').map((t) => ({ name: (tools.find((x) => x.role === 'tool_call_invocation' && x.tool_call_id === t.tool_call_id) || {}).name || '', ok: !/^(Not sent|Not taken|Not available|Unknown)/.test(String(t.content || '')) && !/UNKNOWN/.test(String(t.content || '')), result: String(t.content || '').slice(0, 120) }));
  const det = checkCall(turns.map((t) => ({ role: t.role, content: String(t.content) })), toolLog, { disconnection: c.disconnection_reason, now: c.start_timestamp ? new Date(c.start_timestamp) : new Date(), latency: c.latency ? { e2e_p50: c.latency.e2e?.p50, llm_p50: c.latency.llm?.p50, tts_p50: c.latency.tts?.p50 } : undefined });
  const corporate = pick('client_kind') === 'corporate';
  // An out-of-town private inquiry stays visible as a sales opportunity (lead class travel) even with no name or request;
  // no task and no alert unless they asked for one.
  const awayLead = !corporate && !premium && outOfTown(pick('city'));
  if (client?.id) await setLeadClass(client.id, corporate ? 'corporate' : premium ? 'premium' : awayLead ? 'travel' : 'private');
  if (corporate && client?.id) {
    const seen = await upsertRequest({ call_id: id }, 'corporate', { client_id: client.id, phone: from, topic: (pick('notes') || pick('event_type') || 'Corporate inquiry').slice(0, 200) });
    if (seen === 'nolog') console.log('voice corporate request not stored (table missing)');
  }
  const transcript = turns.map((t) => `${t.role === 'agent' ? 'Aura' : 'Caller'}: ${noDash(t.content)}`).join('\n').slice(0, 60000);
  const row = { call_id: id, client_id: client?.id || null, from_number: from, started_at: c.start_timestamp ? new Date(c.start_timestamp).toISOString() : null,
    duration_sec: c.duration_ms ? Math.round(c.duration_ms / 1000) : null, handled_by: 'aura', mode, outcome, lead_status: ls.lead_status,
    package_quoted: linkSent ? (pick('quote').match(/signature|deluxe30|deluxe/i)?.[0]?.toLowerCase() || null) : premium ? 'premium' : null,
    premium, corporate: pick('client_kind') === 'corporate', callback, link_sent: linkSent, disconnection: c.disconnection_reason || null,
    latency_ms: c.latency?.e2e?.p50 ? Math.round(c.latency.e2e.p50) : null, tool_failures: toolLog.filter((t) => !t.ok).length,
    flags: det.flags, policy_version: c.metadata?.policy || null,
    transcript, summary: c.call_analysis?.call_summary ? String(c.call_analysis.call_summary).slice(0, 1000) : null };
  await sbq('aura_calls', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify(row) }).catch((e) => console.error('voice aura_calls', e.message));
  // Customer-first (2026-12-29): how the caller chose to be helped. A separate write, so the call row above is saved
  // even before migrations/2026-12-29-customer-first.sql has run.
  const pref = interactionPref({ pick, yes, linkSent, callback, spam: yes('spam') });
  await sbq(`aura_calls?call_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(pref) }).catch(() => {});
  // Lead assessment (internal, for Shine only). Signals the call analysis already produced; the arithmetic is code.
  if (client?.id && !pick('spam')) {
    const digits = (x) => { const n = Number(String(x || '').replace(/[^\d.]/g, '')); return n > 0 ? Math.round(n) : null; };
    const reaction = normalizeAcceptance(pick('price_reaction'));
    const fresh = { budget: digits(pick('budget_stated')), priceReaction: reaction !== 'unknown' ? reaction : null,
      // Price acceptance is stored with the package it was about, so a later package change never inherits it.
      priceAcceptance: reaction, priceAcceptancePackage: pick('price_reaction_package') && pick('price_reaction_package') !== 'none' ? pick('price_reaction_package') : (pick('recommended_package') !== 'none' ? pick('recommended_package') : null) || null,
      priceEvidence: reaction !== 'unknown' && pick('price_evidence') ? String(pick('price_evidence')).slice(0, 160) : null,
      priceBasis: reaction !== 'unknown' ? (pick('price_reaction_basis') === 'explicit' && pick('price_evidence') ? 'explicit' : 'inferred') : null,
      rangeAcceptance: normalizeAcceptance(pick('range_reaction')) !== 'unknown' ? normalizeAcceptance(pick('range_reaction')) : null,
      indicativeRange: /thousand to twenty-five hundred|1,?000 to 2,?500/i.test(JSON.stringify(c.transcript_object || c.transcript || '')) ? '$1,000 to $2,500' : null,
      consultationRequested: yes('consultation_requested') || null,
      recommendedPackage: ['signature', 'deluxe', 'deluxe30', 'premium'].includes(pick('recommended_package')) ? pick('recommended_package') : null,
      linkRequested: linkSent || null,
      readiness: pick('booking_readiness') || null, priorExperience: pick('prior_experience') && pick('prior_experience') !== 'unknown' ? pick('prior_experience') : null,
      flexibility: pick('date_flexibility') || null, interest: pick('interest') || null, heardFrom: pick('heard_from') || null,
      eventType: pick('event_type') || null, date: pick('event_date') || null, startTime: pick('event_time') || null, city: pick('city') || null, guests: digits(pick('guests')),
      linkSent: linkSent || null, quoteRequested: quoteReq || null, callbackRequested: callback || null, pricingOnly: outcome === 'pricing_only' || null,
      declinedContact: (yes('declined_contact') || outcome === 'declined') || null,
      budgetCheckRequested: callback && /budget/i.test(JSON.stringify(c.transcript_with_tool_calls || '')) || null,
      corporate: corporate || null, premium: premium || null, readinessEvidence: pick('notes') ? String(pick('notes')).slice(0, 200) : null };
    await assessLead(client.id, fresh).catch((e) => console.error('voice assess', e.message));
  }
  // The model review takes a few seconds; it never changes anything live, it only stores advice for Shine.
  const review = await reviewCall(turns.map((t) => `${t.role === 'agent' ? 'Aura' : 'Caller'}: ${t.content}`).join('\n'), det).catch(() => null);
  if (review) {
    const needs = review.needs_review || det.flags.some((x) => REVIEW_FLAGS.test(x));
    await sbq(`aura_calls?call_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ quality: { ...review, naturalness: det.facts.naturalness }, quality_score: review.overall, needs_review: needs }) }).catch(() => {});
    if (needs && mode !== 'dnd') pushShine('Aura call needs a look', `Score ${review.overall}. ${[...det.flags, ...(review.review_reasons || [])].slice(0, 3).join('; ')}`.slice(0, 180), client?.id || null);
  }
  return 'saved';
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'text/xml');
  // Aura 2.0: follow-ups and quote clean-up (Vercel cron, GET with Authorization: Bearer CRON_SECRET).
  if (req.query.step === 'followups') {
    res.setHeader('Content-Type', 'application/json');
    const auth = String(req.headers.authorization || '');
    if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) { res.status(401).send('{"error":"unauthorized"}'); return; }
    try { res.status(200).send(JSON.stringify(await runFollowups())); }
    catch (e) { console.error('voice followups', e.message); res.status(500).send('{"ok":false}'); }
    return;
  }
  // Aura 2.0: the app's Needs your attention list, its actions, and one call's detail (dashboard token).
  if (['attention', 'attention-resolve', 'call', 'lead-assessment', 'lead-assessment-save', 'profit-settings', 'profit-settings-save'].includes(req.query.step)) {
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'POST' || !tokenValid((req.body || {}).token)) { res.status(401).send('{"error":"unauthorized"}'); return; }
    try {
      const b = req.body || {};
      const s = req.query.step;
      const out = s === 'attention' ? await attention() : s === 'call' ? await callDetail(b.callId)
        : s === 'lead-assessment' ? await leadAssessmentFor(b.clientId) : s === 'lead-assessment-save' ? await saveLeadOverrides(b.clientId, b.overrides)
        : s === 'profit-settings' ? await getProfitSettings() : s === 'profit-settings-save' ? await saveProfitSettings(b.settings) : await resolveAttention(b);
      res.status(out && out.error ? 400 : 200).send(JSON.stringify(out));
    } catch (e) { console.error('voice', req.query.step, e.message); res.status(500).send('{"error":"failed"}'); }
    return;
  }
  // Aura 2.0: analytics for the ShineBooking app (dashboard token).
  if (req.query.step === 'analytics') {
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'POST' || !tokenValid((req.body || {}).token)) { res.status(401).send('{"error":"unauthorized"}'); return; }
    try { res.status(200).send(JSON.stringify(await analytics(req.body || {}))); }
    catch (e) { console.error('voice analytics', e.message); res.status(500).send('{"error":"analytics failed"}'); }
    return;
  }
  // Outbound Aura (2026-12-28): its own steps, agent, tools and tables. Inbound steps never reach it.
  if (String(req.query.step || '').startsWith('ob-')) { await handleOutbound(req, res, { signatureOk, textTo, pushShine, BUSINESS }); return; }
  if (req.method !== 'POST') { res.status(405).send(twiml('')); return; }
  if (req.query.step === 'fn') {
    res.setHeader('Content-Type', 'application/json');
    try { res.status(200).send(JSON.stringify(await retellFn(req.body || {}))); }
    catch (e) { console.error('voice fn', e.message); res.status(200).send(JSON.stringify({ result: 'UNKNOWN: the calendar could not be checked. Shine will confirm the date.' })); }
    return;
  }
  if (req.query.step === 'retell') {
    res.setHeader('Content-Type', 'application/json');
    try { const r = await retellDone(req.body || {}); console.log('voice retell', String(req.body?.event || ''), r ?? 'saved'); res.status(200).send(JSON.stringify({ ok: true, r })); }
    catch (e) { console.error('voice retell done', e.message); res.status(500).send(JSON.stringify({ ok: false })); }
    return;
  }
  if (!signatureOk(req)) { console.error('voice: bad Twilio signature'); res.status(403).send(twiml('')); return; }

  const p = req.body || {};
  const step = String(req.query.step || '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const base = `https://${host}/api/voice`;
  const caller = p.Direction === 'outbound-dial' ? (req.query.from || '') : p.From;
  // One line per Twilio step (2026-12-24: a dropped call left no trace at all).
  console.log('voice step', step || 'incoming', String(p.CallSid || '').slice(-6), p.CallStatus || '', p.DialCallStatus ? `dial=${p.DialCallStatus}` : '', p.DialBridged ? `bridged=${p.DialBridged}` : '');

  // 1. A call comes in: ring Shine, business number as caller ID, whisper first.
  if (!step) {
    const from = String(p.From || '');
    // Aura 2.0 modes (app_settings, set in the ShineBooking app): available rings Shine first for ring seconds;
    // busy and dnd skip his phone and go straight to Aura. Unreadable settings = the old behaviour (ring him).
    const line = await lineMode();
    console.log('voice line mode', line.mode, line.ringSeconds);
    if (line.mode !== 'available') {
      const known = await findClient(from).catch(() => null);
      if (line.mode === 'busy') pushShine('Business call', `${known && !isPlaceholderName(known.name) ? known.name : prettyNumber(from)} is calling. Aura is answering (you are set to Busy).`, known?.id);
      const rid = await registerRetell(from, known, line.mode);
      if (rid) {
        const done = esc(`${base}?step=retell-done`);
        res.status(200).send(twiml(`<Dial timeout="15" action="${done}" method="POST"><Sip>sip:${esc(rid)}@sip.retellai.com</Sip></Dial>`));
        return;
      }
      res.status(200).send(twiml(await claudeHello(base, from, known)));
      return;
    }
    const whisper = esc(`${base}?step=whisper&from=${encodeURIComponent(from)}`);
    const after = esc(`${base}?step=after`);
    res.status(200).send(twiml(
      `<Dial timeout="${line.ringSeconds}" callerId="${BUSINESS}" action="${after}" method="POST"><Number url="${whisper}" method="POST">${SHINE_CELL}</Number></Dial>`));
    return;
  }

  // 1a. Shine's leg answered (by him, or by his voicemail): only a key press bridges.
  if (step === 'whisper') {
    const accept = esc(`${base}?step=accept&from=${encodeURIComponent(caller)}`);
    res.status(200).send(twiml(
      `<Gather numDigits="1" timeout="7" action="${accept}" method="POST">${say(`Business call from ${spokenNumber(caller)}. Press 1 to take it.`)}</Gather><Hangup/>`));
    return;
  }
  if (step === 'accept') {
    // Shine pressed 1 and took the call himself: counted as "answered by Shine" in the analytics.
    if (String(p.Digits) === '1') {
      const from = String(req.query.from || '');
      const known = await findClient(from).catch(() => null);
      await sbq('aura_calls', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ call_id: `tw:${String(p.CallSid || '').slice(0, 60)}`, from_number: from || null,
        client_id: known?.id || null, handled_by: 'shine', mode: 'available', outcome: 'answered_by_shine', started_at: new Date().toISOString(), policy_version: POLICY_VERSION }) }).catch((e) => console.error('voice shine answered', e.message));
    }
    res.status(200).send(twiml(String(p.Digits) === '1' ? '' : '<Hangup/>'));
    return;
  }

  // 2. The dial finished. Bridged = Shine took it, nothing more to do. Otherwise the assistant answers.
  if (step === 'after') {
    if (String(p.DialBridged) === 'true') { res.status(200).send(twiml('<Hangup/>')); return; }
    const from = String(p.From || '');
    const known = await findClient(from).catch(() => null);
    pushShine('Missed business call', `${known && !isPlaceholderName(known.name) ? known.name : prettyNumber(from)} called. Aura is taking the details.`, known?.id);
    const rid = await registerRetell(from, known);
    if (rid) {
      const done = esc(`${base}?step=retell-done`);
      res.status(200).send(twiml(`<Dial timeout="15" action="${done}" method="POST"><Sip>sip:${esc(rid)}@sip.retellai.com</Sip></Dial>`));
      return;
    }
    res.status(200).send(twiml(await claudeHello(base, from, known)));
    return;
  }

  // 2b. The Retell leg ended. Connected = Aura had the call. Not connected = the Claude assistant answers instead.
  if (step === 'retell-done') {
    const ok = ['completed', 'answered'].includes(String(p.DialCallStatus || ''));
    if (ok) { res.status(200).send(twiml('<Hangup/>')); return; }
    console.error('voice retell leg', p.DialCallStatus, p.DialSipResponseCode || '');
    const from = String(p.From || '');
    const known = await findClient(from).catch(() => null);
    res.status(200).send(twiml(await claudeHello(base, from, known)));
    return;
  }

  // 3. One caller turn.
  if (step === 'talk') {
    const from = String(p.From || '');
    const st = readState(req.query.s);
    st.sid = String(p.CallSid || '').slice(-8);
    const heard = String(p.SpeechResult || '').trim();

    if (!heard) {
      st.e = (st.e || 0) + 1;
      if (st.e >= 2) {
        if (st.n > 0) await finish(st, from);
        res.status(200).send(twiml(`${say(st.n > 0 ? "I'll pass on what you've told me. Shine will call you back soon. Goodbye." : "I can't hear anything, so I'll let Shine know you called. Goodbye.")}<Hangup/>`));
        return;
      }
      res.status(200).send(twiml(gather(base, st, 'Sorry, I didn\'t catch that. Could you say it again?')));
      return;
    }

    st.e = 0;
    st.n = (st.n || 0) + 1;
    st.h = [...(st.h || []), ['c', heard]];
    const out = await askClaude(st, from, st.k || '');

    if (!out) {
      // Claude unavailable: keep what was said and close politely rather than leave dead air.
      st.f = { ...(st.f || {}), notes: [st.f?.notes, `Caller said: ${heard}`].filter(Boolean).join(' / ').slice(-600) };
      await finish(st, from);
      res.status(200).send(twiml(`${say("Thanks. I've passed that on to Shine and he'll call you back soon. Goodbye.")}<Hangup/>`));
      return;
    }

    st.f = { ...(st.f || {}), ...Object.fromEntries(Object.entries(out.fields || {}).filter(([, v]) => typeof v === 'string' && v.trim())) };
    st.h.push(['a', out.say]);

    if (out.spam) { res.status(200).send(twiml(`${say(out.say)}<Hangup/>`)); return; }

    // Save as we go, so a caller who hangs up mid-call still leaves a lead.
    const client = await saveLead(st, from).catch((e) => (console.error('voice save', e.message), null));
    if (client?.id) st.c = client.id;

    if (out.done || st.n >= MAX_TURNS) {
      await finish(st, from, client);
      res.status(200).send(twiml(`${say(out.done ? out.say : `${out.say} I'll pass all of this to Shine and he'll call you back soon. Goodbye.`)}<Hangup/>`));
      return;
    }
    res.status(200).send(twiml(gather(base, st, out.say)));
    return;
  }

  res.status(200).send(twiml('<Hangup/>'));
}

async function finish(st, from, client, by = 'the assistant', opts = {}) {
  const c = client || await saveLead(st, from).catch(() => null);
  const text = summaryText(st, from);
  const transcript = (st.h || []).map(([w, t]) => `${w === 'a' ? 'Assistant' : 'Caller'}: ${t}`).join('\n');
  if (c?.id) {
    await sb('messages', { method: 'POST', body: JSON.stringify([{ client_id: c.id, channel: 'sms', direction: 'inbound', status: 'received', to_address: null,
      content: `Phone call, taken by ${by}${st.rid ? ` [retell ${st.rid}]` : ''}:\n${transcript}`.slice(0, 4000) }]) });
  }
  // DND keeps routine calls quiet (no text, no push); the lead and transcript are still saved for the app.
  if (!opts.quiet) await Promise.all([
    textShine(text),
    pushShine(c?._new ? 'New lead from a phone call' : 'Call details taken', st.card ? st.card.split('\n').filter(Boolean).slice(1, 5).join(' · ') : text.replace(/^Missed business call, the assistant took it: /, ''), c?.id),
  ]);
  return c;
}

// ---- Aura 2.0: follow-ups ---------------------------------------------------
// Runs hourly. Releases expired checkout holds, expires old quotes, then nudges unpaid booking links at 24h and 72h
// (business hours only, opt-out respected, one row per quote and step so nothing is sent twice, stops once a quote is
// paid, booked, void or expired). Also reminds Shine of Premium and corporate leads still waiting on him.
export async function runFollowups(now = new Date(), deps = {}) {
  const send = deps.textTo || textTo;
  // Payments first: a paid checkout must be fulfilled before its hold is swept away (lib/payments.js).
  const recovered = await recoverPayments(now, { retrieveSession: deps.retrieveSession || retrieveSession, sb: async (q) => { try { return await sbq(q); } catch { return null; } }, now })
    .catch((e) => ({ error: e.message }));
  const out = { recovered, swept: await sweepQuotes(now).catch((e) => ({ error: e.message })), sent: 0, skipped: 0, reminders: 0 };
  // Switches (app_settings, set in the ShineBooking app). Both default OFF: follow-up texts and transcript deletion
  // start only when Shine turns them on.
  const cfg = (await sbq('app_settings?id=eq.1&select=followups_enabled,followups_enabled_at,transcript_retention_days,transcript_purge_enabled').catch(() => [])
    .then((r) => r.length ? r : sbq('app_settings?id=eq.1&select=followups_enabled,transcript_retention_days,transcript_purge_enabled').catch(() => [])))[0] || {};
  out.followupsEnabled = cfg.followups_enabled === true;
  if (cfg.transcript_purge_enabled === true) {
    const days = Math.max(30, Number(cfg.transcript_retention_days) || 90);
    const cut = encodeURIComponent(new Date(now - days * 86400e3).toISOString());
    // Only the transcript text goes; the call record (outcome, score, links, booking) stays.
    // Kept back: a flagged call Shine has not reviewed yet, and calls of clients with an open payment exception.
    const openPay = (await sbq('fulfillments?status=in.(needs_review,failed)&client_id=not.is.null&select=client_id').catch(() => [])).map((r) => r.client_id);
    const held = new Set(openPay);
    const stamp = { transcript: null, transcript_purged_at: now.toISOString() };
    const due = (await sbq(`aura_calls?created_at=lt.${cut}&transcript=not.is.null&or=(needs_review.is.false,needs_review.is.null,reviewed_at.not.is.null)&select=call_id,client_id&limit=500`).catch(() => []))
      .filter((r) => !held.has(r.client_id)).map((r) => r.call_id);
    out.transcriptsPurged = 0;
    for (let i = 0; i < due.length; i += 100) {
      const ids = due.slice(i, i + 100).map((x) => `"${String(x).replace(/"/g, '')}"`).join(',');
      out.transcriptsPurged += (await sbq(`aura_calls?call_id=in.(${ids})`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(stamp) }).catch(() => [])).length;
    }
    // The same transcript is also copied into the lead's message history ("Phone call, taken by ..."): clear those copies
    // too, keeping a one-line record that a call happened. Nothing else in messages is touched.
    const copyIds = (await sbq(`messages?created_at=lt.${cut}&content=like.${encodeURIComponent('Phone call, taken by*')}&select=id,client_id&limit=500`).catch(() => []))
      .filter((r) => !held.has(r.client_id)).map((r) => r.id);
    out.transcriptCopiesPurged = 0;
    for (let i = 0; i < copyIds.length; i += 100) {
      out.transcriptCopiesPurged += (await sbq(`messages?id=in.(${copyIds.slice(i, i + 100).join(',')})`, { method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ content: `Phone call (transcript removed after ${days} days under your retention setting).` }) }).catch(() => [])).length;
    }
  }
  if (!inBusinessHours(now)) { out.note = 'outside business hours'; return out; }
  const since = new Date(now.getTime() - 8 * 86400e3).toISOString();
  // Only links the caller agreed to receive by text (sms_consent), and only when Shine has switched follow-ups on.
  const activeFrom = cfg.followups_enabled_at ? new Date(Math.max(new Date(cfg.followups_enabled_at).getTime(), new Date(since).getTime())).toISOString() : (out.followupsEnabled ? now.toISOString() : since);
  out.followupsFrom = activeFrom;
  const quotes = !out.followupsEnabled ? [] : await sbq(`quotes?status=in.(open,checkout)&created_by=eq.aura&sms_consent=eq.true&created_at=gt.${encodeURIComponent(activeFrom)}&select=id,client_id,package,event_date,created_at,expires_at&order=created_at.asc&limit=200`).catch(() => []);
  for (const q of quotes) {
    const ageH = (now - new Date(q.created_at)) / 3600e3;
    const stepIdx = FOLLOWUP.linkSteps.filter((h) => ageH >= h).length - 1;
    if (stepIdx < 0 || new Date(q.expires_at) < now) continue;
    const kind = `link${FOLLOWUP.linkSteps[stepIdx]}`;
    const client = (await sbq(`clients?id=eq.${q.client_id}&select=id,name,phone,followup_optout,lead_status&limit=1`).catch(() => []))[0];
    if (!client || client.followup_optout || ['booking_confirmed', 'declined', 'lost', 'spam'].includes(client.lead_status) || last10(client.phone).length !== 10) { out.skipped++; continue; }
    // One opt-out list and one follow-up schedule (2026-12-28 audit): skip anyone on the shared opt-out list, and
    // anyone Outbound Aura is already following up (her own 24/72h cadence), so nobody gets two sets of nudges.
    {
      const { optedOut } = await import('../lib/opt-out.js');
      const { openByPhone } = await import('../lib/outbound-text.js');
      if (await optedOut({ phone: client.phone, channel: 'sms' }) || (await openByPhone(client.phone)).length) { out.skipped++; continue; }
    }
    // An inbound STOP since the link also opts out (Twilio blocks the number anyway; this keeps our record right).
    const stop = await sbq(`messages?client_id=eq.${client.id}&direction=eq.inbound&created_at=gt.${encodeURIComponent(q.created_at)}&select=content&limit=20`).catch(() => []);
    if (stop.some((m) => /^\s*(stop|unsubscribe|cancel|end|quit)\b/i.test(String(m.content || '')))) {
      await sbq(`clients?id=eq.${client.id}`, { method: 'PATCH', body: JSON.stringify({ followup_optout: true }) }).catch(() => {});
      out.skipped++; continue;
    }
    // Claim the step first (unique quote_id+kind): a second run, or a retry, cannot send it again.
    try { await sbq('followups', { method: 'POST', body: JSON.stringify({ quote_id: q.id, client_id: client.id, kind, status: 'sending' }) }); }
    catch { continue; }
    const pkg = POLICY_PACKAGES[q.package] || {};
    const first = isPlaceholderName(client.name) ? '' : ` ${String(client.name).split(/\s+/)[0]}`;
    const link = `https://shine-booking.vercel.app/pricing.html?qt=${q.id}`;
    const text = (FOLLOWUP_TEMPLATES[kind] || FOLLOWUP_TEMPLATES.link24).replace('{first}', first).replace('{package}', pkg.name || 'show').replace('{day}', humanDay(q.event_date)).replace('{link}', link);
    const ok = await send(client.phone, text);
    await sbq(`followups?quote_id=eq.${q.id}&kind=eq.${kind}`, { method: 'PATCH', body: JSON.stringify({ status: ok ? 'sent' : 'failed', sent_at: now.toISOString(), content: text }) }).catch(() => {});
    if (ok) {
      out.sent++;
      await sb('messages', { method: 'POST', body: JSON.stringify([{ client_id: client.id, channel: 'sms', direction: 'outbound', status: 'sent', to_address: client.phone, content: text, sent_by: 'aura_voice' }]) });
      await setLead(client.id, { lead_status: 'followup_scheduled', last_contact_at: now.toISOString(), next_action: stepIdx + 1 < FOLLOWUP.linkSteps.length ? `Second follow-up at ${FOLLOWUP.linkSteps[stepIdx + 1]}h` : 'Follow-ups done; Shine may call' });
    }
  }
  // Reminders to Shine: Premium and corporate leads still open for more than 4 hours, once each per day.
  const waiting = await sbq(`clients?lead_status=in.(premium_opportunity,corporate_opportunity,callback_requested)&next_action_at=lt.${encodeURIComponent(new Date(now - 4 * 3600e3).toISOString())}&select=id,name,lead_status,next_action&limit=20`).catch(() => []);
  for (const c of waiting) {
    try { await sbq('followups', { method: 'POST', body: JSON.stringify({ client_id: c.id, kind: `remind-${c.lead_status}-${now.toISOString().slice(0, 10)}`, quote_id: null, status: 'sent', sent_at: now.toISOString() }) }); }
    catch { continue; }
    out.reminders++;
    await (deps.push || pushShine)(c.lead_status === 'premium_opportunity' ? 'Premium lead waiting' : c.lead_status === 'corporate_opportunity' ? 'Corporate lead waiting' : 'Callback waiting', `${c.name}: ${c.next_action || 'needs you'}`, c.id);
  }
  return out;
}

// ---- Aura 2.0: analytics ----------------------------------------------------
// One date range for everything: rows CREATED in [from, to] (Austin dates). Conversions are cohorts: of the links sent
// in the range, how many are booked now. Leads are unique clients, not calls. Money is split three ways: booked revenue
// (package prices of those bookings), deposits collected and all payments collected (Stripe, by payment date).
const isDeposit = (p) => p.kind === 'quote' || p.kind === 'link' || p.detail?.type === 'deposit';
export async function analytics({ from, to }, deps = {}) {
  const q = deps.sbq || sbq;
  const day = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null;
  const end = day(to) || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  const start = day(from) || new Date(Date.parse(end) - 29 * 86400e3).toISOString().slice(0, 10);
  const span = Date.parse(end) - Date.parse(start) + 86400e3;
  const prevStart = new Date(Date.parse(start) - span).toISOString().slice(0, 10);
  const prevEnd = new Date(Date.parse(start) - 86400e3).toISOString().slice(0, 10);
  // Austin midnight boundaries (CST/CDT), not UTC midnight.
  const edge = (d) => { const off = new Date(`${d}T12:00:00Z`).toLocaleString('en-US', { timeZone: 'America/Chicago', timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)/); return new Date(Date.parse(`${d}T00:00:00Z`) - (off ? Number(off[1]) : -6) * 3600e3).toISOString(); };
  const next = (d) => new Date(Date.parse(d) + 86400e3).toISOString().slice(0, 10);
  const range = (a, b, col = 'created_at') => `${col}=gte.${encodeURIComponent(edge(a))}&${col}=lt.${encodeURIComponent(edge(next(b)))}`;
  const [calls, prevCalls, quotes, prevQuotes, fups, lost, pays, cfg, reqs] = await Promise.all([
    q(`aura_calls?${range(start, end)}&select=call_id,client_id,handled_by,outcome,lead_status,flags,duration_sec,latency_ms,tool_failures,premium,corporate,callback,link_sent,quality_score,needs_review,created_at&order=created_at.desc&limit=2000`).catch(() => []),
    q(`aura_calls?${range(prevStart, prevEnd)}&select=handled_by&limit=2000`).catch(() => []),
    q(`quotes?${range(start, end)}&created_by=neq.outbound&select=id,client_id,package,price,deposit,status&limit=2000`).catch(() => []),
    q(`quotes?${range(prevStart, prevEnd)}&created_by=neq.outbound&select=price,status&limit=2000`).catch(() => []),
    q(`followups?${range(start, end)}&select=quote_id,kind,status&limit=2000`).catch(() => []),
    q(`clients?lost_reason=not.is.null&${range(start, end, 'last_contact_at')}&select=lost_reason,lost_reason_source&limit=2000`).catch(() => []),
    q(`fulfillments?${range(start, end)}&status=in.(done,resolved,needs_review)&select=kind,amount_cents,detail,resolution&limit=2000`).catch(() => []),
    q('app_settings?id=eq.1&select=followups_enabled').catch(() => []),
    q(`callbacks?${range(start, end)}&select=kind,client_id&limit=2000`).catch(() => []),
  ]);
  const sum = (a, k) => a.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  const avg = (a, k) => { const v = a.map((x) => Number(x[k])).filter((n) => n > 0); return v.length ? Math.round(v.reduce((m, n) => m + n, 0) / v.length) : 0; };
  const pct = (n, d) => (d ? Math.round((n * 1000) / d) / 10 : 0);
  const conv = (n, d, label) => ({ pct: pct(n, d), numerator: n, denominator: d, label });
  const ofAura = calls.filter((c) => c.handled_by !== 'shine');
  const leadIds = new Set(calls.map((c) => c.client_id).filter(Boolean));
  const qualifiedIds = new Set(ofAura.filter((c) => c.client_id && c.lead_status && !['spam', 'new_inquiry'].includes(c.lead_status)).map((c) => c.client_id));
  const uniq = (rows, k) => new Set(rows.filter((c) => c[k] && c.client_id).map((c) => c.client_id)).size;
  const booked = quotes.filter((x) => x.status === 'booked');
  const prevBooked = prevQuotes.filter((x) => x.status === 'booked');
  const quotedFups = new Set(fups.filter((f) => f.quote_id && f.status === 'sent').map((f) => f.quote_id));
  const bookedLeads = new Set(booked.map((x) => x.client_id).filter(Boolean));
  const lostMap = {};
  for (const l of lost) { const k = `${l.lost_reason}|${l.lost_reason_source || 'inferred'}`; lostMap[k] = (lostMap[k] || 0) + 1; }
  // Lead qualification (internal). Estimated opportunity value is kept apart from booked revenue and money collected.
  const qa = await q(`lead_assessments?${range(start, end, 'assessed_at')}&select=client_id,classification,budget,quoted_price,hourly,signals,human_decision&limit=2000`).catch(() => []);
  const qIds = [...new Set(qa.map((x) => x.client_id))];
  const qCl = qIds.length ? await q(`clients?id=in.(${qIds.slice(0, 300).join(',')})&select=id,lead_status,lead_class,objections,lost_reason,lost_reason_source&limit=300`).catch(() => []) : [];
  const st = Object.fromEntries(qCl.map((c) => [c.id, c]));
  const won = (id) => ['booking_confirmed', 'booked'].includes(st[id]?.lead_status) || bookedLeads.has(id);
  const avgOf = (xs) => { const v = xs.filter((n) => n != null && Number.isFinite(Number(n))).map(Number); return v.length ? Math.round(v.reduce((a2, b2) => a2 + b2, 0) / v.length) : null; };
  const classes = ['high_priority', 'potential', 'low_priority', 'unqualified'];
  const priceWords = /price|budget|expensive|cost|afford/i;
  const qualification = {
    counts: Object.fromEntries(classes.map((k) => [k, qa.filter((x) => x.classification === k).length])),
    needsDecision: qa.filter((x) => x.human_decision).length,
    avgStatedBudget: avgOf(qa.map((x) => x.budget)), avgQuotedPrice: avgOf(qa.map((x) => x.quoted_price)), avgHourly: avgOf(qa.map((x) => x.hourly)),
    conversion: Object.fromEntries(classes.map((k) => { const g = qa.filter((x) => x.classification === k); return [k, { booked: g.filter((x) => won(x.client_id)).length, total: g.length }]; })),
    budgetObjections: qCl.filter((c) => (c.objections || []).some((o) => priceWords.test(o))).length,
    lostToPrice: { observed: qCl.filter((c) => priceWords.test(c.lost_reason || '') && c.lost_reason_source === 'observed').length,
      inferred: qCl.filter((c) => priceWords.test(c.lost_reason || '') && c.lost_reason_source !== 'observed').length },
    outOfTown: (() => { const g = qCl.filter((c) => c.lead_class === 'travel'); return { booked: g.filter((c) => won(c.id)).length, total: g.length }; })(),
    estimatedOpportunityValue: qa.filter((x) => ['high_priority', 'potential'].includes(x.classification) && !won(x.client_id)).reduce((n, x) => n + (Number(x.quoted_price) || 0), 0),
  };
  // Sales funnel (internal). Cohort = leads first assessed in this range, one row per lead (client_id is the key), so a
  // lead that called three times is counted once. "Reached" uses the highest verified stage; "now" the current one.
  const fa = await q(`lead_assessments?${range(start, end, 'created_at')}&select=client_id,funnel_stage,funnel_highest,lead_outcome,price_acceptance,quoted_package,signals,economics&limit=2000`).catch(() => null);
  const funnelBlock = (() => {
    if (!Array.isArray(fa) || (fa.length && !('funnel_highest' in fa[0]))) return null;            // migration not run yet
    const seen = new Set(); const rows = fa.filter((x) => !seen.has(x.client_id) && seen.add(x.client_id));
    const idx = (st2) => Math.max(0, STAGES.indexOf(st2 || 'inquiry'));
    const reached = STAGES.map((st2, i) => rows.filter((x) => idx(x.funnel_highest) >= i).length);
    const current = Object.fromEntries(STAGES.map((st2) => [st2, rows.filter((x) => (x.funnel_stage || 'inquiry') === st2).length]));
    const steps = STAGES.slice(1).map((st2, i) => ({ from: STAGES[i], to: st2, pct: reached[i] ? Math.round(reached[i + 1] / reached[i] * 100) : null, numerator: reached[i + 1], denominator: reached[i] }));
    const priced = rows.filter((x) => x.quoted_package && x.quoted_package !== 'none');
    const rate = (k) => ({ count: priced.filter((x) => (x.price_acceptance || 'unknown') === k).length, denominator: priced.length, pct: priced.length ? Math.round(priced.filter((x) => (x.price_acceptance || 'unknown') === k).length / priced.length * 100) : null });
    const conv = (pred) => { const g = rows.filter(pred); const b2 = g.filter((x) => idx(x.funnel_highest) >= 5).length; return { booked: b2, total: g.length, pct: g.length ? Math.round(b2 / g.length * 100) : null }; };
    const by = (keyFn) => { const out = {}; for (const r of rows) { const k = keyFn(r) || 'unknown'; (out[k] = out[k] || []).push(r); } return Object.fromEntries(Object.entries(out).map(([k, g]) => [k, { booked: g.filter((x) => idx(x.funnel_highest) >= 5).length, total: g.length }])); };
    return { leads: rows.length, stages: STAGES, labels: STAGE_LABELS, reached, current, steps,
      overall: { booked: reached[5], total: reached[0], pct: reached[0] ? Math.round(reached[5] / reached[0] * 100) : null },
      priceAcceptance: { accepted: rate('accepted'), positive: rate('positive'), hesitant: rate('hesitant'), rejected: rate('rejected'), pending: rate('pending'), unknown: rate('unknown') },
      byPackage: by((r) => r.quoted_package), byEvent: by((r) => String(r.signals?.eventType || '').toLowerCase().replace(/ party$/, '') || null),
      local: conv((r) => !r.economics?.travel?.outOfTown), outOfTown: conv((r) => !!r.economics?.travel?.outOfTown),
      outcomes: Object.fromEntries(OUTCOMES.map((k) => [k, rows.filter((x) => (x.lead_outcome || 'active') === k).length])) };
  })();
  // Customer preferences (customer-first, 2026-12-29). Its own query: until the migration adds the columns it fails
  // quietly and the block is left out, so nothing else here breaks.
  const prefRows = await q(`aura_calls?${range(start, end)}&handled_by=eq.aura&select=call_id,client_id,outcome,lead_status,duration_sec,flags,interaction_pref,assist_offered,assist_accepted,prefers_human,ai_discomfort,callback_requested,link_sent&limit=2000`).catch(() => null);
  const preferences = await (async () => {
    if (!Array.isArray(prefRows)) return null;
    const spamCall = (c) => c.outcome === 'spam' || c.lead_status === 'spam';
    const genuine = prefRows.filter((c) => !spamCall(c) && c.interaction_pref && c.interaction_pref !== 'unknown');
    const ids = [...new Set(genuine.map((c) => c.client_id).filter(Boolean))];
    const cl = ids.length ? await q(`clients?id=in.(${ids.slice(0, 300).join(',')})&select=id,lead_status&limit=300`).catch(() => []) : [];
    const status = Object.fromEntries(cl.map((c) => [c.id, c.lead_status]));
    const bookedNow = (c) => ['booking_confirmed', 'booked'].includes(status[c.client_id]);
    const viaAura = (c) => bookedLeads.has(c.client_id);
    const kinds = ['personal_callback', 'details_for_callback', 'ai_information', 'ai_booking', 'undecided'];
    const by = Object.fromEntries(kinds.map((k) => { const g = genuine.filter((c) => c.interaction_pref === k);
      return [k, { calls: g.length, booked: g.filter(bookedNow).length, pct: g.length ? Math.round(g.filter(bookedNow).length / g.length * 100) : null, avgDurationSec: avg(g, 'duration_sec') }]; }));
    const cbIds = new Set(genuine.filter((c) => c.callback_requested).map((c) => c.client_id).filter(Boolean));
    return {
      genuineCalls: genuine.length, spamFiltered: prefRows.filter(spamCall).length,
      callbackRequests: genuine.filter((c) => c.callback_requested).length,
      sharedDetails: by.details_for_callback.calls, aiInformation: by.ai_information.calls, aiBooking: by.ai_booking.calls,
      assistOffered: genuine.filter((c) => c.assist_offered).length, assistAccepted: genuine.filter((c) => c.assist_accepted === true).length,
      assistDeclined: genuine.filter((c) => c.assist_accepted === false).length,
      prefersHuman: genuine.filter((c) => c.prefers_human).length, aiDiscomfort: genuine.filter((c) => c.ai_discomfort).length,
      frustration: genuine.filter((c) => (c.flags || []).includes('customer_frustration')).length,
      bookedViaAura: new Set(genuine.filter(viaAura).map((c) => c.client_id)).size,
      bookedByShineAfterCallback: [...cbIds].filter((id) => ['booking_confirmed', 'booked'].includes(status[id]) && !bookedLeads.has(id)).length,
      byPreference: by,
    };
  })();
  const money = pays.filter((p) => p.resolution !== 'refunded' && p.resolution !== 'refunded_outside_stripe');   // refunded money is not collected; dismissed (kept) money still is
  return {
    source: 'live',
    range: { from: start, to: end },
    calls: { total: calls.length, answeredByShine: calls.filter((c) => c.handled_by === 'shine').length, byAura: calls.filter((c) => c.handled_by === 'aura').length,
      byFallback: calls.filter((c) => c.handled_by === 'fallback').length, missed: ofAura.filter((c) => c.outcome === 'silent').length,
      dropped: ofAura.filter((c) => (c.flags || []).includes('dropped_call')).length, avgDurationSec: avg(ofAura, 'duration_sec'), avgLatencyMs: avg(ofAura, 'latency_ms'), toolFailures: sum(ofAura, 'tool_failures') },
    leads: { unique: leadIds.size, qualified: qualifiedIds.size, premium: uniq(calls, 'premium'), corporate: uniq(calls, 'corporate'), callbacks: uniq(calls, 'callback'), travel: new Set(reqs.filter((r) => r.kind === 'travel').map((r) => r.client_id || Math.random())).size },
    sales: { linksSent: quotes.length, bookingsFromLinks: booked.length,
      linkConversion: conv(booked.length, quotes.length, 'Booking links sent in this range that are now booked'),
      leadConversion: conv(bookedLeads.size, leadIds.size, 'Unique callers in this range who booked through a link'),
      bookedRevenue: sum(booked, 'price'), avgBookingValue: booked.length ? Math.round(sum(booked, 'price') / booked.length) : 0,
      pipelineValue: sum(quotes.filter((x) => ['open', 'checkout'].includes(x.status)), 'price'),
      depositsCollected: Math.round(money.filter(isDeposit).reduce((n, p) => n + (p.amount_cents || 0), 0) / 100),
      balancesCollected: Math.round(money.filter((p) => !isDeposit(p)).reduce((n, p) => n + (p.amount_cents || 0), 0) / 100),
      totalCollected: Math.round(money.reduce((n, p) => n + (p.amount_cents || 0), 0) / 100),
      paymentsCollected: Math.round(money.reduce((n, p) => n + (p.amount_cents || 0), 0) / 100) },
    qualification,
    funnel: funnelBlock,
    preferences,
    packages: Object.fromEntries(['deluxe', 'deluxe30', 'signature', 'premium'].map((k) => [k, booked.filter((x) => x.package === k).length])),
    followups: { enabled: (cfg[0] || {}).followups_enabled === true, sent: fups.filter((f) => f.status === 'sent' && f.quote_id).length, conversions: booked.filter((x) => quotedFups.has(x.id)).length },
    lost: Object.entries(lostMap).map(([k, count]) => ({ reason: k.split('|')[0], source: k.split('|')[1], count })).sort((a, b) => b.count - a.count),
    quality: { avgScore: avg(ofAura, 'quality_score'), needsReview: ofAura.filter((c) => c.needs_review).length,
      recent: ofAura.filter((c) => c.quality_score != null).slice(0, 15).map((c) => ({ callId: c.call_id, date: String(c.created_at).slice(0, 10), score: c.quality_score, flags: c.flags || [], outcome: c.outcome })) },
    previous: { callsTotal: prevCalls.length, bookingsFromLinks: prevBooked.length, bookedRevenue: sum(prevBooked, 'price'), linkConversionPct: pct(prevBooked.length, prevQuotes.length) },
    definitions: {
      range: 'Everything counts by the day it was created, in Austin time, from the first to the last day inclusive.',
      leads: 'Unique callers (one per client), not calls.',
      linkConversion: 'Of the booking links Aura sent in this range, how many are booked now.',
      leadConversion: 'Of the unique callers in this range, how many booked through a link.',
      bookedRevenue: 'Package prices of the bookings made from those links (the full fee, not just the deposit).',
      depositsCollected: 'Deposits paid through Stripe in this range.',
      balancesCollected: 'Balance and full payments received through Stripe in this range, deposits not included.',
      totalCollected: 'All money received through Stripe in this range (deposits plus balances), excluding payments you marked refunded.',
      paymentsCollected: 'Same as total collected (kept for older app builds).',
      answeredByShine: 'Calls you took yourself by pressing 1.',
      preferences: 'Customer preferences: calls Aura answered in this range, spam left out. Genuine calls = calls with a known preference (spam, silence and too-short calls excluded); every count below is out of genuine calls. A callback request is a choice, not a lost sale or dislike of A.I.: "Uncomfortable with A.I." counts only callers who said so. Booked via Aura = callers whose booking link from Aura is now booked. Booked by you after a callback = callers who asked for a callback and are booked now, not through an Aura link. Conversion by preference = calls with that preference whose caller is booked now / calls with that preference. Average length is per call.',
      funnel: 'Sales funnel: unique leads first assessed in this range, each counted once. Reached = the furthest verified stage a lead got to (history); Now = where leads stand today (current pipeline). Step conversion = leads that reached the next stage / leads that reached this one. Overall = converted / all leads in the cohort. Price acceptance rates: leads quoted a specific package price / those with each reaction (unknown included). Converted means a confirmed booking or payment, never a verbal yes. Lost reasons that were inferred are not facts.',
      qualification: 'Internal lead assessments made in this range. Estimated opportunity value is the quoted price of open high-priority and potential leads, an estimate, not booked revenue or money collected. Lost to price counts only reasons the caller said (observed) apart from guesses (inferred).',
    },
  };
}

// ---- Needs your attention ------------------------------------------------------------------------------------------
const REQUEST_TITLES = { callback: 'Call back', premium: 'Premium quote to send', travel: 'Out of town: confirm date and quote', corporate: 'Corporate inquiry' };
export async function attention() {
  const reqs = await sbq('callbacks?status=eq.requested&select=id,kind,client_id,call_id,requested_window,topic,phone,created_at&order=created_at.desc&limit=100').catch(() => []);
  const ids = [...new Set(reqs.map((r) => r.client_id).filter(Boolean))];
  const names = {};
  if (ids.length) (await sbq(`clients?id=in.(${ids.join(',')})&select=id,name&limit=100`).catch(() => [])).forEach((c) => { names[c.id] = c.name; });
  const items = reqs.map((r) => ({ id: String(r.id), kind: r.kind || 'callback', at: r.created_at, clientId: r.client_id || null, bookingId: null, callId: r.call_id || null,
    title: `${REQUEST_TITLES[r.kind] || 'Call back'}: ${names[r.client_id] || r.phone || 'caller'}`,
    detail: [r.requested_window && `Prefers ${r.requested_window}`, r.topic].filter(Boolean).join('. ').slice(0, 240), actions: ['done'] }));
  items.push(...await paymentsNeedingShine());
  const review = await sbq('aura_calls?needs_review=eq.true&reviewed_at=is.null&select=call_id,client_id,quality_score,flags,created_at&order=created_at.desc&limit=30').catch(() => []);
  items.push(...review.map((c) => ({ id: c.call_id, kind: 'call_review', at: c.created_at, clientId: c.client_id || null, bookingId: null, callId: c.call_id,
    title: `Call to review${c.quality_score != null ? `, score ${c.quality_score}` : ''}`, detail: (c.flags || []).slice(0, 3).join(', ').replace(/_/g, ' ') || 'Flagged by the call review.', actions: ['reviewed'] })));
  // Lead assessments (internal): a recommendation on each sales item, high-priority leads with nothing open, and the
  // order. Payments and other operational alerts stay on top; low-priority inquiries never get their own item.
  const since = new Date(Date.now() - 21 * 86400e3).toISOString();
  const as = await sbq(`lead_assessments?assessed_at=gte.${encodeURIComponent(since)}&select=client_id,classification,sales_score,commercial_score,hourly,recommendation,human_decision,dismissed_at&limit=300`).catch(() => []);
  const byClient = Object.fromEntries(as.map((a) => [a.client_id, a]));
  const brief = (a) => a && { classification: a.classification, label: CLASS_LABELS[a.classification] || null, sales: a.sales_score, commercial: a.commercial_score, hourly: a.hourly, humanDecision: !!a.human_decision, recommendation: a.recommendation };
  for (const it of items) {
    const a = it.clientId && ['callback', 'premium', 'travel', 'corporate'].includes(it.kind) ? byClient[it.clientId] : null;
    if (a) { it.assessment = brief(a); if (a.recommendation) it.detail = `${a.recommendation}${it.detail ? ` ${it.detail}` : ''}`.slice(0, 300); }
  }
  const open = new Set(items.map((i) => i.clientId).filter(Boolean));
  const hot = as.filter((a) => a.classification === 'high_priority' && !a.dismissed_at && !open.has(a.client_id));
  if (hot.length) {
    const nm = {};
    (await sbq(`clients?id=in.(${hot.map((a) => a.client_id).join(',')})&select=id,name,lead_status&limit=100`).catch(() => [])).forEach((c) => { nm[c.id] = c; });
    for (const a of hot) {
      const c = nm[a.client_id];
      if (!c || ['booking_confirmed', 'booked', 'declined', 'lost', 'spam'].includes(c.lead_status)) continue;
      items.push({ id: a.client_id, kind: 'opportunity', at: since, clientId: a.client_id, bookingId: null, callId: null, title: `High priority: ${c.name || 'caller'}`,
        detail: a.recommendation || '', actions: ['done'], assessment: brief(a) });
    }
  }
  const rank = (i) => (i.kind === 'payment' ? 0 : i.assessment?.classification === 'high_priority' ? 1 : i.assessment?.humanDecision ? 2 : i.kind === 'call_review' ? 3 : i.assessment?.classification === 'low_priority' ? 5 : 4);
  items.sort((a, b) => rank(a) - rank(b) || String(b.at).localeCompare(String(a.at)));
  const counts = {};
  items.forEach((i) => { counts[i.kind] = (counts[i.kind] || 0) + 1; });
  return { items, counts };
}

async function resolveAttention({ kind, id, action }) {
  const now = new Date().toISOString();
  if (kind === 'payment') return resolvePayment(String(id || ''), String(action || ''));
  if (kind === 'call_review') {
    if (action !== 'reviewed') return { error: 'Unknown action.' };
    await sbq(`aura_calls?call_id=eq.${encodeURIComponent(String(id || ''))}`, { method: 'PATCH', body: JSON.stringify({ reviewed_at: now }) });
    return { ok: true };
  }
  if (kind === 'opportunity') {
    if (action !== 'done' || !/^[0-9a-f-]{36}$/i.test(String(id || ''))) return { error: 'Unknown action.' };
    await sbq(`lead_assessments?client_id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ dismissed_at: now }) });
    return { ok: true };
  }
  if (['callback', 'premium', 'travel', 'corporate'].includes(kind)) {
    if (action !== 'done' || !/^\d+$|^[0-9a-f-]{36}$/i.test(String(id || ''))) return { error: 'Unknown action.' };
    await sbq(`callbacks?id=eq.${encodeURIComponent(String(id))}`, { method: 'PATCH', body: JSON.stringify({ status: 'done', updated_at: now }) });
    return { ok: true };
  }
  return { error: 'Unknown kind.' };
}

// ---- Lead assessment (internal decision support; never sent to callers or to Aura) -----------------------------------
async function loadProfit() { return ((await sbq('app_settings?id=eq.1&select=profit_settings').catch(() => []))[0] || {}).profit_settings || {}; }

/** Recompute one lead's assessment from what is on file now, store it, and return it. */
const FUNNEL_COLS = ['price_acceptance', 'price_acceptance_basis', 'price_evidence', 'price_acceptance_note', 'indicative_range', 'range_acceptance', 'funnel_stage', 'funnel_highest', 'lead_outcome', 'next_action'];
export async function assessLead(clientId, fresh = null) {
  if (!/^[0-9a-f-]{36}$/i.test(String(clientId || ''))) return null;
  const c = (await sbq(`clients?id=eq.${clientId}&select=id,name,event_type,event_date,event_time,guests,venue,notes,quoted_package,quoted_price,lead_class,lead_status,interest&limit=1`).catch(() => []))[0];
  if (!c) return null;
  let prev = (await sbq(`lead_assessments?client_id=eq.${clientId}&select=client_id,signals,overrides,dismissed_at,funnel_highest&limit=1`).catch(() => null));
  if (prev === null) prev = (await sbq(`lead_assessments?client_id=eq.${clientId}&select=client_id,signals,overrides,dismissed_at&limit=1`).catch(() => null));   // funnel columns not added yet
  if (prev === null) return null;                                     // table not there yet (migration not run)
  const old = prev[0] || null;
  const clean = Object.fromEntries(Object.entries(fresh || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  const sig = { ...(old?.signals || {}), ...clean };
  const city = sig.city || (String(c.notes || '').match(/City: ([^|]+)/) || [])[1]?.trim() || c.venue || null;
  sig.eventType = sig.eventType || c.event_type || null; sig.date = sig.date || c.event_date || null; sig.startTime = sig.startTime || c.event_time || null;
  sig.guests = sig.guests || c.guests || null; sig.interest = sig.interest || c.interest || null; if (city) sig.city = city;
  const booking = (await sbq(`bookings?client_id=eq.${clientId}&status=not.in.(cancelled,lost)&select=fee,status&order=created_at.desc&limit=1`).catch(() => []))[0];
  const date = c.event_date || (/^\d{4}-\d{2}-\d{2}$/.test(sig.date || '') ? sig.date : null);
  let dateStatus = null, alreadyInCity = false;
  if (date) {
    const pkg = POLICY_PACKAGES[c.quoted_package] || null;
    const chk = await checkDate(sb, date, { startTime: sig.startTime || c.event_time || '', minutes: pkg?.minutes || 60 }).catch(() => ({ status: 'unknown' }));
    dateStatus = chk.status;
    // Shine already travelling to that city on that date: only a yes/no is kept, never the calendar entry itself.
    if (chk.status === 'away' && city && outOfTown(city)) alreadyInCity = [...(chk.reasons || []), ...(chk.notes || [])].some((r) => String(r).toLowerCase().includes(String(city).toLowerCase().split(',')[0].trim()));
  }
  const o = old?.overrides || {};
  const lead = { package: c.quoted_package || sig.recommendedPackage || (sig.premium ? 'premium' : null), quotedPrice: c.quoted_price, confirmedPrice: booking && Number(booking.fee) > 0 ? Number(booking.fee) : null,
    city, date, corporate: c.lead_class === 'corporate' || !!sig.corporate, premium: c.lead_class === 'premium' || c.quoted_package === 'premium' || !!sig.premium,
    travelMinutes: null, travelMiles: null, travelSource: null, alreadyInCity: o.alreadyInCity ?? alreadyInCity };
  if (!lead.package && outOfTown(city) && !lead.corporate) lead.package = 'signature';      // out of town is priced from Signature
  const r = assess({ signals: sig, lead, overrides: o, dateStatus: lead.alreadyInCity && dateStatus === 'away' ? 'free' : dateStatus, settings: await loadProfit() });
  const e = r.economics;
  // Sales funnel: verified milestones only (a quote link from the quotes table, a booking, a payment).
  const quotes = await sbq(`quotes?client_id=eq.${clientId}&select=status,expires_at,package`).catch(() => []);
  const nowIso = new Date().toISOString();
  const acceptance = o.priceAcceptance ? { status: o.priceAcceptance, basis: 'shine', evidence: null, note: 'Set by you.' }
    : currentAcceptance({ status: sig.priceAcceptance ?? sig.priceReaction, forPackage: sig.priceAcceptancePackage, quotedPackage: lead.package, basis: sig.priceBasis, evidence: sig.priceEvidence });
  const facts = { ...sig, corporate: lead.corporate, premium: lead.premium, acceptance, followupPermission: r.followupPermission,
    quoteOpen: (quotes || []).some((q) => ['open', 'checkout'].includes(q.status) && String(q.expires_at || '') > nowIso),
    paid: (quotes || []).some((q) => ['paid', 'booked'].includes(q.status)) || ['deposit_paid', 'paid'].includes(String(booking?.status || '')),
    booked: !!booking && ['booked', 'confirmed', 'completed'].includes(String(booking.status || '')) || c.lead_status === 'booking_confirmed',
    lostStatus: ['lost', 'declined', 'unavailable'].includes(c.lead_status) ? c.lead_status : null,
    dateTaken: dateStatus === 'away' && !lead.alreadyInCity };
  const prevHighest = old?.funnel_highest || null;
  const fn = funnel(facts, prevHighest, { price: e.price });
  if (o.funnelStage && STAGES.includes(o.funnelStage)) { fn.stage = o.funnelStage; fn.highest = STAGES.indexOf(o.funnelStage) > STAGES.indexOf(fn.highest) ? o.funnelStage : fn.highest; }
  if (o.leadOutcome && OUTCOMES.includes(o.leadOutcome)) fn.outcome = o.leadOutcome;
  const row = { client_id: clientId, sales_score: r.sales.score, sales_status: r.sales.status, sales_confidence: r.sales.confidence,
    commercial_score: r.commercial.score, commercial_status: r.commercial.status, commercial_confidence: r.commercial.confidence,
    classification: r.classification, human_decision: r.humanDecision, human_reasons: r.humanReasonText, budget: sig.budget ?? o.budget ?? null,
    quoted_package: lead.package, quoted_price: e.price, price_status: e.priceStatus, travel_miles: e.travel.miles, travel_minutes: e.travel.minutes, travel_source: e.travel.source,
    direct_expenses: e.directExpenses, total_minutes: e.totalMinutes, contribution: e.contribution, hourly: e.hourly,
    economics: e, components: { sales: r.sales.components, commercial: r.commercial.components }, signals: sig, overrides: o,
    missing: r.missing, evidence: r.sales.evidence, recommendation: r.recommendation, followup_permission: r.followupPermission, date_status: dateStatus, assessed_at: new Date().toISOString(),
    price_acceptance: acceptance.status, price_acceptance_basis: acceptance.basis, price_evidence: acceptance.evidence, price_acceptance_note: acceptance.note,
    indicative_range: sig.indicativeRange || null, range_acceptance: sig.rangeAcceptance || null,
    funnel_stage: fn.stage, funnel_highest: fn.highest, lead_outcome: fn.outcome, next_action: fn.next };
  const write = (r2) => old ? sbq(`lead_assessments?client_id=eq.${clientId}`, { method: 'PATCH', body: JSON.stringify(r2) }) : sbq('lead_assessments', { method: 'POST', body: JSON.stringify(r2) });
  // Before the funnel migration runs, the new columns do not exist: save everything else rather than nothing.
  await write(row).catch(async () => { const r2 = { ...row }; for (const k of FUNNEL_COLS) delete r2[k]; await write(r2); });
  return { ...row, label: CLASS_LABELS[row.classification] || null, overridden: !!r.overridden, targetHourly: e.targetHourly,
    price_acceptance_label: ACCEPTANCE_LABELS[acceptance.status], funnel_stage_label: STAGE_LABELS[fn.stage], funnel_highest_label: STAGE_LABELS[fn.highest], lead_outcome_label: OUTCOME_LABELS[fn.outcome],
    funnel_overridden: !!(o.funnelStage || o.leadOutcome || o.priceAcceptance) };
}

async function leadAssessmentFor(clientId) {
  const a = await assessLead(clientId);
  return a ? { assessment: a } : { error: 'No assessment for this lead (or the lead assessment update is not in the database yet).' };
}

const OVERRIDE_NUM = ['price', 'budget', 'travelMinutes', 'travelMiles', 'waitingMinutes'];
/** Shine's manual figures. A null value removes that override; numbers are validated; anything else is ignored. */
async function saveLeadOverrides(clientId, input = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(clientId || ''))) return { error: 'Bad lead.' };
  const cur = ((await sbq(`lead_assessments?client_id=eq.${clientId}&select=overrides&limit=1`).catch(() => []))[0] || {}).overrides || {};
  const o = { ...cur };
  const inp = input && typeof input === 'object' ? input : {};
  for (const k of OVERRIDE_NUM) if (k in inp) { const n = Number(inp[k]); if (inp[k] === null || inp[k] === '') delete o[k]; else if (Number.isFinite(n) && n >= 0 && n < 1e6) o[k] = n; }
  if ('travelSource' in inp && ['map', 'manual'].includes(inp.travelSource)) o.travelSource = inp.travelSource;
  if ('priceStatus' in inp && ['confirmed', 'quoted'].includes(inp.priceStatus)) o.priceStatus = inp.priceStatus;
  if ('alreadyInCity' in inp) { if (inp.alreadyInCity === null) delete o.alreadyInCity; else o.alreadyInCity = !!inp.alreadyInCity; }
  if ('priceAcceptance' in inp) { if (ACCEPTANCE.includes(inp.priceAcceptance)) o.priceAcceptance = inp.priceAcceptance; else delete o.priceAcceptance; }
  if ('funnelStage' in inp) { if (STAGES.includes(inp.funnelStage)) o.funnelStage = inp.funnelStage; else delete o.funnelStage; }
  if ('leadOutcome' in inp) { if (OUTCOMES.includes(inp.leadOutcome)) o.leadOutcome = inp.leadOutcome; else delete o.leadOutcome; }
  if ('classification' in inp) { if (['high_priority', 'potential', 'low_priority', 'unqualified'].includes(inp.classification)) o.classification = inp.classification; else delete o.classification; }
  if (inp.expenses && typeof inp.expenses === 'object') {
    const ex = { ...(o.expenses || {}) };
    for (const k of ['parking', 'tolls', 'airfare', 'lodging', 'other']) if (k in inp.expenses) {
      const v = inp.expenses[k]; const n = Number(v?.amount);
      if (v === null || v?.amount === null || v?.amount === '') delete ex[k]; else if (Number.isFinite(n) && n >= 0 && n < 1e6) ex[k] = { amount: n, status: v.status === 'confirmed' ? 'confirmed' : 'estimated' };
    }
    o.expenses = ex;
  }
  if (inp.reimbursable && typeof inp.reimbursable === 'object') {
    const n = Number(inp.reimbursable.amount);
    if (inp.reimbursable.amount === null || inp.reimbursable.amount === '') delete o.reimbursable; else if (Number.isFinite(n) && n >= 0) o.reimbursable = { amount: n, confirmed: !!inp.reimbursable.confirmed };
  }
  const exists = await sbq(`lead_assessments?client_id=eq.${clientId}&select=client_id&limit=1`).catch(() => null);
  if (exists === null) return { error: 'The lead assessment update is not in the database yet.' };
  if (exists.length) await sbq(`lead_assessments?client_id=eq.${clientId}`, { method: 'PATCH', body: JSON.stringify({ overrides: o }) });
  else await sbq('lead_assessments', { method: 'POST', body: JSON.stringify({ client_id: clientId, overrides: o, signals: {} }) });
  return leadAssessmentFor(clientId);
}

async function getProfitSettings() {
  const rows = await sbq('app_settings?id=eq.1&select=profit_settings').catch(() => null);
  if (rows === null) return { error: 'The lead assessment update is not in the database yet.' };
  return { settings: profitSettings((rows[0] || {}).profit_settings || {}) };
}
async function saveProfitSettings(input = {}) {
  const s = profitSettings(input || {});                     // validated and complete; bad numbers fall back to defaults
  await sbq('app_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ profit_settings: s }) });
  return { ok: true, settings: s };
}

async function callDetail(callId) {
  const id = String(callId || '');
  if (!/^[\w:.-]{4,90}$/.test(id)) return { error: 'Bad call id.' };
  const c = (await sbq(`aura_calls?call_id=eq.${encodeURIComponent(id)}&select=*&limit=1`))[0];
  if (!c) return { error: 'Not found.' };
  return { call: { callId: c.call_id, date: c.started_at || c.created_at, from: c.from_number || null, outcome: c.outcome || null, score: c.quality_score ?? null,
    flags: c.flags || [], needsReview: !!c.needs_review, summary: c.summary || null, transcript: c.transcript || null, transcriptPurgedAt: c.transcript_purged_at || null,
    review: c.quality || null, clientId: c.client_id || null, handledBy: c.handled_by || null } };
}
