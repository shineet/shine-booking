// Aura 2.0 test world (shared by scenarios.test.mjs and simulate.mjs). Was the top of the scenario suite (spec §20): the 36 scenarios, each with expected outcomes checked deterministically.
// Fully isolated: every network call (Supabase, Retell, Twilio, Stripe, Resend, Anthropic, APNs) is answered by the
// in-memory fakes below. Nothing real is texted, charged, booked or written.
//   node test/aura2/scenarios.test.mjs
// Conversation QUALITY is judged separately (test/aura2/simulate.mjs + lib/call-quality.js); this file checks rules.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
Object.assign(process.env, {
  SUPABASE_URL: 'https://sb.test', SUPABASE_SECRET_KEY: 'k', RETELL_API_KEY: 'rk', RETELL_LINE_AGENT: 'agent_line',
  TWILIO_TOKEN: 'tok', TWILIO_SID: 'AC1', TWILIO_FROM: '+17372715308', STRIPE_SECRET_KEY: 'sk_test_fake', RESEND_KEY: 're_fake',
  ANTHROPIC_KEY: 'ak_fake', CRON_SECRET: 'cron', STRIPE_WEBHOOK_SECRET: 'whsec_test', DASHBOARD_PASSWORD: 'pw', VOICE_TEST: '1',
});

// ---------------------------------------------------------------- fake Supabase (enough PostgREST for this code)
const DB = { clients: [], messages: [], bookings: [], family_note: [{ id: 1, content: '' }], app_settings: [{ id: 1 }], quotes: [], followups: [], callbacks: [], aura_calls: [], fulfillments: [] };
const UNIQUE = {
  quotes: [(r, all) => ['checkout', 'paid'].includes(r.status) && all.some((x) => x !== r && ['checkout', 'paid'].includes(x.status) && x.event_date === r.event_date), (r, all) => r.stripe_session_id && all.some((x) => x !== r && x.stripe_session_id === r.stripe_session_id)],
  followups: [(r, all) => all.some((x) => x !== r && x.kind === r.kind && (r.quote_id ? x.quote_id === r.quote_id : (!x.quote_id && x.client_id === r.client_id)))],
  fulfillments: [(r, all) => all.some((x) => x !== r && x.session_id === r.session_id)],
  callbacks: [(r, all) => r.call_id && all.some((x) => x !== r && x.call_id === r.call_id && (x.kind || 'callback') === (r.kind || 'callback'))],
  aura_calls: [(r, all) => all.some((x) => x !== r && x.call_id === r.call_id)],
  outbound_sends: [(r, all) => all.some((x) => x !== r && x.key === r.key)],
  outbound_inbox: [(r, all) => all.some((x) => x !== r && x.key === r.key)],
};
let failTable = null;   // simulate an outage of one table
function cond(expr) {
  // returns predicate for "col.op.value" or "and(...)" pieces used inside or=()
  const m = expr.match(/^and\((.*)\)$/);
  if (m) { const parts = splitTop(m[1]); const ps = parts.map(cond); return (r) => ps.every((p) => p(r)); }
  const [col, op, ...rest] = expr.split('.'); return pred(col, `${op}.${rest.join('.')}`);
}
function splitTop(s) { const out = []; let d = 0, cur = ''; for (const ch of s) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && d === 0) { out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; }
function pred(col, v) {
  const [op, ...r] = v.split('.'); const val = decodeURIComponent(r.join('.'));
  const cmp = (a, b) => (Date.parse(a) && Date.parse(b) && /\d{4}-/.test(String(b)) ? Date.parse(a) - Date.parse(b) : Number(a) - Number(b));
  switch (op) {
    case 'eq': return (x) => String(x[col] ?? '') === val;
    case 'neq': return (x) => String(x[col] ?? '') !== val;
    case 'like': { const re = new RegExp('^' + val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\s\\S]*') + '$'); return (x) => re.test(String(x[col] ?? '')); }
    case 'in': { const set = val.replace(/^\(|\)$/g, '').split(',').map((v) => v.replace(/^"|"$/g, '')); return (x) => set.includes(String(x[col])); }
    case 'gt': return (x) => x[col] != null && cmp(x[col], val) > 0;
    case 'gte': return (x) => x[col] != null && cmp(x[col], val) >= 0;
    case 'lt': return (x) => x[col] != null && cmp(x[col], val) < 0;
    case 'ilike': { const re = new RegExp(val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\s\\S]*'), 'i'); return (x) => re.test(String(x[col] ?? '')); }
    case 'not': if (r[0] === 'in') { const set = decodeURIComponent(r.slice(1).join('.')).replace(/^\(|\)$/g, '').split(','); return (x) => !set.includes(String(x[col])); } return r[0] === 'is' ? (x) => x[col] != null : () => true;
    case 'is': return val === 'null' ? (x) => x[col] == null : (x) => String(x[col]) === val;
    default: return () => true;
  }
}
function sbFake(url, init) {
  const u = new URL(url); const table = u.pathname.replace('/rest/v1/', ''); const method = init.method || 'GET';
  if (failTable === table) return new Response('{"message":"down"}', { status: 503 });
  const rows = DB[table] || (DB[table] = []);
  const filters = [];
  for (const [k, v] of u.searchParams) {
    if (['select', 'order', 'limit'].includes(k)) continue;
    if (k === 'or') { const ps = splitTop(v.replace(/^\(|\)$/g, '')).map(cond); filters.push((r) => ps.some((p) => p(r))); continue; }
    filters.push(pred(k, v));
  }
  const match = rows.filter((r) => filters.every((f) => f(r)));
  const lim = Number(u.searchParams.get('limit')) || Infinity;
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  // order=col.asc|desc, as PostgREST does (stable, so equal values keep insertion order).
  const ord = u.searchParams.get('order');
  if (method === 'GET' && ord) { const [col, dir] = ord.split(',')[0].split('.'); const k = (r) => r[col] ?? ''; match.sort((x, y) => (k(x) < k(y) ? -1 : k(x) > k(y) ? 1 : 0) * (dir === 'desc' ? -1 : 1)); }
  if (method === 'GET') return json(match.slice(0, lim));
  const body = init.body ? JSON.parse(init.body) : {};
  if (method === 'POST') {
    const list = Array.isArray(body) ? body : [body]; const made = [];
    for (const b of list) {
      const r = { id: b.id || crypto.randomUUID(), created_at: new Date(clock()).toISOString(), ...b };
      rows.push(r);
      if ((UNIQUE[table] || []).some((u2) => u2(r, rows))) { rows.splice(rows.indexOf(r), 1); if (/ignore-duplicates/.test(init.headers?.Prefer || '')) continue; return json({ code: '23505', message: 'duplicate key value' }, 409); }
      made.push(r);
    }
    return json(made, 201);
  }
  if (method === 'PATCH') {
    const before = match.map((r) => ({ ...r }));
    match.forEach((r) => Object.assign(r, body));
    if (match.some((r) => (UNIQUE[table] || []).some((u2) => u2(r, rows)))) { match.forEach((r, i) => { Object.keys(r).forEach((k) => delete r[k]); Object.assign(r, before[i]); }); return json({ code: '23505', message: 'duplicate key value' }, 409); }
    return json(match);
  }
  return json([]);
}

// ---------------------------------------------------------------- fake world
let NOW = Date.parse('2027-02-01T16:00:00Z');   // 10am Austin
const clock = () => NOW;
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
const SENT = [], PUSHES = [], EMAILS = [], STRIPE = { sessions: {}, created: [], idem: {}, refunds: [] };
let retellCall = null, smsFails = false, registerFails = false, retellCallsSeen = [];
let anthropicHook = null, emailFails = false; const RESEND_EVENTS = {};
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  if (url.startsWith('https://sb.test/rest/v1/')) return sbFake(url, init);
  if (url.includes('api.twilio.com')) { if (smsFails) return json(smsFails === 500 ? { message: 'down' } : { message: 'fail', code: smsFails === 21610 ? 21610 : 21211 }, smsFails === 500 ? 500 : 400); const p = new URLSearchParams(init.body); SENT.push({ to: p.get('To'), body: p.get('Body'), cb: p.get('StatusCallback') }); return json({ sid: 'SM' + SENT.length }, 201); }
  if (url.includes('api.resend.com/emails/') && (init.method || 'GET') === 'GET') { const id = url.split('/').pop(); return json({ id, last_event: RESEND_EVENTS[id] || 'delivered' }); }
  if (url.includes('api.resend.com')) { if (emailFails) return json({ message: 'fail' }, 422); EMAILS.push(JSON.parse(init.body)); return json({ id: EMAILS.length > 0 ? `em${EMAILS.length === 1 ? '' : EMAILS.length}` : 'em' }); }
  if (url.includes('api.anthropic.com') && anthropicHook) { const out = await anthropicHook(JSON.parse(init.body)); return out instanceof Response ? out : json(out); }
  if (url.includes('api.anthropic.com')) return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"overall":82,"scores":{},"recommendations":["Ask the start time earlier."],"needs_review":false}' }] });
  if (url.includes('api.retellai.com/v2/register-phone-call')) { if (registerFails) return json({ error: 'down' }, 503); const b = JSON.parse(init.body); retellCallsSeen.push(b); return json({ call_id: 'call_reg_' + retellCallsSeen.length }, 201); }
  if (url.includes('api.retellai.com/v2/get-call/')) return json(retellCall);
  if (url.includes('api.retellai.com/v2/update-live-call')) return json({});
  if (url.includes('api.stripe.com/v1/refunds')) { const pi = new URL(url).searchParams.get('payment_intent'); return json({ data: STRIPE.refunds.filter((r) => r.payment_intent === pi) }); }
  if (url.includes('api.stripe.com/v1/checkout/sessions/')) { const id = url.split('/').pop(); return STRIPE.sessions[id] ? json(STRIPE.sessions[id]) : json({ error: { message: 'no such session' } }, 404); }
  if (url.includes('api.stripe.com/v1/checkout/sessions')) {
    const p = new URLSearchParams(init.body);
    const idem = init.headers && init.headers['Idempotency-Key'];
    if (idem && STRIPE.idem[idem]) return json(STRIPE.idem[idem]);   // Stripe: same key, same session
    const id = 'cs_test_' + (STRIPE.created.length + 1);
    const md = {}; for (const [k, v] of p) { const m = k.match(/^metadata\[(.+)\]$/); if (m) md[m[1]] = v; }
    const s = { id, url: `https://checkout.stripe.test/${id}`, amount_total: Number(p.get('line_items[0][price_data][unit_amount]')), currency: p.get('line_items[0][price_data][currency]'), metadata: md, payment_intent: 'pi_' + id, payment_status: 'unpaid', expires_at: p.get('expires_at') };
    STRIPE.created.push(s); STRIPE.sessions[id] = s; if (idem) STRIPE.idem[idem] = s; return json(s);
  }
  if (url.includes('/api/select-package')) { const b = JSON.parse(init.body); return selectPackage(b); }
  if (url.includes('api.push.apple.com') || url.includes('apns')) { PUSHES.push(url); return json({}); }
  return json({});
};
// Stand-in for select-package called by the webhook: makes the booking row like the real one.
let selectPackageFails = false;
// Mirrors the real reuse rule: the client's current booking is reused unless it is finished/cancelled or (for a paid
// quote, which passes eventDate) on another date.
async function selectPackage(b) {
  if (selectPackageFails) return new Response('{"error":"boom"}', { status: 500 });
  SP_CALLS.push(b);
  const c = DB.clients.find((x) => x.id === b.clientId);
  const cur = c && c.booking_id && DB.bookings.find((x) => x.id === c.booking_id);
  const reuse = cur && !['completed', 'cancelled', 'lost'].includes(cur.status) && !(b.eventDate && cur.event_date && cur.event_date !== b.eventDate);
  if (reuse) { cur.fee = b.price ?? cur.fee; if (!cur.event_date && b.eventDate) cur.event_date = b.eventDate; return new Response('{"ok":true}', { status: 200 }); }
  const id = crypto.randomUUID();
  DB.bookings.push({ id, client_id: b.clientId, client_name: 'Test', status: 'booked', event_date: b.eventDate || null, fee: b.price ?? null });
  if (c) c.booking_id = id;
  return new Response('{"ok":true}', { status: 200 });
}
const SP_CALLS = [];

const voice = (await import(path.join(ROOT, 'api/voice.js'))).default;
const voiceMod = await import(path.join(ROOT, 'api/voice.js'));
const stripe = (await import(path.join(ROOT, 'api/stripe.js'))).default;
const policy = await import(path.join(ROOT, 'lib/aura-policy.js'));
const { PROMPT, TOOLS } = await import(path.join(ROOT, 'lib/aura-prompt.js'));
const { checkCall } = await import(path.join(ROOT, 'lib/call-quality.js'));
const { makeToken } = await import(path.join(ROOT, 'lib/dashboard-token.js'));

async function call(handler, { method = 'POST', query = {}, body = {}, headers = {} } = {}) {
  const qs = new URLSearchParams(query).toString();
  const req = { method, url: `/api/x${qs ? `?${qs}` : ''}`, query, headers: { host: 'shine-booking.vercel.app', ...headers }, body };
  const out = { status: 0, body: '', headers: {} };
  const res = { setHeader: (k, v) => (out.headers[k] = v), status(c) { out.status = c; return this; }, send(b) { out.body = b; return this; }, json(o) { out.body = JSON.stringify(o); return this; }, end() { return this; } };
  await handler(req, res);
  try { out.json = JSON.parse(out.body); } catch {}
  return out;
}
function twilio(query, params) {
  const qs = new URLSearchParams(query).toString();
  const url = `https://shine-booking.vercel.app/api/x${qs ? `?${qs}` : ''}`;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const sig = crypto.createHmac('sha1', 'tok').update(data).digest('base64');
  return call(voice, { query, body: params, headers: { 'x-twilio-signature': sig } });
}
let callN = 0;
function live(extra = {}) { callN++; retellCall = { call_id: `call_scn_${String(callN).padStart(6, '0')}`, agent_id: 'agent_line', call_status: 'ongoing', metadata: { line: 'business' }, from_number: '+15125550100', ...extra }; return retellCall.call_id; }
const fn = async (name, args) => (await call(voice, { query: { step: 'fn' }, body: { name, call: { call_id: retellCall.call_id }, args } })).json;
const private1 = { name: 'Sarah Lopez', event_type: 'bachelorette party', paid_by: 'person', city: 'Austin', guest_of_honor: 'Megan' };

export { SP_CALLS };
export { DB, SENT, EMAILS, STRIPE, PUSHES, voice, voiceMod, stripe, policy, PROMPT, TOOLS, checkCall, makeToken, call, twilio, live, fn, private1, clock };
export const world = { set anthropic(f) { anthropicHook = f; }, set emailFails(v) { emailFails = v; }, resendEvents: RESEND_EVENTS, set now(v) { NOW = v; }, get now() { return NOW; }, set smsFails(v) { smsFails = v; }, set registerFails(v) { registerFails = v; }, set failTable(v) { failTable = v; }, set selectPackageFails(v) { selectPackageFails = v; }, get retellCall() { return retellCall; }, set retellCall(v) { retellCall = v; }, retellCallsSeen };
