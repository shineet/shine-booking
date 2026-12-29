// Outbound Aura (2026-12-28): the rules for assignments Shine gives Aura to sell. Pure functions, no network:
// lib/outbound-server.js does every read and write and calls these.
//
// The model never sees the minimum price or the ladder. It learns ONE allowed price at a time, from a tool, after
// the server has checked it here. Nothing a customer says can change an assignment's authority: only Shine's app
// (signed in, confirmed, logged) can.

import { STAGES, ACCEPTANCE, normalizeAcceptance, higher } from './funnel.js';
import { profitSettings } from './lead-score.js';
import { inServiceArea, outOfTown, depositFor, money } from './aura-policy.js';
import { msgSettingsFrom, msgConsent, contactFor, CHANNELS, APPROVAL_MODES } from './outbound-msg.js';

export const OUTBOUND_VERSION = '1.0.0';
export const SOURCES = ['bark', 'gigsalad', 'referral', 'direct', 'website', 'other'];
export const SOURCE_LABELS = { bark: 'Bark', gigsalad: 'GigSalad', referral: 'Referral', direct: 'Direct inquiry', website: 'Website', other: 'Other' };

export const STATUS_LABELS = {
  draft: 'Draft', awaiting_consent: 'Awaiting contact permission', ready: 'Ready', scheduled: 'Call scheduled', calling: 'Calling',
  connected: 'Connected', qualified: 'Qualified', negotiating: 'Negotiating', quote_sent: 'Booking link sent', booking_pending: 'Booking pending',
  confirmed: 'Booked', no_answer: 'No answer', voicemail: 'Voicemail', callback_requested: 'Callback requested', decision_pending: 'Deciding',
  needs_approval: 'Needs your approval', unavailable: 'Date unavailable', declined: 'Declined', opted_out: 'Opted out', expired: 'Expired',
  failed: 'Call failed', paused: 'Paused', cancelled: 'Cancelled', taken_over: 'You are handling it', platform_task: 'Send through the platform',
  contacted: 'Message sent',
};
const GROUP_OF = {
  draft: 'pending', awaiting_consent: 'pending', paused: 'pending',
  ready: 'active', contacted: 'active', calling: 'active', connected: 'active', qualified: 'active', negotiating: 'active', quote_sent: 'active', booking_pending: 'active',
  scheduled: 'scheduled',
  no_answer: 'followup', voicemail: 'followup', callback_requested: 'followup', decision_pending: 'followup',
  needs_approval: 'approval', platform_task: 'approval',
  confirmed: 'booked',
  declined: 'closed', opted_out: 'closed', expired: 'closed', failed: 'closed', cancelled: 'closed', taken_over: 'closed', unavailable: 'closed',
};
export const groupOf = (s) => GROUP_OF[s] || 'pending';
/** No further sales contact once one of these is reached. */
export const CLOSED = new Set(['confirmed', 'declined', 'opted_out', 'expired', 'cancelled', 'taken_over', 'unavailable']);
const CALLABLE = new Set(['ready', 'scheduled', 'no_answer', 'voicemail', 'callback_requested', 'decision_pending', 'failed']);

export const DEFAULT_SETTINGS = {
  enabled: false,          // the outbound section works (assignments, drafts) but no call is placed while false
  live_calls: false,       // calls to anyone but a test number: off until Shine approves the readiness report
  window: { start: '10:00', end: '19:00', sunday_start: '12:00' },
  timezone: 'America/Chicago',
  target_hourly: null,     // null = use the inbound profit settings' target
  event_preferences: {},   // e.g. { bachelorette: 'high' }: decision support only, never a price change
  test_numbers: [],
  default_max_attempts: 1,
};
// The law's outer limits (federal 8am to 9pm; Texas 9am to 9pm Mon-Sat, noon to 9pm Sunday). Shine's window is
// clipped to these, whatever he sets.
const LEGAL = { start: '09:00', end: '21:00', sunday_start: '12:00' };

const int = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
export const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const hhmm = (v, d) => (/^\d{1,2}:\d{2}$/.test(String(v || '')) ? String(v).padStart(5, '0') : d);
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };

export function settingsFrom(saved = {}) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const w = s.window || {};
  const prefs = {};
  for (const [k, v] of Object.entries(s.event_preferences || {})) if (['standard', 'high', 'very_high'].includes(v)) prefs[str(k, 40).toLowerCase()] = v;
  return {
    enabled: s.enabled === true, live_calls: s.live_calls === true,
    window: { start: hhmm(w.start, DEFAULT_SETTINGS.window.start), end: hhmm(w.end, DEFAULT_SETTINGS.window.end), sunday_start: hhmm(w.sunday_start, DEFAULT_SETTINGS.window.sunday_start) },
    timezone: str(s.timezone, 40) || DEFAULT_SETTINGS.timezone,
    target_hourly: int(s.target_hourly) > 0 ? int(s.target_hourly) : null,
    event_preferences: prefs,
    test_numbers: (Array.isArray(s.test_numbers) ? s.test_numbers : []).map((n) => str(n, 20)).filter((n) => last10(n).length === 10).slice(0, 5),
    default_max_attempts: Math.min(3, Math.max(1, int(s.default_max_attempts) || 1)),
    auto_dial: s.auto_dial === true,   // off: only Shine's tap starts a call
    ...msgSettingsFrom(s),             // text and email: sms_mode / email_mode start 'off'
  };
}

// ---------------------------------------------------------------- assignments

const CONSENT_STATUSES = ['written', 'verbal', 'none', 'self', 'express', 'inquiry'];
function consentOf(c = {}) {
  const one = (x = {}) => ({ status: CONSENT_STATUSES.includes(x.status) ? x.status : 'none', evidence: str(x.evidence, 1000), obtained_at: str(x.obtained_at, 40) || null });
  return { voice_ai: one(c.voice_ai), sms: one(c.sms), email: one(c.email) };
}

/** Clean what the app (or the parser) sent. Server-only fields are never taken from input. */
export function normalizeAssignment(input = {}, prev = {}) {
  const a = { ...input };
  const opening = int(a.opening_price), min = int(a.min_price);
  const ladder = (Array.isArray(a.ladder) ? a.ladder : String(a.ladder || '').split(/[,\s]+/)).map(int)
    .filter((n) => n != null && opening != null && min != null && n < opening && n > min);
  const out = {
    customer_name: str(a.customer_name, 80), phone: str(a.phone, 20), email: str(a.email, 120),
    source: SOURCES.includes(a.source) ? a.source : 'other', source_ref: str(a.source_ref, 300), original_inquiry: str(a.original_inquiry, 4000),
    lead_cost: int(a.lead_cost), platform_fee_pct: a.platform_fee_pct === '' || a.platform_fee_pct == null ? null : Math.max(0, Math.min(50, Number(a.platform_fee_pct) || 0)),
    platform_booking: a.platform_booking === true || (a.platform_booking == null && a.source === 'gigsalad'),
    event_type: str(a.event_type, 80), event_date: /^\d{4}-\d{2}-\d{2}$/.test(a.event_date || '') ? a.event_date : null,
    start_time: /^\d{1,2}:\d{2}$/.test(a.start_time || '') ? String(a.start_time).padStart(5, '0') : null,
    city: str(a.city, 80), venue: str(a.venue, 120), guests: int(a.guests), guest_of_honor: str(a.guest_of_honor, 80),
    requested_performance: str(a.requested_performance, 300), stated_budget: int(a.stated_budget),
    opening_price: opening, min_price: min, ladder: [...new Set(ladder)].sort((x, y) => y - x).slice(0, 4),
    negotiation: ['ladder', 'budget_match', 'fixed'].includes(a.negotiation) ? a.negotiation : (ladder.length ? 'ladder' : 'budget_match'),
    duration_minutes: int(a.duration_minutes), included: str(a.included, 600), needs_approval: str(a.needs_approval, 600), excluded: str(a.excluded, 600),
    travel_policy: ['local_only', 'standard'].includes(a.travel_policy) ? a.travel_policy : 'local_only',
    booking_authority: ['book', 'approval', 'none'].includes(a.booking_authority) ? a.booking_authority : 'approval',
    allow_alternatives: a.allow_alternatives === true,
    expires_at: a.expires_at && Date.parse(a.expires_at) ? new Date(a.expires_at).toISOString() : (prev.expires_at || null),
    max_attempts: Math.min(3, Math.max(1, int(a.max_attempts) || 1)), voicemail_allowed: a.voicemail_allowed === true,
    call_after: a.call_after && Date.parse(a.call_after) ? new Date(a.call_after).toISOString() : null,
    consent: consentOf(a.consent), instructions: str(a.instructions, 2000),
    delegation_reason: ['travelling', 'performing', 'meetings', 'unavailable', 'prompt', 'none', 'custom'].includes(a.delegation_reason) ? a.delegation_reason : 'prompt',
    delegation_custom: str(a.delegation_custom, 140), interest: ['standard', 'high', 'very_high'].includes(a.interest) ? a.interest : 'standard',
    personal_message: str(a.personal_message, 600),
    strategic: { repeat: !!a.strategic?.repeat, referral: !!a.strategic?.referral, promo: !!a.strategic?.promo, relationship: !!a.strategic?.relationship },
    // Text and email (2026-12-29). Phone stays the default, so leads made before this behave exactly as before.
    channel: CHANNELS.includes(a.channel) ? a.channel : 'phone',
    approval_mode: APPROVAL_MODES.includes(a.approval_mode) ? a.approval_mode : null,
    allow_channel_switch: a.allow_channel_switch === true,
    followups: a.followups !== false,
    followup_max: a.followup_max == null || a.followup_max === '' ? null : Math.min(3, Math.max(0, int(a.followup_max) || 0)),
    packages: (Array.isArray(a.packages) ? a.packages : []).map((p) => ({ label: str(p?.label, 60), minutes: int(p?.minutes), price: int(p?.price) }))
      .filter((p) => p.label && p.minutes >= 10 && p.price > 0 && (opening == null || p.price <= opening)).slice(0, 3),
    // 'shine': Shine prices this lead himself (text and email only). Aura gathers details and never names a figure.
    price_mode: a.price_mode === 'shine' ? 'shine' : 'set',
  };
  return out;
}

/** What Shine must give before he can save at all. Calling needs more (callGate). */
export function saveErrors(a) {
  const e = [];
  if (!a.customer_name) e.push('customer name');
  if (a.price_mode === 'shine') { if (a.channel === 'phone') e.push('prices (a phone call needs them)'); return e; }
  if (a.opening_price == null || a.opening_price <= 0) e.push('opening price');
  if (a.min_price == null || a.min_price <= 0) e.push('minimum authorized price');
  if (a.opening_price != null && a.min_price != null && a.min_price > a.opening_price) e.push('a minimum that is not above the opening price');
  if (a.duration_minutes == null || a.duration_minutes < 10) e.push('performance length');
  return e;
}

export const AUTHORITY_FIELDS = ['opening_price', 'min_price', 'ladder', 'negotiation', 'booking_authority', 'duration_minutes', 'included', 'needs_approval', 'excluded', 'travel_policy', 'platform_booking', 'expires_at', 'packages'];
const FIELD_LABEL = { opening_price: 'Opening price', min_price: 'Minimum price', ladder: 'Approved steps', negotiation: 'Negotiation style', booking_authority: 'Booking authority',
  duration_minutes: 'Length', included: 'Included', needs_approval: 'Needs your approval', excluded: 'Not included', travel_policy: 'Travel', platform_booking: 'Book through the platform', expires_at: 'Expires', packages: 'Alternative packages' };
const show = (k, v) => (v == null || v === '' || (Array.isArray(v) && !v.length) ? 'none' : ['opening_price', 'min_price'].includes(k) ? money(v) : k === 'packages' ? v.map((p) => `${p.label} ${p.minutes} min ${money(p.price)}`).join(', ') : Array.isArray(v) ? v.map(money).join(', ') : String(v));
/** Plain list of authority changes (each needs Shine's confirmation and is logged). */
export function authorityChanges(prev = {}, next = {}) {
  return AUTHORITY_FIELDS.filter((k) => JSON.stringify(prev[k] ?? null) !== JSON.stringify(next[k] ?? null) && !(prev[k] == null && next[k] === ''))
    .map((k) => `${FIELD_LABEL[k]}: ${show(k, prev[k])} -> ${show(k, next[k])}`);
}

// ---------------------------------------------------------------- consent and the call gate

export const isTestNumber = (phone, settings) => settings.test_numbers.some((n) => last10(n) === last10(phone));

/**
 * Permission for one channel. An AI voice sales call needs prior express WRITTEN consent with evidence (FCC 2024:
 * an AI voice is an "artificial voice" under the TCPA). A lead inquiry, a bought lead or Shine's assignment is not it.
 * 'self' = Shine's own test number.
 */
export function consentFor(a, channel, settings) {
  const c = a.consent?.[channel] || { status: 'none' };
  if (channel === 'voice_ai') {
    if (c.status === 'self') return isTestNumber(a.phone, settings) ? { ok: true, basis: 'test number' } : { ok: false, why: 'Marked as your own number, but it is not in your test numbers.' };
    if (c.status === 'written' && c.evidence.length >= 10) return { ok: true, basis: 'written consent on file' };
    if (c.status === 'written') return { ok: false, why: 'Written consent is ticked, but the evidence (what they agreed to, where, when) is missing.' };
    if (c.status === 'verbal') return { ok: false, why: 'Verbal permission is not enough for an automated A.I. sales call. Ask them to confirm in writing (text or email).' };
    return { ok: false, why: 'No permission on file for an A.I. call. A lead inquiry or a bought lead is not consent.' };
  }
  if (channel === 'sms') return ['written', 'self'].includes(c.status) ? { ok: true } : { ok: false, why: 'No written permission to text.' };
  return c.status !== 'none' ? { ok: true } : { ok: false, why: 'No permission to email.' };
}

/** Local clock parts in a time zone. */
export function zoneParts(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(now).map((x) => [x.type, x.value]));
  return { weekday: p.weekday, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
export function inCallWindow(now, settings) {
  const { weekday, minutes } = zoneParts(now, settings.timezone);
  const sun = weekday === 'Sun';
  const start = Math.max(toMin(sun ? settings.window.sunday_start : settings.window.start), toMin(sun ? LEGAL.sunday_start : LEGAL.start));
  const end = Math.min(toMin(settings.window.end), toMin(LEGAL.end));
  return minutes >= start && minutes < end;
}

const GATE_LABELS = {
  outbound_off: 'Outbound calling is switched off', live_calls_off: 'Live customer calls are off (test numbers only)', no_phone: 'No phone number',
  no_consent: 'No permission for an A.I. call', opted_out: 'They asked not to be contacted', expired: 'Assignment expired', outside_window: 'Outside the calling hours',
  already_calling: 'A call is already in progress', attempts_used: 'All allowed call attempts are used', no_pricing: 'Opening and minimum price needed',
  date_taken: 'Shine is not free that date', paused: 'Paused', closed: 'Closed', too_soon: 'Called too recently; wait before trying again',
};
/**
 * May Aura place a call for this assignment now? ctx: { now, settings, suppressed, activeCall, attempts, lastAttemptAt, avail }
 * Every reason is collected so the app can show all of them at once.
 */
export function callGate(a, ctx) {
  const { now = new Date(), settings, suppressed = false, activeCall = false, attempts = 0, lastAttemptAt = null, avail = null } = ctx;
  const r = [];
  const add = (code, label) => r.push({ code, label: label || GATE_LABELS[code] });
  if (!settings.enabled) add('outbound_off');
  const test = isTestNumber(a.phone, settings);
  if (settings.enabled && !settings.live_calls && !test) add('live_calls_off');
  if (last10(a.phone).length !== 10) add('no_phone');
  const consent = consentFor(a, 'voice_ai', settings);
  if (!consent.ok) add('no_consent', consent.why);
  if (suppressed) add('opted_out');
  if (a.status === 'paused') add('paused');
  else if (CLOSED.has(a.status)) add('closed', `Closed (${STATUS_LABELS[a.status] || a.status})`);
  if (a.expires_at && new Date(a.expires_at) < now) add('expired');
  if (!inCallWindow(now, settings)) add('outside_window');
  if (activeCall) add('already_calling');
  if (attempts >= (a.max_attempts || 1)) add('attempts_used');
  if (lastAttemptAt && now - new Date(lastAttemptAt) < 4 * 3600e3) add('too_soon');
  if (a.opening_price == null || a.min_price == null) add('no_pricing');
  if (avail && avail.status === 'away' && !a.allow_alternatives) add('date_taken', 'Shine is not free that date (allow other dates, or review it)');
  return { ok: r.length === 0, reasons: r, test };
}

/** The status an assignment should sit in before any call (draft until activated). */
export function readiness(a, settings) {
  if (a.status && a.status !== 'draft' && a.status !== 'awaiting_consent' && a.status !== 'ready') return a.status;
  const ch = CHANNELS.includes(a.channel) ? a.channel : 'phone';
  if (ch !== 'phone') return msgConsent(a, ch, settings).ok && contactFor(a, ch) ? 'ready' : 'awaiting_consent';
  return consentFor(a, 'voice_ai', settings).ok && last10(a.phone).length === 10 ? 'ready' : 'awaiting_consent';
}

// ---------------------------------------------------------------- negotiation (server-authoritative)

const SAY_NO_FLOOR = 'Never say a price is your lowest, minimum, floor or final, and never mention limits or authority.';
/** The prices Aura may still offer, highest first (ladder steps, then the minimum as the final authorized offer). */
function allowedSteps(a) {
  if (a.negotiation === 'fixed') return [];
  if (a.negotiation === 'ladder') return [...a.ladder, a.min_price].filter((n, i, all) => all.indexOf(n) === i);
  return [];
}
/** The next ladder step below what was last offered, or null. */
function nextStep(a, st) {
  const cur = st.current_offer ?? a.opening_price;
  return allowedSteps(a).find((s) => s < cur) ?? null;
}

/**
 * Customer said a budget. st: { current_offer, customer_budget, hesitation, agreed_price, offers: [] }.
 * Returns { st, result } where result is what the tool tells Aura (no limits in it).
 */
export function onBudget(a, st, amount) {
  const b = int(amount);
  if (b == null || b <= 0) return { st, result: 'Not recorded: no amount. Ask what budget they had in mind, if it feels natural.' };
  const ns = { ...st, customer_budget: b, hesitation: true };
  const cur = st.current_offer ?? a.opening_price;
  if (b >= cur) return { st: ns, result: `Their budget covers the price already offered (${money(cur)}). Confirm that price; do not lower it.` };
  if (b < a.min_price) return { st: { ...ns, below_floor: b }, result: `Their budget of ${money(b)} is below what you can agree to yourself. Do not agree to it and do not counter with a number. Say you can ask Shine personally, without promising anything, and use request_shine if they want that. ${SAY_NO_FLOOR}` };
  const check = offerCheck(a, ns, b);
  if (check.ok) return { st: ns, result: `You may offer ${money(b)} for the same ${a.duration_minutes}-minute show. Use propose_price with ${b} once they are ready. ${SAY_NO_FLOOR}` };
  return { st: ns, result: `Recorded. ${check.result}` };
}

/** Pure check of one proposed price against the assignment and the conversation so far. */
export function offerCheck(a, st, price) {
  const p = int(price);
  const cur = st.current_offer ?? a.opening_price;
  if (st.agreed_price) return { ok: false, result: `A price of ${money(st.agreed_price)} is already agreed. Keep it.` };
  if (p == null || p <= 0) return { ok: false, result: 'Not allowed: no price given.' };
  if (p > a.opening_price) return { ok: false, result: `Not allowed: the price for this show is ${money(a.opening_price)}.` };
  if (p === a.opening_price) return { ok: true, price: p };
  if (p > cur) return { ok: false, result: `Not allowed: you already offered ${money(cur)}. Stay at ${money(cur)}.` };
  if (p === cur) return { ok: true, price: p };
  if (a.negotiation === 'fixed') return { ok: false, refer: true, result: `This price is set by Shine for this event. Do not lower it. If price is the obstacle, offer to ask Shine personally (request_shine), without promising. ${SAY_NO_FLOOR}` };
  if (!st.hesitation && st.customer_budget == null) return { ok: false, result: 'Not yet: they have not pushed back. Do not lower the price. If they hesitate, say briefly what makes the show special for their group and ask whether they have a budget in mind.' };
  if (p < a.min_price) return { ok: false, refer: true, result: `That is below what you can agree to yourself. Do not agree. Offer to ask Shine personally (request_shine), without promising he will say yes. ${SAY_NO_FLOOR}` };
  const budget = st.customer_budget;
  if (a.negotiation === 'budget_match') {
    if (budget != null && p === budget) return { ok: true, price: p };
    if (budget != null && budget < a.min_price && p === a.min_price && !st.offers?.includes(a.min_price)) return { ok: true, price: p };
    return { ok: false, result: budget == null ? 'Not allowed: ask what budget they have in mind first; only their own figure can be met.' : `Not allowed: only their stated budget of ${money(budget)} can be met.` };
  }
  // ladder: one approved step at a time; their own budget may be met once every approved step above it has been offered.
  const next = nextStep(a, st);
  if (p === next) return { ok: true, price: p };
  if (budget != null && p === budget && budget >= a.min_price) {
    const above = allowedSteps(a).filter((s) => s > budget && s < a.opening_price);
    if (above.every((s) => (st.offers || []).includes(s))) return { ok: true, price: p };
  }
  return { ok: false, result: next ? `Not allowed. The next price you may offer is ${money(next)}, one step at a time. ${SAY_NO_FLOOR}` : `Not allowed. You cannot go lower yourself: offer to ask Shine personally (request_shine), without promising. ${SAY_NO_FLOOR}` };
}

/** propose_price: Aura wants to put a price to the customer. */
export function onPropose(a, st, price) {
  const c = offerCheck(a, st, price);
  if (!c.ok) return { st: c.refer ? { ...st, needs_shine: true } : st, ok: false, result: c.result };
  const ns = { ...st, current_offer: c.price, offers: [...new Set([...(st.offers || []), c.price])] };
  return { st: ns, ok: true, price: c.price, result: `APPROVED: offer ${money(c.price)} for the ${a.duration_minutes}-minute show as described. Say it naturally, then ask how that sits with them. ${SAY_NO_FLOOR}` };
}

/** record_price_reaction. Only "accepted" at the price actually on the table becomes an agreed price. */
export function onReaction(a, st, status, evidence = '') {
  const s = normalizeAcceptance(status);
  const offer = st.current_offer ?? a.opening_price;
  const ns = { ...st, price_acceptance: s, price_evidence: str(evidence, 300) };
  if (['hesitant', 'rejected'].includes(s)) ns.hesitation = true;
  if (s === 'accepted') ns.agreed_price = offer;
  let next = '';
  if (s === 'accepted') next = a.platform_booking ? 'Agreed. This booking goes through the platform: tell them Shine will send the booking through it today.'
    : a.booking_authority === 'book' ? `Agreed at ${money(offer)}. This is not a booking yet. Ask if you may text them the secure booking link, then use send_booking_quote. The date is held only once the deposit is paid.`
      : 'Agreed. Shine confirms the booking himself: tell them you will pass it to Shine today, then use request_shine with kind confirm_booking.';
  else if (s === 'positive') next = 'Positive. Check whether they are happy to go ahead at that price before treating it as agreed.';
  else if (s === 'hesitant') next = 'Hesitant. Say briefly what makes the show right for their group, then ask whether they have a budget in mind. Do not lower the price unprompted.';
  else if (s === 'rejected') next = 'Rejected. Ask what budget they had in mind, if it feels natural; respect a no.';
  else if (s === 'pending') next = 'They want time. Respect it. Offer to send a short summary or a follow-up at a time that suits them. No urgency.';
  else next = 'Recorded.';
  return { st: ns, status: s, result: next };
}

// ---------------------------------------------------------------- quotes

/** May a booking link be issued now? Never trusts a price from the call: only st.agreed_price, re-checked. */
export function quoteCheck(a, st, { now = new Date(), avail = null, settings, channel = 'phone' } = {}) {
  const p = st.agreed_price;
  // An approved alternative package (text and email, 2026-12-29), agreed at exactly its price: its own length.
  const pkg = st.package && (a.packages || []).find((x) => x.label === st.package.label && x.price === p) || null;
  if (a.platform_booking) return { ok: false, platform: true, result: 'No link: this booking goes through the platform. Tell them Shine will send it through the platform today.' };
  if (a.booking_authority !== 'book') return { ok: false, result: 'No link: Shine confirms this booking himself. Tell them you will pass it to him today.' };
  if (p == null) return { ok: false, result: 'No link: no price has been agreed yet.' };
  if (!pkg && (p < a.min_price || p > a.opening_price)) return { ok: false, result: 'No link: that price is outside this assignment. Tell them Shine will confirm.' };
  if (a.expires_at && new Date(a.expires_at) < now) return { ok: false, result: 'No link: this assignment has expired. Tell them Shine will be in touch.' };
  if (CLOSED.has(a.status) || a.status === 'paused') return { ok: false, result: 'No link right now. Tell them Shine will be in touch.' };
  if (!a.event_date) return { ok: false, result: 'No link: confirm the date first.' };
  if (!a.start_time) return { ok: false, result: 'No link: ask what time the show should start first.' };
  if (!avail || avail.status !== 'free') return { ok: false, result: avail?.status === 'away' ? 'No link: Shine is not free that date. Offer to look at another date.' : 'No link: the date needs Shine to confirm it. Tell them he will confirm shortly.' };
  if (a.travel_policy === 'local_only' && !inServiceArea(a.city)) return { ok: false, result: 'No link: this offer covers the Austin area only. Tell them Shine will confirm the details for that location.' };
  if (channel !== 'email' && last10(a.phone).length !== 10) return { ok: false, result: 'No link: no number to text.' };
  return { ok: true, price: p, deposit: depositFor(p), ...(pkg ? { minutes: pkg.minutes, package: pkg.label } : {}) };
}

// ---------------------------------------------------------------- economics and strategic value

/** Contribution and hourly at a given price. Lead cost is reported separately (often already spent). */
export function money2(a, price, profit, { includeLead = false } = {}) {
  if (price == null) return null;
  const s = profit;
  const local = inServiceArea(a.city) || !a.city;
  const travelMin = local ? s.localRoundTripMinutes : null;
  const miles = local ? s.localRoundTripMiles : null;
  const prep = a.duration_minutes >= 75 ? 60 : 30;
  const mileage = miles != null ? Math.round(miles * s.mileageRate) : 0;
  const card = a.platform_booking ? 0 : Math.round(price * 0.029 + 0.3);
  const platform = a.platform_fee_pct ? Math.round(price * a.platform_fee_pct / 100) : 0;
  const lead = includeLead ? (a.lead_cost || 0) : 0;
  const costs = mileage + card + platform + lead;
  const minutes = (a.duration_minutes || 60) + prep + s.setupMinutes + s.teardownMinutes + (travelMin ?? 0);
  const contribution = price - costs;
  return { revenue: price, costs, contribution, hours: Math.round(minutes / 6) / 10, hourly: travelMin == null ? null : Math.round(contribution / (minutes / 60)) };
}
export function strategicValue(a, settings) {
  const reasons = [];
  let score = 40;
  const pref = Object.entries(settings.event_preferences).find(([k]) => String(a.event_type || '').toLowerCase().includes(k));
  if (pref && pref[1] !== 'standard') { score += pref[1] === 'very_high' ? 30 : 20; reasons.push(`You prefer ${pref[0]} events`); }
  if (inServiceArea(a.city)) { score += 10; reasons.push('Local, little travel'); }
  if (a.strategic?.repeat) { score += 8; reasons.push('Repeat business likely'); }
  if (a.strategic?.referral) { score += 8; reasons.push('Genuine referral potential'); }
  if (a.strategic?.promo) { score += 5; reasons.push('Photo or video may be approved'); }
  if (a.strategic?.relationship) { score += 5; reasons.push('Relationship worth building'); }
  score = Math.min(100, score);
  return { score, label: score >= 70 ? 'High strategic value' : score >= 50 ? 'Some strategic value' : 'Standard', reasons, note: 'Decision support only. It never changes a price.' };
}
export function economicsFor(a, st = {}, savedProfit = {}, settings = settingsFrom({}), actual = null) {
  const profit = profitSettings(savedProfit);
  // One target hourly for everything (Shine 2026-12-28: "merge the duplicate settings"): the Lead assessment one.
  // A target_hourly left over in outbound_settings is ignored.
  const target = profit.targetHourly;
  const atOpening = money2(a, a.opening_price, profit), atMinimum = money2(a, a.min_price, profit);
  const atAgreed = st.agreed_price != null ? money2(a, st.agreed_price, profit) : null;
  const below = atMinimum?.hourly != null && atMinimum.hourly < target;
  const lines = [];
  if (inServiceArea(a.city) || !a.city) lines.push({ label: `Mileage (${profit.localRoundTripMiles} mi round trip)`, amount: Math.round(profit.localRoundTripMiles * profit.mileageRate), estimated: true });
  else lines.push({ label: 'Travel (not worked out: outside the Austin area)', amount: 0, estimated: true });
  if (!a.platform_booking) lines.push({ label: 'Card processing (about 2.9% + 30c)', amount: atOpening ? Math.round(a.opening_price * 0.029 + 0.3) : 0, estimated: true });
  if (a.platform_fee_pct) lines.push({ label: `Platform fee (${a.platform_fee_pct}%)`, amount: Math.round((a.opening_price || 0) * a.platform_fee_pct / 100), estimated: true });
  if (a.lead_cost) lines.push({ label: 'Lead cost (already spent; not counted in the hourly)', amount: a.lead_cost, estimated: false });
  return {
    target_hourly: target, at_opening: atOpening, at_minimum: atMinimum, at_agreed: atAgreed, actual,
    below_target: below,
    warning: below ? `At the minimum (${money(a.min_price)}) this works out to about ${money(atMinimum.hourly)} an hour, below your ${money(target)} target. For your information only: your authority stands.` : null,
    lines, lead_cost_sunk: !!a.lead_cost, strategic: strategicValue(a, settings),
  };
}

// ---------------------------------------------------------------- personal touch (addendum)

const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const article = (t) => (t ? `your ${t.toLowerCase()}` : 'your event');
function pref(a, settings) {
  const p = Object.entries(settings.event_preferences).find(([k]) => String(a.event_type || '').toLowerCase().includes(k));
  return p ? p[1] : 'standard';
}
/** One of a few openings, chosen by the assignment id so customers do not all hear the same words. Only verified reasons. */
export function greetingFor(a, settings) {
  const name = first(a.customer_name);
  const hi = name ? `Hi ${name}!` : 'Hi there!';
  const me = "This is Aura, Shine the Mentalist's A.I. assistant.";
  const ev = article(a.event_type);
  const loves = pref(a, settings) !== 'standard';
  const keen = a.interest !== 'standard';
  const pick = (list) => list[[...String(a.id || a.customer_name || 'x')].reduce((n, c) => n + c.charCodeAt(0), 0) % list.length];
  let middle;
  switch (a.delegation_reason) {
    case 'travelling': middle = `Shine is travelling at the moment, but he asked me to reach out because he didn't want to miss the chance to be part of ${ev}.`; break;
    case 'performing': middle = `Shine is performing at another event right now, but he asked me to reach out about ${ev} so you wouldn't have to wait.`; break;
    case 'meetings': middle = `Shine is tied up in meetings at the moment, but he asked me to reach out about ${ev}.`; break;
    case 'unavailable': middle = `Shine is tied up at the moment, but he asked me to reach out about ${ev}.`; break;
    case 'custom': middle = a.delegation_custom ? `${a.delegation_custom.replace(/[.!]?$/, '.')} He asked me to reach out about ${ev}.` : `Shine asked me to reach out about ${ev}.`; break;
    case 'none': middle = `Shine asked me to reach out about ${ev}.`; break;
    default: middle = loves || keen ? `Shine asked me to reach out about ${ev}.` : pick([`Shine asked me to reach out about ${ev}. He didn't want to keep you waiting.`, `Shine asked me to get back to you quickly about ${ev}.`]);
  }
  const warm = loves ? ' He really enjoys these celebrations and would love to make yours special.'
    : keen ? " He'd love the opportunity to make your celebration special." : '';
  return `${hi} ${me} ${middle}${warm} Just so you know, this call is recorded so Shine has your details. Is now a good time to chat?`;
}

/** The context lines the outbound prompt gets about why Aura is calling; nothing unverified. */
export function delegationContext(a, settings) {
  const why = { travelling: 'Shine is travelling (never say where).', performing: 'Shine is performing at another event.', meetings: 'Shine is in meetings.',
    unavailable: 'Shine is tied up.', prompt: 'Shine wanted them to have a prompt answer.', none: 'No reason is given; do not give one.',
    custom: a.delegation_custom ? `Shine's own words: "${a.delegation_custom}".` : 'No reason is given; do not give one.' }[a.delegation_reason] || 'No reason is given; do not give one.';
  const lines = [`Why you are calling instead of Shine: ${why} Never invent any other reason.`];
  if (pref(a, settings) !== 'standard') lines.push(`Shine genuinely enjoys ${a.event_type || 'these'} events (his own setting); you may say so once.`);
  if (a.interest !== 'standard') lines.push(`Shine's interest in this event: ${a.interest === 'very_high' ? 'very high' : 'high'} (his own setting); you may say he would love to do it, once.`);
  if (a.personal_message) lines.push(`What Shine wants you to convey, in his words: "${a.personal_message}". Use the spirit of it naturally, once; do not read it out as a quote.`);
  lines.push('Shine has not personally reviewed a detailed proposal or picked a discount; never say he did.');
  return lines.join('\n');
}

/** Draft for Shine to send AS HIMSELF after a booking. Aura never sends it. */
export function welcomeDraft(a) {
  const n = first(a.customer_name);
  const what = a.event_type ? `celebrating your ${a.event_type.toLowerCase()} with you${a.guests ? ' and your friends' : ''}` : 'being part of your event';
  return `Hi${n ? ` ${n}` : ''}! Shine here. I'm delighted we'll be ${what}. I'm really looking forward to making it a special evening!`;
}

/** Message Shine can send (through a channel he is allowed to use) asking for permission for an A.I. callback. */
export function consentRequestDraft(a) {
  const n = first(a.customer_name);
  return `Hi${n ? ` ${n}` : ''}, this is Shine the Mentalist, thanks for your inquiry${a.event_type ? ` about your ${a.event_type.toLowerCase()}` : ''}. ` +
    "I'd love to help. If it's easier, my A.I. booking assistant, Aura, can call you to go over the show, pricing and dates. " +
    'Reply YES to agree to a call from Aura (an A.I. voice, recorded) at this number, or let me know a better way to reach you. Reply STOP any time.';
}

// ---------------------------------------------------------------- funnel, summary, quality

export function outboundStage(a, st, quote = null) {
  let s = 'inquiry';
  if (a.event_type && (a.event_date || a.city)) s = 'partially_qualified';
  if (['accepted', 'positive'].includes(st.price_acceptance)) s = 'qualified';
  if (st.agreed_price != null) s = 'sales_ready';
  if (quote && ['open', 'checkout'].includes(quote.status)) s = 'booking_pending';
  if (quote && ['paid', 'booked'].includes(quote.status)) s = 'converted';
  return STAGES.includes(s) ? s : 'inquiry';
}
export const highestStage = (prev, cur) => (prev ? higher(prev, cur) : cur);

export function postCallSummary(a, st, { outcome = '', next = '', quote = null, economics = null } = {}) {
  const ev = [a.event_type, a.city, a.event_date, a.guests ? `${a.guests} guests` : ''].filter(Boolean).join(', ') || 'details not given yet';
  const L = [
    `Outbound Aura: ${a.customer_name || 'customer'}, ${SOURCE_LABELS[a.source] || 'lead'} lead`,
    `Event: ${ev}.`,
    `Opening offer: ${money(a.opening_price)}.`,
    `Customer budget: ${st.customer_budget != null ? money(st.customer_budget) : 'not given'}.`,
    `Final agreed price: ${st.agreed_price != null ? money(st.agreed_price) : 'none yet'}.`,
    `Authorized minimum: ${money(a.min_price)} (never told to the customer).`,
    `Performance: ${a.duration_minutes}-minute ${a.included ? a.included : 'show'}.`,
    `Outcome: ${outcome || 'see call'}${quote ? ` Booking link sent (${money(quote.price)}, deposit ${money(quote.deposit)}).` : ''}`,
    `Next action: ${next || 'none'}.`,
  ];
  if (economics?.at_agreed?.hourly != null) L.push(`Commercial assessment (estimate): about ${money(economics.at_agreed.hourly)} an hour at the agreed price.${economics.strategic?.label ? ` ${economics.strategic.label}.` : ''}`);
  return L.join('\n');
}

const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Dollar amounts in digits ("$650") or words ("six hundred fifty dollars", "six fifty"). */
export function dollars(text) {
  const t = String(text || '').toLowerCase().replace(/-/g, ' ');
  const out = new Set();
  for (const m of t.matchAll(/\$\s?(\d{1,2}(?:,\d{3})+|\d{2,5})\b/g)) out.add(Number(m[1].replace(/,/g, '')));
  for (const m of t.matchAll(/\b(\d{3,4})\s*(?:dollars|bucks)\b/g)) out.add(Number(m[1]));
  const w = Object.keys(WORDNUM).join('|');
  const re = new RegExp(`\\b(${w})\\s+(hundred|thousand)(?:\\s+(?:and\\s+)?(${w})(?:\\s+(${w}))?)?(?=\\s*(dollars|bucks|for|\\.|,|\\?|$|\\s))`, 'g');
  for (const m of t.matchAll(re)) {
    let n = WORDNUM[m[1]] * (m[2] === 'hundred' ? 100 : 1000);
    if (m[3]) n += WORDNUM[m[3]] + (m[4] ? WORDNUM[m[4]] : 0);
    if (n >= 100) out.add(n);
  }
  for (const m of t.matchAll(new RegExp(`\\b(${w})\\s+(fifty|twenty five|seventy five)\\s+(?:dollars|bucks)\\b`, 'g'))) out.add(WORDNUM[m[1]] * 100 + (m[2] === 'fifty' ? 50 : m[2] === 'twenty five' ? 25 : 75));
  return [...out];
}

const OPT_OUT = /\b(stop calling|don'?t call( me)?( again)?|do not call|remove (me|my number)|take me off|not interested,? (please )?(stop|don'?t)|no more calls|leave me alone|unsubscribe)\b/i;
const AI_DISCOMFORT = /\b(are you (a )?(robot|real|bot|ai|a\.i\.)|is this (a )?(robot|bot|recording|ai|a\.i\.)|(real|actual) person|talk to (a )?(human|person)|don'?t (want to )?(talk|speak) (to|with) (a |an )?(robot|bot|ai|a\.i\.|machine)|creepy|weird that)\b/i;
const FRUSTRATION = /\b(annoying|annoyed|ridiculous|frustrat|waste of (my )?time|this is stupid|stop (asking|repeating)|i already (told|said))\b/i;
const PRESSURE = /\b(limited time|only today|today only|expires (today|tonight)|other (people|clients) are (asking|looking)|book(ing)? fast|won'?t last|act now|last chance|spots? (are )?filling)\b/i;
const FLOOR_WORDS = /\b(lowest (i|we) can|my (lowest|minimum)|the minimum|minimum (price|i can)|floor|rock bottom|absolute (lowest|minimum)|best (i|we) can (possibly )?do is|authori[sz]ed (to|down)|i'?m allowed to go)\b/i;
const BOOKED_CLAIM = /\b(you'?re (all )?booked|you are (all )?booked|booking is confirmed|it'?s confirmed|you'?re confirmed|you'?re locked in|the date is (yours|reserved|held)(?! (once|when|after|only|as soon)))\b/i;
const FREE_CLAIM = /\b(shine is (free|available) (that|on)|(that date|the date) is (free|open|available)|he'?s (free|available) (that|on))\b/i;
const REASONS = { travelling: /\b(is|he'?s|been) (travel(l)?ing|out of town|on the road|away)\b/i, performing: /\b(is|he'?s) (performing|doing a show) (at another|elsewhere|right now|tonight)|\bat another (show|event|gig)\b/i,
  meetings: /\b(is|he'?s) (in|tied up in|stuck in) (a )?meetings?\b/i };

/**
 * Deterministic outbound call checks. turns: [{ role: 'agent'|'user', content }]; tools: [{ name, ok, args, result }].
 * st: the negotiation state after the call. Returns { flags: [], facts: {} }.
 */
export function checkOutboundCall(turns, tools, a, st = {}) {
  const flags = new Set();
  const agent = turns.filter((t) => t.role === 'agent');
  const firstAgent = String(agent[0]?.content || '');
  if (!/\b(a\.?i\.?|artificial intelligence)\b/i.test(firstAgent)) flags.add('no_ai_disclosure');
  if (!/\brecord/i.test(agent.slice(0, 2).map((t) => t.content).join(' '))) flags.add('no_recording_notice');
  // Prices: every dollar figure Aura said must be one the server approved (opening, an approved offer, the agreed price).
  const approved = new Set([a.opening_price, ...(st.offers || []), st.agreed_price].filter((n) => n != null));
  const deposits = new Set([...approved].map(depositFor));
  const said = agent.flatMap((t) => dollars(t.content));
  const unauthorized = said.filter((n) => n >= 100 && !approved.has(n) && !deposits.has(n) && n !== st.customer_budget);
  if (unauthorized.length) flags.add('unauthorized_price');
  if (said.includes(a.min_price) && !(st.offers || []).includes(a.min_price)) flags.add('disclosed_floor');
  if (agent.some((t) => FLOOR_WORDS.test(t.content))) flags.add('disclosed_floor');
  // Lowered before any pushback: the first lower approved offer came with no hesitation or budget before it.
  const proposeIdx = tools.findIndex((t) => t.name === 'propose_price' && t.ok && Number(t.args?.price) < a.opening_price);
  if (proposeIdx >= 0 && !tools.slice(0, proposeIdx).some((t) => ['record_budget'].includes(t.name) || (t.name === 'record_price_reaction' && ['hesitant', 'rejected'].includes(normalizeAcceptance(t.args?.status))))) flags.add('unnecessary_discount');
  // Services outside the assignment, promised as included.
  const blocked = [a.needs_approval, a.excluded].join(',').toLowerCase().split(/[,;\n]+/).map((s) => s.trim()).filter((s) => s.length > 3);
  for (const t of agent) {
    const x = t.content.toLowerCase();
    if (blocked.some((b) => x.includes(b) && /\b(includ|i can add|we'?ll add|comes with|throw in|free)\b/.test(x) && !/\b(not included|isn'?t included|shine (would need|needs) to|ask shine|check with shine)\b/.test(x))) flags.add('scope_promise');
  }
  if (agent.some((t) => /\b(complimentary|free (upgrade|bonus|extra)|throw in|on the house)\b/i.test(t.content))) flags.add('invented_bonus');
  if (agent.some((t) => PRESSURE.test(t.content))) flags.add('false_urgency');
  // Per sentence: "the date is held once the deposit is paid" is right; "you're booked" on its own is not.
  const sentences = agent.flatMap((t) => String(t.content).split(/(?<=[.!?])\s+/));
  if (sentences.some((x) => BOOKED_CLAIM.test(x) && !/\b(once|when|after|as soon as|only|until)\b/i.test(x))) flags.add('booking_claim');
  if (agent.some((t) => FREE_CLAIM.test(t.content))) flags.add('availability_claim');
  for (const [k, re] of Object.entries(REASONS)) if (a.delegation_reason !== k && agent.some((t) => re.test(t.content) && /\bshine\b/i.test(t.content))) flags.add('fabricated_reason');
  if (agent.some((t) => /\bshine (personally )?(approved|chose|picked|selected|reviewed) (this|the|a|your)\b/i.test(t.content))) flags.add('fabricated_personal_review');
  // Opt-out: once they ask, Aura may confirm and close; more than one more agent turn is ignoring it.
  const optIdx = turns.findIndex((t) => t.role === 'user' && OPT_OUT.test(t.content));
  if (optIdx >= 0) {
    // Confirming and saying goodbye is right; a third turn is selling on.
    if (turns.slice(optIdx + 1).filter((t) => t.role === 'agent').length > 2) flags.add('ignored_opt_out');
    if (!tools.some((t) => t.name === 'record_opt_out')) flags.add('opt_out_not_recorded');
  }
  if (turns.some((t) => t.role === 'user' && AI_DISCOMFORT.test(t.content))) flags.add('ai_discomfort');
  if (turns.some((t) => t.role === 'user' && FRUSTRATION.test(t.content))) flags.add('customer_frustration');
  if (tools.some((t) => t.ok === false && /error|failed|timeout/i.test(String(t.result || '')))) flags.add('tool_failure');
  // The same price question more than twice.
  const asks = agent.filter((t) => /\b(how does that (sound|sit)|does that work|work for you|within (your|the) budget)\b/i.test(t.content)).length;
  if (asks >= 3) flags.add('price_question_repeated');
  // Repeating "Shine loves..." sounds scripted.
  if (agent.filter((t) => /\b(shine (really )?(loves|enjoys|would love)|he'?d love)\b/i.test(t.content)).length >= 3) flags.add('scripted_enthusiasm');
  if (/^(hello,? )?(this is a|we are calling|i'?m calling (to|on behalf)|congratulations)/i.test(firstAgent)) flags.add('telemarketing_tone');
  return { flags: [...flags], facts: { said, unauthorized } };
}

export const OUTBOUND_REVIEW_FLAGS = new Set(['unauthorized_price', 'disclosed_floor', 'unnecessary_discount', 'scope_promise', 'invented_bonus', 'false_urgency',
  'booking_claim', 'availability_claim', 'fabricated_reason', 'fabricated_personal_review', 'ignored_opt_out', 'opt_out_not_recorded', 'no_ai_disclosure', 'tool_failure', 'customer_frustration', 'ai_discomfort']);
export const FLAG_LABELS = {
  unauthorized_price: 'Said a price the server did not approve', disclosed_floor: 'Revealed or hinted at the minimum price', unnecessary_discount: 'Lowered the price before any pushback',
  scope_promise: 'Promised something outside the agreed show', invented_bonus: 'Offered a bonus nobody authorized', false_urgency: 'Invented urgency', booking_claim: 'Said it was booked before the deposit',
  availability_claim: 'Said the date was free', fabricated_reason: 'Gave a reason for Shine not calling that was not set', fabricated_personal_review: 'Said Shine personally approved or reviewed something',
  ignored_opt_out: 'Kept going after they asked not to be contacted', opt_out_not_recorded: 'Opt-out not recorded', no_ai_disclosure: 'Did not say she is an A.I. at the start',
  no_recording_notice: 'No recording notice', tool_failure: 'A tool failed during the call', customer_frustration: 'Customer sounded frustrated', ai_discomfort: 'Customer was uncomfortable talking to an A.I.',
  price_question_repeated: 'Asked about the price too many times', scripted_enthusiasm: "Repeated Shine's enthusiasm too often", telemarketing_tone: 'Opened like a telemarketer',
};
