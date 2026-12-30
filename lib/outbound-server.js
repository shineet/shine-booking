// Outbound Aura: every network step (app endpoints, Twilio call legs, Retell tools and webhook, the sweep).
// Reached from api/voice.js only for steps starting with "ob-"; inbound steps never come here, and nothing here
// is reachable by the inbound agent (each Retell request is checked against the OUTBOUND agent id and the call row).
//
// Kill switches, any one of which stops every outbound call: env OUTBOUND_DISABLED=1, RETELL_OUTBOUND_AGENT unset,
// app_settings.outbound_settings.enabled false (the default). Live customer calls also need live_calls true
// (default false); until then only Shine's test numbers can be called.

import crypto from 'node:crypto';
import { sbq } from './quotes.js';
import { createAssignmentQuote } from './quotes.js';
import { checkDate } from './availability.js';
import { tokenValid } from './dashboard-token.js';
import { normalizeAcceptance, ACCEPTANCE } from './funnel.js';
import { money, depositFor, inServiceArea } from './aura-policy.js';
import {
  STATUS_LABELS, SOURCE_LABELS, groupOf, CLOSED, settingsFrom, normalizeAssignment, saveErrors, authorityChanges, AUTHORITY_FIELDS,
  consentFor, callGate, readiness, onBudget, onPropose, onReaction, quoteCheck, economicsFor, greetingFor, welcomeDraft, consentRequestDraft,
  outboundStage, highestStage, postCallSummary, checkOutboundCall, OUTBOUND_REVIEW_FLAGS, FLAG_LABELS, last10, isTestNumber,
} from './outbound.js';
import { callVariables, offerText } from './outbound-prompt.js';
import { parseInstruction, parseDeterministic } from './outbound-parse.js';
import { msgAction, msgDetail, msgListFields, msgStatus, sweepMessages, suppressEmailFor } from './outbound-text.js';
import { msgAnalytics } from './outbound-msg.js';

const AGENT = () => process.env.RETELL_OUTBOUND_AGENT || '';
const KEY = () => process.env.RETELL_API_KEY || '';
const OFF = () => process.env.OUTBOUND_DISABLED === '1';
const sbSoft = (p, init) => sbq(p, init).catch((e) => { console.error('outbound db', e.message); return null; });
const sb = { soft: sbSoft };
const avSb = async (p) => { try { return await sbq(p); } catch { return null; } };   // checkDate's reader
const iso = () => new Date().toISOString();
/** Push to Shine and log it on the assignment. */
export async function notify(deps, a, title, body) {
  try { (deps?.pushShine || pushDefault)(title, body, a?.client_id || null); } catch (e) { console.error('outbound notify', e.message); }
  if (a?.id) await event(a.id, 'notified', 'system', `Notified Shine: ${title}. ${body}`);
}

async function retell(method, path, body, ms = 6000) {
  const r = await fetch(`https://api.retellai.com${path}`, { method, signal: AbortSignal.timeout(ms), headers: { authorization: `Bearer ${KEY()}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`retell ${r.status} ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : {};
}

// ---------------------------------------------------------------- storage

export async function loadSettings() {
  const rows = await sbSoft('app_settings?id=eq.1&select=outbound_settings,profit_settings');
  const r = Array.isArray(rows) && rows[0] ? rows[0] : {};
  return { settings: settingsFrom(r.outbound_settings || {}), profit: r.profit_settings || {} };
}
export const fromRow = (row) => (row ? { ...(row.data || {}), id: row.id, status: row.status, state: row.state || {}, authority_version: row.authority_version || 1, authorized_by: row.authorized_by,
  attempts: row.attempts || 0, last_attempt_at: row.last_attempt_at, funnel_highest: row.funnel_highest, welcome_task: row.welcome_task || 'none', client_id: row.client_id,
  created_at: row.created_at, updated_at: row.updated_at, next_followup_at: row.next_followup_at || null } : null);
export async function getAssignment(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  const rows = await sbq(`outbound_assignments?id=eq.${id}&select=*&limit=1`);
  return fromRow(rows[0]);
}
export async function patchAssignment(id, fields) {
  await sbq(`outbound_assignments?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ ...fields, updated_at: iso() }) });
}
export async function event(id, kind, actor, text, extra = {}) {
  await sbSoft('outbound_events', { method: 'POST', body: JSON.stringify([{ assignment_id: id, kind, actor, text: String(text).slice(0, 1000), price: extra.price ?? null, data: extra.data || null }]) });
}
export async function setState(a, patch, status) {
  const state = { ...a.state, ...patch };
  const quote = await openQuote(a.id);
  const stage = outboundStage(a, state, quote);
  const fields = { state, funnel_highest: highestStage(a.funnel_highest, stage) };
  if (status) fields.status = status;
  await patchAssignment(a.id, fields);
  a.state = state; if (status) a.status = status; a.funnel_highest = fields.funnel_highest;
  return a;
}
async function openQuote(id) {
  const rows = await sbSoft(`quotes?assignment_id=eq.${id}&select=id,price,deposit,status,authority_version,created_at&order=created_at.desc&limit=1`);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
export async function suppressed(phone) {
  const ten = last10(phone);
  if (ten.length !== 10) return false;
  const [s, c] = await Promise.all([
    sbSoft(`outbound_suppression?phone10=eq.${ten}&select=phone10&limit=1`),
    sbSoft(`clients?phone=ilike.${encodeURIComponent(`*${ten.slice(0, 3)}*${ten.slice(3, 6)}*${ten.slice(6)}`)}&followup_optout=eq.true&select=id&limit=1`),
  ]);
  // Unreadable = treat as suppressed (never call when the opt-out list cannot be checked).
  if (s === null) return true;
  return (s && s.length > 0) || (c && c.length > 0);
}
export async function suppress(phone, reason, source) {
  const ten = last10(phone);
  if (ten.length !== 10) return;
  await sbSoft('outbound_suppression', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify([{ phone10: ten, reason: String(reason).slice(0, 300), source }]) });
  // One opt-out list (2026-12-28): the phone follow-ups read clients.followup_optout, so set it too.
  await sbSoft(`clients?phone=ilike.${encodeURIComponent(`*${ten.slice(0, 3)}*${ten.slice(3, 6)}*${ten.slice(6)}`)}`, { method: 'PATCH', body: JSON.stringify({ followup_optout: true }) });
  // Every other open assignment for that number stops too.
  const others = await sbSoft(`outbound_assignments?phone10=eq.${ten}&status=not.in.(confirmed,opted_out,cancelled,expired,declined,taken_over)&select=id`);
  for (const o of others || []) { await patchAssignment(o.id, { status: 'opted_out' }); await event(o.id, 'opt_out', 'system', 'Stopped: this number asked not to be contacted.'); }
}
async function activeCall(id) {
  const rows = await sbSoft(`outbound_calls?assignment_id=eq.${id}&status=in.(queued,ringing,in-progress,registered)&select=id,created_at&limit=1`);
  if (rows === null) return true;
  // A row stuck for over an hour is not a live call.
  return rows.some((r) => Date.now() - new Date(r.created_at) < 3600e3);
}
async function gateFor(a, settings, now = new Date()) {
  const [sup, act, avail] = await Promise.all([suppressed(a.phone), activeCall(a.id), a.event_date ? checkDate(avSb, a.event_date, { startTime: a.start_time || '', minutes: a.duration_minutes || 60 }).catch(() => ({ status: 'unknown' })) : null]);
  return { ...callGate(a, { now, settings, suppressed: sup, activeCall: act, attempts: a.attempts, lastAttemptAt: a.last_attempt_at, avail }), avail };
}

// ---------------------------------------------------------------- app endpoints

function publicAssignment(a) {
  return { ...a, status_label: STATUS_LABELS[a.status] || a.status, group: groupOf(a.status), current_offer: a.state?.current_offer ?? null, customer_budget: a.state?.customer_budget ?? null,
    agreed_price: a.state?.agreed_price ?? null, price_acceptance: a.state?.price_acceptance || 'unknown', price_evidence: a.state?.price_evidence || '', next_action: a.state?.next_action || nextFor(a),
    funnel_stage: a.funnel_highest || 'inquiry', outcome: a.state?.outcome || null };
}
function nextFor(a) {
  return {
    draft: 'Review and activate', awaiting_consent: 'Get written permission for an A.I. call, or contact them yourself', ready: 'Start the call when you are ready',
    scheduled: 'Aura calls at the scheduled time', no_answer: 'No answer; try again only if attempts allow', voicemail: 'Wait for them to reply',
    callback_requested: 'Call them back at the time they asked', decision_pending: 'They are deciding; follow up only as agreed', needs_approval: 'Your decision is needed',
    platform_task: 'Send the quote through the platform', quote_sent: 'Waiting for the deposit', confirmed: 'Send your personal welcome', paused: 'Resume when ready',
  }[a.status] || '';
}

async function list() {
  const { settings } = await loadSettings();
  await sweep({ quiet: true }).catch((e) => console.error('outbound sweep', e.message));
  const rows = await sbq('outbound_assignments?select=*&order=updated_at.desc&limit=200');
  const pend = {};
  try { for (const d of await sbq('outbound_drafts?status=eq.pending&select=assignment_id&limit=500')) pend[d.assignment_id] = (pend[d.assignment_id] || 0) + 1; } catch { /* table not there yet */ }
  return { settings, assignments: rows.map((r) => { const a = publicAssignment(fromRow(r)); return { id: a.id, customer_name: a.customer_name, source: a.source, event_type: a.event_type, event_date: a.event_date, city: a.city,
    status: a.status, status_label: a.status_label, group: a.group, opening_price: a.opening_price, min_price: a.min_price, agreed_price: a.agreed_price, next_action: a.next_action, updated_at: a.updated_at,
    consent_status: a.consent?.voice_ai?.status || 'none', scheduled_at: a.call_after || null, ...msgListFields(a, r), pending_drafts: pend[a.id] || 0, price_mode: a.price_mode || 'set', phone: a.phone || null, email: a.email || null, client_id: r.client_id || a.client_id || null }; }) };
}

async function detail(id) {
  const a = await getAssignment(id);
  if (!a) return { error: 'Not found.' };
  const { settings, profit } = await loadSettings();
  const [gate, events, calls, quotes] = await Promise.all([
    gateFor(a, settings),
    sbq(`outbound_events?assignment_id=eq.${id}&select=at,kind,actor,text,price&order=at.asc&limit=300`).catch(() => []),
    sbq(`outbound_calls?assignment_id=eq.${id}&select=call_id,created_at,status,answered_by,duration_sec,outcome,transcript,flags,quality,test&order=created_at.desc&limit=20`).catch(() => []),
    sbq(`quotes?assignment_id=eq.${id}&select=id,price,deposit,status,authority_version,created_at&order=created_at.desc&limit=10`).catch(() => []),
  ]);
  const booked = quotes.find((q) => ['paid', 'booked'].includes(q.status));
  const eco = economicsFor(a, a.state, profit, settings, booked ? { revenue: booked.price, collected: booked.deposit, note: 'Deposit collected; the balance is due on the day.' } : null);
  const quote = quotes[0] || null;
  return {
    assignment: publicAssignment(a), gate: { ok: gate.ok, reasons: gate.reasons }, economics: eco,
    events: events.map((e) => ({ at: e.at, kind: e.kind, actor: e.actor, text: e.text, price: e.price })),
    calls: calls.map((c) => ({ call_id: c.call_id, at: c.created_at, status: c.status, answered_by: c.answered_by, duration_sec: c.duration_sec, outcome: c.outcome, test: !!c.test,
      transcript: (c.transcript || []).map((t) => ({ role: t.role, text: t.content })), flags: (c.flags || []).map((f) => FLAG_LABELS[f] || f), quality: c.quality || null })),
    quotes: quotes.map((q) => ({ ...q, url: ['open', 'checkout'].includes(q.status) ? `https://shine-booking.vercel.app/pricing.html?qt=${q.id}` : null })),
    summary: postCallSummary(a, a.state, { outcome: STATUS_LABELS[a.status], next: nextFor(a), quote, economics: eco }),
    welcome: a.welcome_task === 'pending' ? welcomeDraft(a) : null,
    greeting_preview: greetingFor(a, settings),
    messaging: await msgDetail(a).catch((e) => { console.error('outbound msg detail', e.message); return null; }),
  };
}

/** For server code (a new Bark lead): the same checks and log as the app's save. */
export async function saveAssignment(b, by) { return save(b, by); }
async function save(b, by = 'shine (app)') {
  const prev = b.id ? await getAssignment(b.id) : null;
  if (b.id && !prev) return { error: 'Not found.' };
  if (prev && CLOSED.has(prev.status) && prev.status !== 'taken_over') return { error: 'This assignment is closed. Make a new one.' };
  const a = normalizeAssignment(b.assignment || {}, prev || {});
  if (!a.expires_at) a.expires_at = new Date(Date.now() + 7 * 86400e3).toISOString();
  const errs = saveErrors(a);
  if (errs.length) return { error: `Needed: ${errs.join(', ')}.` };
  const changes = prev ? authorityChanges(prev, a) : [];
  if (prev && changes.length && b.confirm !== true) return { needsConfirm: true, changes };
  const { settings } = await loadSettings();
  if (!prev) {
    const row = { data: a, status: 'draft', phone10: last10(a.phone) || null, email_lc: a.email ? a.email.toLowerCase() : null, state: {}, authority_version: 1, authorized_by: by, attempts: 0, expires_at: a.expires_at };
    const made = await sbq('outbound_assignments', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify([row]) });
    const id = made[0].id;
    if (a.price_mode === 'shine') await event(id, 'created', by.startsWith('aura') ? 'system' : 'shine', `Assignment created: Shine prices this one himself (Aura names no figures), ${a.channel === 'sms' ? 'by text' : 'by email'}.`, { data: { authority: pick(a, AUTHORITY_FIELDS) } });
    else await event(id, 'created', by.startsWith('aura') ? 'system' : 'shine', `Assignment created: open ${money(a.opening_price)}, minimum ${money(a.min_price)}${a.ladder.length ? `, steps ${a.ladder.map(money).join(', ')}` : ''}, ${a.duration_minutes} min, booking ${a.booking_authority}.`, { data: { authority: pick(a, AUTHORITY_FIELDS) } });
    return { ok: true, id, assignment: publicAssignment(await getAssignment(id)) };
  }
  const fields = { data: { ...prev, ...a, id: undefined, state: undefined }, phone10: last10(a.phone) || null, email_lc: a.email ? a.email.toLowerCase() : null, expires_at: a.expires_at };
  delete fields.data.status;
  for (const k of ['authority_version', 'authorized_by', 'attempts', 'last_attempt_at', 'funnel_highest', 'welcome_task', 'client_id', 'created_at', 'updated_at', 'next_followup_at']) delete fields.data[k];
  if (changes.length) {
    fields.authority_version = (prev.authority_version || 1) + 1;
    fields.authorized_by = 'shine (app, confirmed)';
    // An agreed price outside the new range is kept on record but no longer usable for a NEW link; an issued quote is never changed.
    const st = { ...prev.state };
    if (st.agreed_price != null && (st.agreed_price < a.min_price || st.agreed_price > a.opening_price)) { st.agreed_price_stale = st.agreed_price; st.agreed_price = null; }
    if (st.current_offer != null && (st.current_offer < a.min_price || st.current_offer > a.opening_price)) st.current_offer = null;
    fields.state = st;
    await event(prev.id, 'authority_changed', 'shine', `Authority v${fields.authority_version}: ${changes.join('; ')}`, { data: { before: pick(prev, AUTHORITY_FIELDS), after: pick(a, AUTHORITY_FIELDS) } });
    const q = await openQuote(prev.id);
    if (q && ['open', 'checkout'].includes(q.status)) await event(prev.id, 'note', 'system', `The booking link already sent (${money(q.price)}) is unchanged. Void it and send a new one only if you mean to change what the customer was offered.`);
  } else await event(prev.id, 'edited', 'shine', 'Details updated.');
  await patchAssignment(prev.id, fields);
  void settings;
  // Shine set the price on a lead he had kept for himself ("I'll price this myself" off): Aura texts them the price now
  // (2026-12-30, Shine: "make Aura text them when I set the price"). Only on a conversation already under way.
  let priced = null;
  if (prev.price_mode === 'shine' && a.price_mode === 'set' && a.opening_price && prev.client_id && !CLOSED.has(prev.status) && !['draft', 'ready', 'awaiting_consent', 'paused', 'taken_over'].includes(prev.status) && (a.channel || 'phone') !== 'phone') {
    try {
      let fresh = await getAssignment(prev.id);
      if (fresh.state?.request?.kind === 'price_question' || fresh.status === 'needs_approval') {
        await patchAssignment(prev.id, { status: 'contacted', state: { ...fresh.state, needs_shine: false, request: null } });
        fresh = await getAssignment(prev.id);
      }
      // A lead Shine already quoted himself (an earlier message of his with a $ figure) is not texted again: Aura waits for
      // their reply (2026-12-30, Shine: "skip the price text for Craig").
      const quoted = await sbSoft(`messages?client_id=eq.${prev.client_id}&direction=eq.outbound&status=in.(sent,delivered)&content=like.*$*&select=id,content,sent_by&limit=20`);
      const already = (quoted || []).some((m) => m.sent_by !== 'aura' && /\$\s?\d/.test(m.content || ''));
      const { runTurn } = await import('./outbound-text.js');
      const r = already ? { result: 'You already quoted them a price, so Aura did not text it again; she uses it when they reply.' } : await runTurn(fresh, 'price_set', {}, { settings });
      priced = r.result || null;
      await event(prev.id, 'note', 'system', `Price set: ${money(a.opening_price)}. Aura: ${priced || 'no message'}`);
    } catch (e) { console.error('outbound price_set', e.message); priced = 'Aura could not text them the price; reply yourself.'; }
  }
  return { ok: true, id: prev.id, assignment: publicAssignment(await getAssignment(prev.id)), ...(priced ? { aura: priced } : {}) };
}
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

export async function action(b, deps) {
  const a = await getAssignment(b.id);
  if (!a) return { error: 'Not found.' };
  const { settings } = await loadSettings();
  const say = (result) => ({ ok: true, result });
  const m = await msgAction(a, b, deps);
  if (m) return m.error ? m : { ...m, assignment: publicAssignment(await getAssignment(a.id)) };
  switch (b.action) {
    case 'activate': {
      if (a.status !== 'draft' && a.status !== 'paused' && a.status !== 'awaiting_consent') return { error: 'Only a draft or paused assignment can be activated.' };
      const s = readiness({ ...a, status: 'draft' }, settings);
      await patchAssignment(a.id, { status: s });
      const phoneLead = (a.channel || 'phone') === 'phone';
      await event(a.id, 'activated', 'shine', s === 'ready' ? (phoneLead ? 'Activated: ready to call.' : 'Activated: ready for the first message.') : (phoneLead ? 'Activated: waiting for written permission for an A.I. call.' : 'Activated: waiting for permission to contact them on this channel.'));
      return { ...say(s === 'ready' ? (phoneLead ? 'Ready. Nothing is called until you press Start call.' : 'Ready. Nothing is sent until you press Send first message.') : (phoneLead ? 'Waiting for contact permission. Aura will not call until written permission is on file.' : 'Waiting for contact permission for this channel.')), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'call': {
      const r = await placeCall(a, settings, deps, 'shine');
      return r.ok ? { ...say(r.result), assignment: publicAssignment(await getAssignment(a.id)) } : { error: r.result, reasons: r.reasons };
    }
    case 'schedule': {
      const at = Date.parse(b.at || '');
      if (!at || at < Date.now()) return { error: 'Pick a time in the future.' };
      if (CLOSED.has(a.status)) return { error: 'This assignment is closed.' };
      await patchAssignment(a.id, { status: 'scheduled', data: { ...dataOf(a), call_after: new Date(at).toISOString() } });
      await event(a.id, 'scheduled', 'shine', `Call scheduled for ${new Date(at).toLocaleString('en-US', { timeZone: settings.timezone })}. The checks run again at that time.`);
      return { ...say('Scheduled. Every check runs again before the call.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'pause': case 'cancel': case 'takeover': {
      const status = { pause: 'paused', cancel: 'cancelled', takeover: 'taken_over' }[b.action];
      await patchAssignment(a.id, { status, next_followup_at: null, state: { ...a.state, paused_from: b.action === 'cancel' ? a.state.paused_from : a.status } });
      await event(a.id, b.action === 'pause' ? 'paused' : b.action === 'cancel' ? 'cancelled' : 'takeover', 'shine', { pause: 'Paused by Shine. Aura stops.', cancel: 'Cancelled by Shine. No more contact from Aura.', takeover: 'Shine is handling this personally. Aura stops.' }[b.action]);
      // A call in progress is told to wrap up (its tools refuse from now on).
      return { ...say(b.action === 'pause' ? 'Paused.' : b.action === 'cancel' ? 'Cancelled.' : 'It is yours now; Aura will not contact them.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'resume': {
      if (a.status !== 'paused') return { error: 'Not paused.' };
      const back = a.state.paused_from && !['calling', 'connected'].includes(a.state.paused_from) ? a.state.paused_from : readiness({ ...a, status: 'draft' }, settings);
      await patchAssignment(a.id, { status: back });
      await event(a.id, 'resumed', 'shine', 'Resumed.');
      return { ...say('Resumed.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'approve-exception': case 'decline-exception': {
      if (a.status !== 'needs_approval') return { error: 'Nothing is waiting for approval.' };
      const note = String(b.note || '').slice(0, 500);
      await patchAssignment(a.id, { status: 'decision_pending', state: { ...a.state, needs_shine: false, exception: { decision: b.action === 'approve-exception' ? 'approved' : 'declined', note, at: iso() } } });
      await event(a.id, b.action === 'approve-exception' ? 'exception_approved' : 'exception_declined', 'shine', `${b.action === 'approve-exception' ? 'Approved' : 'Declined'} by Shine${note ? `: ${note}` : ''}. Shine tells the customer himself, or edits the assignment's authority first.`);
      return { ...say('Recorded. Tell the customer yourself, or change the authority (confirmed and logged) before another call.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'welcome-sent': {
      await patchAssignment(a.id, { welcome_task: 'done' });
      await event(a.id, 'welcome_task', 'shine', 'Shine sent his personal welcome (sent by Shine, not by Aura).');
      return { ...say('Marked as sent by you.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    case 'consent-message':
      return { ok: true, result: consentRequestDraft(a), note: 'For you to send through a channel you are allowed to use (for example the platform\'s messages). Nothing is sent from here. When they agree in writing, paste their reply as the evidence.' };
    case 'void-quote': {
      const q = await openQuote(a.id);
      if (!q || !['open'].includes(q.status)) return { error: 'No open booking link to void.' };
      await sbq(`quotes?id=eq.${q.id}&status=eq.open`, { method: 'PATCH', body: JSON.stringify({ status: 'void', updated_at: iso() }) });
      await event(a.id, 'quote_void', 'shine', `Booking link (${money(q.price)}) voided by Shine.`);
      return { ...say('Voided. Tell the customer about the change yourself, or send a new link after a new agreement.'), assignment: publicAssignment(await getAssignment(a.id)) };
    }
    default: return { error: 'Unknown action.' };
  }
}
export const dataOf = (a) => { const d = { ...a }; for (const k of ['id', 'status', 'state', 'authority_version', 'authorized_by', 'attempts', 'last_attempt_at', 'funnel_highest', 'welcome_task', 'client_id', 'created_at', 'updated_at', 'next_followup_at']) delete d[k]; return d; };

// ---------------------------------------------------------------- placing a call

function legToken(callRowId) { return crypto.createHmac('sha256', process.env.TWILIO_TOKEN || 'x').update(`ob:${callRowId}`).digest('hex').slice(0, 32); }
function legOk(callRowId, t) { const want = Buffer.from(legToken(callRowId)), got = Buffer.from(String(t || '')); return want.length === got.length && crypto.timingSafeEqual(want, got); }

/** Every check, then one Twilio call from the business number. The database lets only one live call per assignment. */
export async function placeCall(a, settings, deps, who) {
  if (OFF() || !AGENT() || !KEY()) return { ok: false, result: 'Outbound calling is not set up or is switched off on the server.' };
  const gate = await gateFor(a, settings);
  if (!gate.ok) return { ok: false, result: `Not called: ${gate.reasons.map((r) => r.label).join('; ')}.`, reasons: gate.reasons };
  let row;
  try {
    row = (await sbq('outbound_calls', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify([{ assignment_id: a.id, status: 'queued', analyzed: false, phone10: last10(a.phone), test: gate.test, authority_version: a.authority_version }]) }))[0];
  } catch (e) {
    if (e.status === 409 || /23505|duplicate/.test(e.body || '')) return { ok: false, result: 'A call for this assignment is already in progress.' };
    throw e;
  }
  const base = 'https://shine-booking.vercel.app/api/voice';
  const t = legToken(row.id);
  const params = new URLSearchParams({ To: a.phone, From: deps.BUSINESS, Url: `${base}?step=ob-answer&c=${row.id}&t=${t}`, StatusCallback: `${base}?step=ob-status&c=${row.id}&t=${t}`,
    MachineDetection: 'Enable', Timeout: '25', StatusCallbackMethod: 'POST' });
  for (const e of ['initiated', 'ringing', 'answered', 'completed']) params.append('StatusCallbackEvent', e);
  try {
    const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Calls.json`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: params });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`twilio ${r.status} ${String(j.message || '').slice(0, 120)}`);
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ twilio_sid: j.sid || null, status: 'ringing' }) });
  } catch (e) {
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', outcome: 'twilio_error' }) }).catch(() => {});
    await event(a.id, 'call_failed', 'system', `The call could not be placed: ${e.message}`);
    return { ok: false, result: 'The phone service refused the call. Nothing was dialled. Try again later.' };
  }
  await patchAssignment(a.id, { status: 'calling', attempts: (a.attempts || 0) + 1, last_attempt_at: iso() });
  await event(a.id, 'call_started', who === 'shine' ? 'shine' : 'system', `Call ${a.attempts + 1} of ${a.max_attempts} placed${gate.test ? ' (test number)' : ''}.`);
  return { ok: true, result: gate.test ? 'Calling your test number now.' : 'Calling now.' };
}

const twiml = (x) => `<?xml version="1.0" encoding="UTF-8"?><Response>${x}</Response>`;
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/** Twilio: the customer's phone was answered (by a person or a machine). */
async function answer(req, deps) {
  const c = String(req.query.c || '');
  if (!deps.signatureOk(req) || !legOk(c, req.query.t)) return twiml('<Hangup/>');
  const row = (await sbq(`outbound_calls?id=eq.${encodeURIComponent(c)}&select=*&limit=1`).catch(() => []))[0];
  if (!row) return twiml('<Hangup/>');
  const a = await getAssignment(row.assignment_id);
  const p = req.body || {};
  if (!a || CLOSED.has(a.status) || a.status === 'paused' || last10(p.To || p.Called || '') !== last10(a.phone)) {
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed', outcome: 'stopped_before_connect' }) });
    return twiml('<Hangup/>');
  }
  const by = String(p.AnsweredBy || '');
  await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ answered_by: by || 'unknown', status: 'in-progress' }) });
  if (/^machine|^fax/.test(by)) {
    const { settings } = await loadSettings();
    const ok = a.voicemail_allowed && consentFor(a, 'voice_ai', settings).ok;
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed', outcome: ok ? 'voicemail_left' : 'voicemail_skipped' }) });
    await patchAssignment(a.id, { status: 'voicemail' });
    await event(a.id, 'voicemail', 'system', ok ? 'Voicemail: a short message was left (no price).' : 'Voicemail: no message left (not authorized).');
    if (!ok) return twiml('<Hangup/>');
    const first = String(a.customer_name || '').split(/\s+/)[0];
    const msg = `Hi${first ? ` ${first}` : ''}, this is Aura, Shine the Mentalist's A.I. assistant, getting back to you about your ${a.event_type || 'event'} inquiry. Shine would love to help. You can call or text this number back any time. Thank you!`;
    return twiml(`<Pause length="1"/><Say voice="Polly.Joanna-Neural">${esc(msg)}</Say><Hangup/>`);
  }
  const { settings } = await loadSettings();
  const avail = a.event_date ? await checkDate(avSb, a.event_date, { startTime: a.start_time || '', minutes: a.duration_minutes || 60 }).catch(() => ({ status: 'unknown' })) : null;
  try {
    const reg = await retell('POST', '/v2/register-phone-call', {
      agent_id: AGENT(), from_number: deps.BUSINESS, to_number: a.phone, direction: 'outbound',
      metadata: { line: 'outbound', assignment_id: a.id, call_row: row.id, phone10: last10(a.phone), authority_version: a.authority_version },
      retell_llm_dynamic_variables: callVariables(a, settings, avail),
    }, 5000);
    if (!reg.call_id) throw new Error('no call id');
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ call_id: reg.call_id, status: 'registered' }) });
    await patchAssignment(a.id, { status: 'connected' });
    return twiml(`<Dial timeout="15"><Sip>sip:${esc(reg.call_id)}@sip.retellai.com</Sip></Dial>`);
  } catch (e) {
    console.error('outbound register', e.message);
    await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', outcome: 'retell_unavailable' }) });
    await patchAssignment(a.id, { status: 'failed' });
    await event(a.id, 'call_failed', 'system', 'Aura could not connect (voice service unavailable). The customer heard a short apology; Shine should call them.');
    await notify(deps, a, 'Outbound call failed', `${a.customer_name}: Aura could not connect. Please call them yourself.`, null);
    return twiml(`<Say voice="Polly.Joanna-Neural">Sorry, Shine's assistant can't connect right now. Shine will call you back shortly. Thank you!</Say><Hangup/>`);
  }
}

/** Twilio status callback. No retry is ever scheduled from here. */
async function status(req, deps) {
  const c = String(req.query.c || '');
  if (!deps.signatureOk(req) || !legOk(c, req.query.t)) return 'bad';
  const p = req.body || {};
  const s = String(p.CallStatus || '');
  const row = (await sbq(`outbound_calls?id=eq.${encodeURIComponent(c)}&select=*&limit=1`).catch(() => []))[0];
  if (!row) return 'no row';
  const done = ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(s);
  const fields = { status: done ? (s === 'completed' ? 'completed' : s) : row.status, duration_sec: Number(p.CallDuration) || row.duration_sec || null };
  await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify(fields) });
  if (done && ['busy', 'no-answer'].includes(s)) {
    const a = await getAssignment(row.assignment_id);
    if (a && !CLOSED.has(a.status)) { await patchAssignment(a.id, { status: 'no_answer' }); await event(a.id, 'no_answer', 'system', `No answer (${s}). No automatic retry; ${a.attempts < a.max_attempts ? 'another attempt is allowed when you choose' : 'no attempts left'}.`); }
  }
  if (done && s === 'failed') {
    const a = await getAssignment(row.assignment_id);
    if (a && a.status === 'calling') { await patchAssignment(a.id, { status: 'failed' }); await event(a.id, 'call_failed', 'system', 'The call failed to connect.'); }
  }
  void deps;
  return 'ok';
}

// ---------------------------------------------------------------- Retell tools during a live outbound call

/** The call must be live on the OUTBOUND agent, tied to a call row we placed, to the assignment's own number. */
async function verifiedCall(body) {
  const id = String(body?.call?.call_id || '');
  if (!/^[\w-]{6,80}$/.test(id) || !KEY() || !AGENT()) return null;
  const c = await retell('GET', `/v2/get-call/${encodeURIComponent(id)}`, null, 4000).catch(() => null);
  if (!c || c.agent_id !== AGENT() || c.metadata?.line !== 'outbound' || !['ongoing', 'registered'].includes(c.call_status)) return null;
  const row = (await sbq(`outbound_calls?call_id=eq.${encodeURIComponent(id)}&select=id,assignment_id&limit=1`).catch(() => []))[0];
  if (!row || row.assignment_id !== c.metadata.assignment_id || row.id !== c.metadata.call_row) return null;
  const a = await getAssignment(row.assignment_id);
  if (!a || last10(c.to_number) !== last10(a.phone)) return null;
  return { c, a, row };
}

export async function tool(body, deps) {
  const v = await verifiedCall(body);
  if (!v) return { result: 'Not available. Say Shine will follow up with them personally, thank them and close.' };
  return runTool(v.a, body.name, body.args || {}, deps, { channel: 'phone', callId: v.c.call_id });
}

/**
 * One tool, for either agent. ctx.channel: 'phone' (live call) | 'sms' | 'email'. The rules are the same; only the
 * delivery of a booking link differs (by text after a call; inside the message itself on text and email).
 */
export async function runTool(a, name, args, deps, ctx = { channel: 'phone' }) {
  args = args || {};
  if (a.status === 'paused' || CLOSED.has(a.status) && a.status !== 'confirmed') return { result: 'Shine has paused this. Do not continue selling: say Shine will be in touch personally, thank them warmly and close.' };
  const log = (kind, text, extra) => event(a.id, kind, kind === 'budget' || kind === 'acceptance' ? 'customer' : 'aura', text, extra);
  const { settings } = await loadSettings();
  if (a.price_mode === 'shine' && ['get_offer', 'propose_price', 'send_booking_quote', 'record_price_reaction'].includes(name)) return { result: 'Shine prices this event himself. Do not give any figure: say Shine will send a personal quote, and use request_shine with kind price_question.' };
  switch (name) {
    case 'get_offer': {
      const st = a.state;
      if (st.current_offer == null) await setState(a, { current_offer: a.opening_price, offers: [a.opening_price] }, 'qualified');
      await log('offer', `Opening offer: ${money(a.state.current_offer ?? a.opening_price)}.`, { price: a.state.current_offer ?? a.opening_price });
      return { result: offerText(a, a.state) };
    }
    case 'record_budget': {
      const r = onBudget(a, a.state, args.amount);
      await setState(a, r.st, 'negotiating');
      await log('budget', `Customer budget: ${money(r.st.customer_budget || 0)}${args.words ? ` ("${String(args.words).slice(0, 160)}")` : ''}.`, { price: r.st.customer_budget });
      if (r.st.below_floor) await setState(a, { needs_shine: false });
      return { result: r.result };
    }
    case 'propose_price': {
      const r = onPropose(a, a.state, args.price);
      await setState(a, r.st, r.ok ? 'negotiating' : undefined);
      await log(r.ok ? 'offer' : 'offer_refused', r.ok ? `Offered ${money(r.price)}.` : `Wanted to offer ${money(Number(args.price) || 0)}: not allowed.`, { price: Number(args.price) || null });
      return { result: r.result };
    }
    case 'record_price_reaction': {
      const r = onReaction(a, a.state, args.status, args.words);
      const stt = r.status === 'accepted' ? 'booking_pending' : r.status === 'pending' ? 'decision_pending' : undefined;
      await setState(a, r.st, stt);
      await log('acceptance', `Price reaction: ${r.status}${args.words ? ` ("${String(args.words).slice(0, 160)}")` : ''} at ${money(a.state.current_offer ?? a.opening_price)}.`, { price: a.state.current_offer ?? a.opening_price });
      if (r.status === 'accepted') await notify(deps, a, a.state.agreed_price === a.opening_price ? 'Outbound: opening price accepted' : 'Outbound: negotiated price accepted', `${a.customer_name}: ${money(a.state.agreed_price)} for ${a.event_type || 'the event'}${a.event_date ? ` on ${a.event_date}` : ''}. Not booked until the deposit is paid.`, null);
      return { result: r.result };
    }
    case 'check_date': {
      const date = String(args.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T12:00:00Z`) < new Date(Date.now() - 86400e3)) return { result: 'Not checked: ask for the full date (month and day).' };
      const st = String(args.start_time || '').match(/^\d{1,2}:\d{2}$/) ? String(args.start_time).padStart(5, '0') : (a.start_time || '');
      const av = await checkDate(avSb, date, { startTime: st, minutes: a.duration_minutes || 60 }).catch(() => ({ status: 'unknown' }));
      // The customer's new date becomes the assignment's date (logged); the authority does not change.
      if (date !== a.event_date || st !== (a.start_time || '')) {
        await patchAssignment(a.id, { data: { ...dataOf(a), event_date: date, start_time: st || null } });
        await log('date_changed', `Customer gave ${date}${st ? ` at ${st}` : ''} (was ${a.event_date || 'none'}). Calendar: ${av.status}.`);
        a.event_date = date; a.start_time = st || null;
      }
      if (av.status === 'away') return { result: "TAKEN: Shine already has a commitment that day. Never say what it is. Say so kindly and ask whether another date could work." };
      if (av.status === 'hold') return { result: "HOLD: something may already be on Shine's calendar. Never say what. Say Shine will check and confirm, and ask whether another date could also work. No booking link for this date." };
      if (av.status === 'free') return { result: 'NOTED: nothing is known to clash. Never say the date is free; it is confirmed only by the deposit.' };
      return { result: 'UNKNOWN: the calendar could not be checked. Say Shine will confirm the date.' };
    }
    case 'send_booking_quote': {
      if (String(args.permission || '') !== 'yes') return { result: 'Not sent: ask whether you may text them the booking link first.' };
      if (args.start_time && /^\d{1,2}:\d{2}$/.test(args.start_time) && !a.start_time) { a.start_time = String(args.start_time).padStart(5, '0'); await patchAssignment(a.id, { data: { ...dataOf(a) } }); }
      const avail = a.event_date ? await checkDate(avSb, a.event_date, { startTime: a.start_time || '', minutes: a.duration_minutes || 60 }).catch(() => ({ status: 'unknown' })) : null;
      const chk = quoteCheck(a, a.state, { avail, settings, channel: ctx.channel || 'phone' });
      if (!chk.ok) {
        if (chk.platform) { await setState(a, {}, 'platform_task'); await log('platform_task', `Agreed at ${money(a.state.agreed_price || 0)}: send the quote through ${SOURCE_LABELS[a.source]}.`); await notify(deps, a, 'Outbound: send the platform quote', `${a.customer_name} agreed ${money(a.state.agreed_price || 0)}. Send it through ${SOURCE_LABELS[a.source]}.`, null); }
        return { result: chk.result };
      }
      return sendQuote(a, chk, ctx, deps);
    }
    case 'request_shine': {
      // price_question (2026-12-30): what "I'll price this myself" tells Aura to use; it was missing from this list.
      const kind = ['below_price', 'extra_service', 'exception', 'speak_to_shine', 'confirm_booking', 'price_question'].includes(args.kind) ? args.kind : 'exception';
      const text = { below_price: `Asked for ${args.amount ? money(args.amount) : 'a lower price'}, below what Aura may agree`, extra_service: `Asked for something outside the show: ${String(args.detail || '').slice(0, 200)}`,
        exception: `Says Shine promised something: ${String(args.detail || args.words || '').slice(0, 200)}`, speak_to_shine: 'Wants to speak with Shine', price_question: 'Asked about the price. Set your price for this lead (pencil, Offer and authority), or reply yourself', confirm_booking: `Agreed ${money(a.state.agreed_price || 0)}; Shine confirms the booking` }[kind];
      await setState(a, { needs_shine: true, request: { kind, detail: String(args.detail || args.words || '').slice(0, 300), amount: Number(args.amount) || null } }, kind === 'speak_to_shine' ? 'callback_requested' : 'needs_approval');
      await log('approval_requested', text, { price: Number(args.amount) || null });
      await notify(deps, a, kind === 'speak_to_shine' ? 'Outbound: they want to talk to you' : kind === 'price_question' ? 'Outbound: set a price' : 'Outbound: needs your decision', `${a.customer_name}: ${text}.`, null);
      return { result: kind === 'speak_to_shine' ? 'Done: Shine will call them himself. Tell them so warmly and close.' : 'Passed to Shine. Tell them you have passed it to Shine and he will get back to them; do not promise what he will decide.' };
    }
    case 'schedule_callback': {
      const who = args.who === 'shine' ? 'shine' : 'aura';
      await setState(a, { callback: { who, when: String(args.when || '').slice(0, 80) } }, 'callback_requested');
      await log('callback', `Callback requested (${who === 'shine' ? 'from Shine' : 'from Aura'}${args.when ? `, ${String(args.when).slice(0, 80)}` : ''}).`);
      await notify(deps, a, who === 'shine' ? 'Outbound: they want to talk to you' : 'Outbound: callback requested', `${a.customer_name}${args.when ? `: ${String(args.when).slice(0, 80)}` : ''}.`, null);
      return { result: who === 'shine' ? 'Done: Shine will call them himself. Tell them so and close warmly.' : (a.attempts < a.max_attempts ? 'Noted. Tell them someone from Shine\'s team will follow up then; do not promise an exact call time.' : 'Noted. Tell them Shine will be in touch around then; do not promise an exact call time.') };
    }
    case 'send_summary': {
      if (String(args.permission || '') !== 'yes') return { result: 'Not sent: ask whether they would like a short summary by text first.' };
      if (a.state.summary_sent) return { result: 'Already sent. Tell them to check their messages.' };
      if (await suppressed(a.phone)) return { result: 'Not sent.' };
      const price = a.state.agreed_price ?? a.state.current_offer ?? a.opening_price;
      const first = String(a.customer_name || '').split(/\s+/)[0];
      const text = `Hi${first ? ` ${first}` : ''}, this is Aura, Shine the Mentalist's A.I. assistant. As promised: a ${a.duration_minutes}-minute interactive mentalism show for your ${String(a.event_type || 'event').toLowerCase()}${a.event_date ? ` on ${a.event_date}` : ''}, ${money(price)}. A 50% deposit reserves the date. Reply here or call this number with any questions. Reply STOP to opt out.`;
      if (!(await deps.textTo(a.phone, text))) return { result: 'Not sent: the text failed. Tell them Shine will send it.' };
      await setState(a, { summary_sent: true });
      await log('summary_sent', `Summary texted at their request (${money(price)}, no link).`);
      return { result: 'SENT: the summary is on its way. Tell them so.' };
    }
    case 'record_opt_out': {
      await suppress(a.phone, String(args.words || 'asked not to be contacted'), ctx.channel === 'phone' ? 'outbound call' : `outbound ${ctx.channel}`);
      if (a.email) await suppressEmailFor(a.email, String(args.words || 'asked not to be contacted'), `outbound ${ctx.channel}`);
      await setState(a, { outcome: 'opted_out' }, 'opted_out');
      await log('opt_out', `Asked not to be contacted${args.words ? ` ("${String(args.words).slice(0, 160)}")` : ''}. All outreach stopped.`);
      return { result: ctx.channel === 'phone' ? 'Done. Say you will make sure they are not contacted again, thank them, and end the call now.' : 'Done. Write one short line confirming they will not be contacted again. Nothing else.' };
    }
    default: return { result: 'Not available.' };
  }
}

/**
 * Shine's typed instruction names a lead he already has ("Text Abbey ..."), so take her number and email from the
 * lead instead of asking him to type them (2026-12-28: "It found Abbey but said there is no phone number. But it is
 * there"). Only an unambiguous name match fills anything; two leads with that first name are listed, nothing is guessed.
 */
export async function fillFromLead(out, { sb = sbSoft } = {}) {
  const d = out?.draft; const name = String(d?.customer_name || '').trim();
  if (!d || !name) return out;
  const first = name.split(/\s+/)[0].replace(/[^A-Za-z'-]/g, '');
  if (first.length < 2) return out;
  const rows = (await sb(`clients?name=ilike.${encodeURIComponent(first + '*')}&select=*&order=created_at.desc&limit=10`)) || [];
  const full = name.toLowerCase();
  const exact = rows.filter((r) => String(r.name || '').toLowerCase() === full || String(r.name || '').toLowerCase().split(/[\s(]+/)[0] === full);
  const pickable = exact.length ? exact : rows;
  if (pickable.length !== 1) {
    if (pickable.length > 1) out.notes = [...(out.notes || []), `More than one lead is called ${name} (${pickable.slice(0, 3).map((r) => r.name).join(', ')}). Add the phone number to say which.`];
    return out;
  }
  const r = pickable[0]; const filled = [];
  if (!d.phone && r.phone && last10(r.phone).length === 10) { d.phone = `+1${last10(r.phone)}`; filled.push('phone'); }
  if (!d.email && r.email && String(r.email).includes('@')) { d.email = String(r.email).trim(); filled.push('email'); }
  // The event itself (same day, Shine: "Agent got the number but not other details"): the lead's own columns first,
  // then what the lead's Bark/GigSalad text says (its "What date...: Saturday January 9th, 2027" lines). Never over
  // anything Shine typed.
  const leadText = String(r.notes || '');
  const fromText = leadText ? parseDeterministic(leadText).draft : {};
  const put = (k, v, label) => { if (v != null && v !== '' && (d[k] == null || d[k] === '')) { d[k] = v; filled.push(label || k.replace(/_/g, ' ')); } };
  const nth = leadText.match(/\b(\d{1,3}(?:st|nd|rd|th))\s+birthday/i);
  put('event_type', r.event_type || (nth ? `${nth[1]} birthday party` : fromText.event_type || (/birthday/i.test(leadText) ? 'birthday party' : '')));
  put('event_date', r.event_date || fromText.event_date);
  put('guests', r.guests || r.guest_count || fromText.guests);
  put('venue', r.venue);
  const town = String(r.venue || '').split(',')[0].trim();
  put('city', fromText.city || (town && !/\d/.test(town) ? town : ''));
  const lsrc = String(r.lead_source || '').toLowerCase();
  if ((!d.source || d.source === 'direct' || d.source === 'other') && /bark|gigsalad|gig salad|referr|website/.test(lsrc)) { d.source = /bark/.test(lsrc) ? 'bark' : /gig/.test(lsrc) ? 'gigsalad' : /referr/.test(lsrc) ? 'referral' : 'website'; filled.push('source'); }
  const ask = leadText.match(/Additional Details:\s*([^\n]+)/i);
  if (ask) put('requested_performance', ask[1].trim().slice(0, 300), 'what they asked for');
  if (leadText.length > 60) { d.original_inquiry = `${d.original_inquiry ? d.original_inquiry + '\n\n' : ''}From the lead: ${leadText.slice(0, 3000)}`; }
  // A lead that came in as an inquiry (Bark today) gets what the automatic Bark reply would have given it: the
  // permission evidence (they gave this number on their request), the approved packages when the event and town
  // qualify, and the approval mode. Anything Shine typed (a price, an authority) stays as he typed it.
  if (/bark/.test(lsrc)) {
    try {
      const { assignmentForLead } = await import('./outbound-text.js');
      const barkId = (leadText.match(/Bark #(\d+)/) || [])[1] || '';
      const auto = assignmentForLead({ ...r, event_type: r.event_type || d.event_type, guests: d.guests }, { barkId }).assignment;
      const ok = (c) => c && c.status && c.status !== 'none';
      d.consent = { ...(d.consent || {}) };
      for (const ch of ['sms', 'email']) if (!ok(d.consent[ch]) && ok(auto.consent[ch])) { d.consent[ch] = auto.consent[ch]; filled.push(`${ch === 'sms' ? 'text' : 'email'} permission (their Bark request)`); }
      if (!d.consent.voice_ai) d.consent.voice_ai = { status: 'none' };
      if (d.opening_price == null && auto.price_mode === 'set') {
        for (const k of ['price_mode', 'opening_price', 'min_price', 'negotiation', 'duration_minutes', 'included', 'packages', 'booking_authority']) d[k] = auto[k];
        filled.push('your approved prices for this kind of party');
      }
      if (!d.approval_mode) d.approval_mode = auto.approval_mode;
      if (!d.source_ref && auto.source_ref) d.source_ref = auto.source_ref;
      if (!d.channel) d.channel = auto.channel;
    } catch (e) { console.error('fill from lead', e.message); }
  }
  if (filled.length) {
    out.missing = (out.missing || []).filter((k) => !(k === 'phone' && d.phone) && !(k === 'email' && d.email) && !(/^consent\.(sms|email)$/.test(k) && d.consent?.[k.split('.')[1]]?.status && d.consent[k.split('.')[1]].status !== 'none'));
    out.unsure = (out.unsure || []).filter((k) => !(k === 'event_date' && d.event_date));
    out.notes = [...(out.notes || []), `From the lead ${r.name}: ${filled.length > 1 ? filled.slice(0, -1).join(', ') + ' and ' + filled[filled.length - 1] : filled[0]}.`];
  }
  return out;
}

export async function ensureClient(a) {
  if (a.client_id) return a.client_id;
  const ten = last10(a.phone);
  const found = ten.length === 10 ? await sbSoft(`clients?phone=ilike.${encodeURIComponent(`*${ten.slice(0, 3)}*${ten.slice(3, 6)}*${ten.slice(6)}`)}&select=id&order=created_at.desc&limit=1`)
    : a.email ? await sbSoft(`clients?email=ilike.${encodeURIComponent(String(a.email).replace(/[%_\\]/g, (m) => `\\${m}`))}&select=id&order=created_at.desc&limit=1`) : null;
  if (found && found[0]) { await patchAssignment(a.id, { client_id: found[0].id }); a.client_id = found[0].id; return found[0].id; }
  const made = await sbq('clients', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify([{
    name: a.customer_name, phone: a.phone, email: a.email || null, status: 'new', lead_source: `Outbound (${SOURCE_LABELS[a.source]})`, event_type: a.event_type || null, event_date: a.event_date || null,
    notes: `Outbound assignment ${a.id.slice(0, 8)}${a.source_ref ? ` · ${a.source_ref}` : ''}`, last_activity: iso() }]) });
  await patchAssignment(a.id, { client_id: made[0].id });
  a.client_id = made[0].id;
  return made[0].id;
}

async function sendQuote(a, chk, ctx, deps) {
  const existing = await openQuote(a.id);
  if (existing && ['open', 'checkout'].includes(existing.status) && existing.price === chk.price) return { result: 'Already sent: the same link is on its way. Tell them to check their messages.' };
  let quote;
  try {
    const clientId = await ensureClient(a);
    quote = await createAssignmentQuote({ assignment: chk.minutes ? { ...a, duration_minutes: chk.minutes, included: chk.package } : a, clientId, price: chk.price, callId: ctx.callId || null });
  } catch (e) {
    if (e.status === 409 || /23505|duplicate/.test(e.body || '')) return { result: 'Already sent: a link for this booking is out. Tell them to check their messages.' };
    console.error('outbound quote', e.message);
    return { result: 'Not sent: the booking system had a problem. Tell them Shine will text the link shortly.' };
  }
  const link = `https://shine-booking.vercel.app/pricing.html?qt=${quote.id}`;
  if (ctx.channel === 'sms' || ctx.channel === 'email') {
    ctx.links = [...(ctx.links || []), link];
    await setState(a, { quote_id: quote.id }, 'quote_sent');
    await event(a.id, 'quote_sent', 'aura', `Booking link created at ${money(chk.price)} (deposit ${money(quote.deposit)}), authority v${a.authority_version}, sent in the ${ctx.channel === 'email' ? 'email' : 'text'}.`, { price: chk.price });
    await notify(deps, a, 'Outbound: booking link sent', `${a.customer_name}: ${money(chk.price)}${a.event_date ? ` for ${a.event_date}` : ''}. Booked once the deposit is paid.`, null);
    return { result: `LINK: ${link}\nPut this exact link in your message. Say the date is reserved only once the ${money(quote.deposit)} deposit (50%) is paid; the rest is due on the day.` };
  }
  const first = String(a.customer_name || '').split(/\s+/)[0];
  const text = `Hi${first ? ` ${first}` : ''}, this is Aura, Shine the Mentalist's A.I. assistant. Here is the ${a.duration_minutes}-minute interactive mentalism show we talked about${a.event_date ? ` for ${a.event_date}` : ''}, ${money(chk.price)}: ${link}\nA ${money(quote.deposit)} deposit (50%) reserves the date; the rest is due on the day. Reply STOP to opt out.`;
  const ok = await deps.textTo(a.phone, text);
  if (!ok) { await sbq(`quotes?id=eq.${quote.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'void' }) }).catch(() => {}); return { result: 'Not sent: the text failed. Tell them Shine will text the link shortly.' }; }
  await setState(a, { quote_id: quote.id }, 'quote_sent');
  await event(a.id, 'quote_sent', 'aura', `Booking link sent at ${money(chk.price)} (deposit ${money(quote.deposit)}), authority v${a.authority_version}.`, { price: chk.price });
  await notify(deps, a, 'Outbound: booking link sent', `${a.customer_name}: ${money(chk.price)}${a.event_date ? ` for ${a.event_date}` : ''}. Booked once the deposit is paid.`, null);
  return { result: `SENT: the link for ${money(chk.price)} is on its way by text. Tell them it is sent, and that the date is reserved only once the ${money(quote.deposit)} deposit is paid.` };
}

// ---------------------------------------------------------------- after the call (Retell call_analyzed)

export async function done(body, deps) {
  if (body?.event !== 'call_analyzed') return 'ignored';
  const id = String(body?.call?.call_id || '');
  if (!/^[\w-]{6,80}$/.test(id) || !KEY() || !AGENT()) return 'no id';
  const c = await retell('GET', `/v2/get-call/${encodeURIComponent(id)}`, null, 8000);   // never trust the posted body
  if (c.agent_id !== AGENT() || c.metadata?.line !== 'outbound') return 'not ours';
  const row = (await sbq(`outbound_calls?call_id=eq.${encodeURIComponent(id)}&select=*&limit=1`))[0];
  if (!row || row.assignment_id !== c.metadata.assignment_id) return 'unknown call';
  // Claim once: a retried webhook finds analyzed=true and stops.
  const claimed = await sbq(`outbound_calls?id=eq.${row.id}&analyzed=is.false`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ analyzed: true }) });
  if (!claimed.length) return 'already saved';
  const a = await getAssignment(row.assignment_id);
  const an = c.call_analysis?.custom_analysis_data || {};
  const turns = (c.transcript_object || []).filter((t) => t && t.content).map((t) => ({ role: t.role === 'agent' ? 'agent' : 'user', content: String(t.content) }));
  const tools = toolTrail(c);
  const q = checkOutboundCall(turns, tools, a, a.state);
  const quality = { score: Math.max(0, 100 - q.flags.filter((f) => OUTBOUND_REVIEW_FLAGS.has(f)).length * 15), notes: q.flags.map((f) => FLAG_LABELS[f] || f), needs_review: q.flags.some((f) => OUTBOUND_REVIEW_FLAGS.has(f) && !['ai_discomfort', 'customer_frustration'].includes(f)) };
  await sbq(`outbound_calls?id=eq.${row.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed', outcome: an.outcome || null, duration_sec: Math.round((c.duration_ms || 0) / 1000) || row.duration_sec,
    transcript: turns, tools, flags: q.flags, quality, analysis: an }) });
  // Status from VERIFIED events first (tools that ran on the server); the model's own outcome only fills gaps.
  let status = a.status;
  if (!['opted_out', 'quote_sent', 'needs_approval', 'callback_requested', 'platform_task', 'booking_pending', 'decision_pending', 'paused', 'cancelled', 'taken_over'].includes(a.status)) {
    status = { declined: 'declined', opted_out: a.status, not_now: 'callback_requested', decision_pending: 'decision_pending', callback: 'callback_requested', wants_shine: 'callback_requested',
      voicemail: 'voicemail', wrong_number: 'failed', no_conversation: 'no_answer', agreed: a.state.agreed_price != null ? 'booking_pending' : 'decision_pending' }[an.outcome] || 'decision_pending';
  }
  // A model-reported opt-out the tool did not record is still honoured (safer to stop).
  if (an.outcome === 'opted_out' && a.status !== 'opted_out') { await suppress(a.phone, 'opt-out heard in call analysis', 'call analysis'); status = 'opted_out'; }
  const st = { ...a.state, outcome: an.outcome || null, lost_reason: an.lost_reason || a.state.lost_reason || null, lost_reason_source: an.lost_reason ? 'customer' : a.state.lost_reason_source || null,
    preferences: an.preferences || a.state.preferences || null, price_acceptance: a.state.price_acceptance || normalizeAcceptance(an.price_reaction), price_evidence: a.state.price_evidence || String(an.price_evidence || '').slice(0, 300) };
  if (st.customer_budget == null && Number(an.budget) > 0) st.customer_budget = Math.round(Number(an.budget));
  await setState(a, st, status);
  const eco = economicsFor(a, a.state, (await loadSettings()).profit);
  const quote = await openQuote(a.id);
  const summary = postCallSummary(a, a.state, { outcome: STATUS_LABELS[status], next: nextFor({ ...a, status }), quote, economics: eco }) + (an.summary ? `\nAura's note: ${String(an.summary).slice(0, 300)}` : '') + (quality.needs_review ? `\nNeeds review: ${quality.notes.join('; ')}` : '');
  await event(a.id, 'call_ended', 'system', summary);
  if (quality.needs_review) await notify(deps, a, 'Outbound call needs review', `${a.customer_name}: ${quality.notes.slice(0, 2).join('; ')}`, null);
  else if (['declined'].includes(status)) { /* routine; shown in the app, no push */ }
  return 'saved';
}
function toolTrail(c) {
  const out = [];
  for (const t of c.transcript_with_tool_calls || []) {
    if (t.role === 'tool_call_invocation') { let args = {}; try { args = JSON.parse(t.arguments || '{}'); } catch {} out.push({ name: t.name, args, id: t.tool_call_id }); }
    if (t.role === 'tool_call_result') { const x = out.find((o) => o.id === t.tool_call_id); if (x) { x.result = String(t.content || '').slice(0, 300); x.ok = !/^(Not |NOT |Not allowed)/.test(x.result); } }
  }
  return out;
}

// ---------------------------------------------------------------- the sweep (cron + when the app opens the list)

export async function sweep({ quiet = false, deps = null } = {}) {
  const out = { expired: 0, confirmed: 0, called: 0 };
  const now = iso();
  const exp = await sbSoft(`outbound_assignments?expires_at=lt.${encodeURIComponent(now)}&status=not.in.(confirmed,opted_out,cancelled,expired,declined,taken_over,quote_sent,booking_pending)&select=id`);
  for (const r of exp || []) { await patchAssignment(r.id, { status: 'expired' }); await event(r.id, 'expired', 'system', 'Expired. Aura stops.'); out.expired++; }
  const open = await sbSoft('outbound_assignments?status=in.(quote_sent,booking_pending,platform_task)&select=*&limit=100');
  for (const r of open || []) {
    const a = fromRow(r);
    const q = await openQuote(a.id);
    if (q && ['paid', 'booked'].includes(q.status)) {
      await patchAssignment(a.id, { status: 'confirmed', welcome_task: 'pending' });
      await event(a.id, 'confirmed', 'system', `Deposit paid (${money(q.deposit)}). Booked at ${money(q.price)}. Personal welcome waiting for Shine to send.`, { price: q.price });
      await notify(deps, a, 'Outbound booking confirmed', `${a.customer_name}: ${money(q.price)}${a.event_date ? `, ${a.event_date}` : ''}. Send your personal welcome when you can.`, null);
      out.confirmed++;
    }
  }
  if (deps && !OFF()) {
    const { settings } = await loadSettings();
    const due = await sbSoft(`outbound_assignments?status=eq.scheduled&select=*&limit=10`);
    for (const r of due || []) {
      const a = fromRow(r);
      if (!a.call_after || new Date(a.call_after) > new Date()) continue;
      // Shine 2026-12-27: only Shine starts outbound calls. A scheduled time becomes a reminder; nothing dials by itself.
      if (!settings.auto_dial) {
        await patchAssignment(a.id, { status: 'ready' });
        await notify(deps, a, 'Outbound: time to call', `${a.customer_name}: the call you scheduled is due. Open the app and press Start call.`);
        continue;
      }
      const res = await placeCall(a, settings, deps, 'schedule');
      if (!res.ok) { await patchAssignment(a.id, { status: 'ready' }); await event(a.id, 'call_skipped', 'system', `Scheduled call not placed: ${res.result}`); }
      else out.called++;
    }
  }
  return out;
}
async function pushDefault(title, body) { try { const { notify } = await import('./apns.js'); await notify({ title, body }); } catch (e) { console.error('outbound push', e.message); } }

// ---------------------------------------------------------------- analytics (outbound only)

export async function analytics(b = {}) {
  const withMsg = async (out) => { try { const [as, sends] = await Promise.all([sbq('outbound_assignments?select=*&limit=1000'), sbq('outbound_sends?select=assignment_id,channel,status,created_at&limit=5000')]); return { ...out, messaging: msgAnalytics(as.map(fromRow), sends) }; } catch (e) { console.error('outbound msg analytics', e.message); return out; } };
  return withMsg(await analyticsCore(b));
}
async function analyticsCore(b = {}) {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : new Date(Date.now() - 90 * 86400e3).toISOString().slice(0, 10);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : new Date().toISOString().slice(0, 10);
  const range = `created_at=gte.${from}T00:00:00Z&created_at=lt.${to}T23:59:59Z`;
  const [rows, calls, quotes, profitRow] = await Promise.all([
    sbq(`outbound_assignments?${range}&select=*&limit=2000`), sbq(`outbound_calls?${range}&select=assignment_id,status,answered_by,call_id,test&limit=5000`),
    sbq(`quotes?assignment_id=not.is.null&${range}&select=assignment_id,price,deposit,status&limit=2000`), loadSettings(),
  ]);
  return { outbound: summarize(rows.map(fromRow), calls, quotes, profitRow), from, to };
}
/** Pure: one row per assignment, so nothing is counted twice. Test calls are left out. */
export function summarize(as, calls, quotes, { settings, profit } = { settings: settingsFrom({}), profit: {} }) {
  const real = calls.filter((c) => !c.test);
  const connected = new Set(real.filter((c) => c.call_id && !/^machine/.test(c.answered_by || '')).map((c) => c.assignment_id));
  const booked = new Map(quotes.filter((q) => ['paid', 'booked'].includes(q.status)).map((q) => [q.assignment_id, q]));
  const issued = new Set(quotes.map((q) => q.assignment_id));
  const acc = Object.fromEntries(ACCEPTANCE.map((k) => [k, 0]));
  let offered = 0;
  for (const a of as) if (a.state?.offers?.length) { offered++; acc[a.state.price_acceptance || 'unknown']++; }
  const agreed = as.filter((a) => a.state?.agreed_price != null);
  const avg = (xs) => (xs.length ? Math.round(xs.reduce((n, x) => n + x, 0) / xs.length) : null);
  const bookedList = as.filter((a) => booked.has(a.id));
  const lostMap = {};
  for (const a of as.filter((x) => ['declined', 'opted_out', 'expired', 'unavailable'].includes(x.status))) {
    const reason = a.state?.lost_reason || { opted_out: 'Asked not to be contacted', expired: 'Expired without a decision', unavailable: 'Date unavailable' }[a.status] || 'No reason given';
    const confirmed = a.state?.lost_reason_source === 'customer' || a.status === 'opted_out';
    const k = `${reason}|${confirmed}`; lostMap[k] = (lostMap[k] || 0) + 1;
  }
  const sources = {};
  for (const a of as) {
    const s = sources[a.source] || (sources[a.source] = { source: a.source, assignments: 0, bookings: 0, booked_revenue: 0, lead_costs: 0 });
    s.assignments++; s.lead_costs += a.lead_cost || 0;
    if (booked.has(a.id)) { s.bookings++; s.booked_revenue += booked.get(a.id).price; }
  }
  const pipeline = as.filter((a) => !CLOSED.has(a.status) && !booked.has(a.id)).reduce((n, a) => n + (a.state?.agreed_price ?? a.opening_price ?? 0), 0);
  const ecoBooked = bookedList.map((a) => economicsFor(a, { agreed_price: booked.get(a.id).price }, profit, settings).at_agreed).filter(Boolean);
  const contribution = ecoBooked.reduce((n, e) => n + e.contribution, 0) - bookedList.reduce((n, a) => n + (a.lead_cost || 0), 0);
  const hours = ecoBooked.reduce((n, e) => n + e.hours, 0);
  return {
    assignments: as.length, eligible: as.filter((a) => consentFor(a, 'voice_ai', settings).ok).length,
    calls_attempted: new Set(real.map((c) => c.assignment_id)).size, calls_connected: connected.size,
    qualified: as.filter((a) => ['qualified', 'sales_ready', 'booking_pending', 'converted'].includes(a.funnel_highest)).length,
    acceptance: { offered, ...acc }, quotes_issued: issued.size, bookings: booked.size,
    conversion_pct: as.length ? Math.round((booked.size / as.length) * 100) : null,
    avg_opening: avg(as.map((a) => a.opening_price).filter(Boolean)), avg_agreed: avg(agreed.map((a) => a.state.agreed_price)),
    avg_discount_pct: agreed.length ? Math.round(agreed.reduce((n, a) => n + (1 - a.state.agreed_price / a.opening_price), 0) / agreed.length * 100) : null,
    lead_costs: as.reduce((n, a) => n + (a.lead_cost || 0), 0),
    platform_fees: bookedList.reduce((n, a) => n + Math.round(booked.get(a.id).price * (a.platform_fee_pct || 0) / 100), 0),
    booked_revenue: bookedList.reduce((n, a) => n + booked.get(a.id).price, 0), collected: bookedList.reduce((n, a) => n + booked.get(a.id).deposit, 0),
    est_pipeline: pipeline, est_contribution: contribution, hourly: hours ? Math.round(contribution / hours) : null,
    lost: Object.entries(lostMap).map(([k, count]) => { const [reason, confirmed] = k.split('|'); return { reason, count, confirmed: confirmed === 'true' }; }),
    needs_shine: as.filter((a) => ['needs_approval', 'platform_task', 'callback_requested'].includes(a.status)).length,
    by_source: Object.values(sources).sort((x, y) => y.assignments - x.assignments),
    definitions: 'Outbound only (assignments you gave Aura); inbound calls are reported separately. Each assignment counts once. Conversion = bookings / assignments created. Booked revenue = show price of paid bookings; collected = deposits actually paid; pipeline (estimate) = agreed or opening price of open assignments; contribution (estimate) = booked revenue minus estimated direct costs and lead costs. Test calls are excluded. Lost reasons are confirmed when the customer said them, inferred otherwise.',
  };
}

// ---------------------------------------------------------------- the router (called from api/voice.js)

const APP_STEPS = new Set(['ob-list', 'ob-get', 'ob-parse', 'ob-save', 'ob-action', 'ob-analytics', 'ob-settings-save']);
export async function handleOutbound(req, res, deps) {
  const step = String(req.query.step || '');
  const json = (code, o) => { res.setHeader('Content-Type', 'application/json'); res.status(code).send(JSON.stringify(o)); };
  try {
    if (APP_STEPS.has(step)) {
      if (req.method !== 'POST' || !tokenValid((req.body || {}).token)) return json(401, { error: 'unauthorized' });
      const b = req.body || {};
      const out = step === 'ob-list' ? await list() : step === 'ob-get' ? await detail(b.id) : step === 'ob-parse' ? await fillFromLead(await parseInstruction(String(b.text || ''), { now: new Date() }))
        : step === 'ob-save' ? await save(b) : step === 'ob-action' ? await action(b, deps) : step === 'ob-analytics' ? await analytics(b) : await saveSettings(b.settings);
      return json(out && out.error ? 400 : 200, out);
    }
    if (step === 'ob-answer') { res.setHeader('Content-Type', 'text/xml'); return res.status(200).send(await answer(req, deps)); }
    if (step === 'ob-status') { const r = await status(req, deps); return json(r === 'bad' ? 403 : 200, { r }); }
    if (step === 'ob-msg-status') { const r = await msgStatus(req, deps); return json(r === 'bad' ? 403 : 200, { r }); }
    if (step === 'ob-fn') return json(200, await tool(req.body || {}, deps));
    if (step === 'ob-done') return json(200, { ok: true, r: await done(req.body || {}, deps) });
    if (step === 'ob-cron') {
      const auth = String(req.headers.authorization || '');
      if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) return json(401, { error: 'unauthorized' });
      const s1 = await sweep({ deps });
      const s2 = await sweepMessages(deps).catch((e) => { console.error('outbound msg sweep', e.message); return { error: true }; });
      return json(200, { ...s1, messages: s2 });
    }
    return json(404, { error: 'unknown step' });
  } catch (e) {
    console.error('outbound', step, e.message);
    if (step === 'ob-fn') return json(200, { result: 'Not available right now. Say Shine will follow up personally, thank them and close.' });
    if (step === 'ob-answer') { res.setHeader('Content-Type', 'text/xml'); return res.status(200).send(twiml('<Say voice="Polly.Joanna-Neural">Sorry, something went wrong. Shine will call you back. Thank you!</Say><Hangup/>')); }
    return json(500, { error: 'failed' });
  }
}

async function saveSettings(input = {}) {
  const rows = await sbq('app_settings?id=eq.1&select=outbound_settings');
  const prev = settingsFrom(rows[0]?.outbound_settings || {});
  const next = settingsFrom({ ...prev, ...input, window: { ...prev.window, ...(input.window || {}) } });
  await sbq('app_settings?id=eq.1', { method: 'PATCH', body: JSON.stringify({ outbound_settings: next }) });
  const changed = ['enabled', 'live_calls'].filter((k) => prev[k] !== next[k]);
  if (changed.length) console.log('outbound settings', changed.map((k) => `${k}=${next[k]}`).join(' '));
  return { ok: true, settings: next };
}

/** For the inbound line: is this caller in an open outbound conversation? (inbound gets a hand-off note, never the price) */
export async function openAssignmentFor(phone) {
  const ten = last10(phone);
  if (ten.length !== 10) return null;
  const rows = await sbSoft(`outbound_assignments?phone10=eq.${ten}&status=not.in.(draft,confirmed,opted_out,cancelled,expired,declined)&select=id,status&limit=1`);
  return rows && rows[0] ? rows[0] : null;
}
void inServiceArea; void depositFor; void isTestNumber; void sb;
