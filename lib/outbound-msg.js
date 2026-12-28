// Outbound Aura by text and email (2026-12-29). Pure rules, no network: lib/outbound-text.js does the reads, writes
// and sends and calls these. The phone channel is unchanged (lib/outbound.js, lib/outbound-server.js).
//
// The channel changes HOW Aura talks, never WHAT she may decide. Prices, steps, dates and bookings are decided by the
// same server tools the phone agent uses (lib/outbound.js negotiation). Everything written here is a gate in front of
// a send: a message that names a price the server never approved, a link it never issued or a booking it never saw
// is not sent.

import { last10, CLOSED, isTestNumber, zoneParts, STATUS_LABELS } from './outbound.js';
import { money, depositFor } from './aura-policy.js';

export const CHANNELS = ['phone', 'sms', 'email'];
export const CHANNEL_LABELS = { phone: 'Phone call', sms: 'Text', email: 'Email' };
export const APPROVAL_MODES = ['all', 'initial', 'exceptions', 'auto'];
export const APPROVAL_LABELS = {
  all: 'I approve every message', initial: 'I approve the first message', exceptions: 'I approve exceptions only', auto: 'Fully automatic within my limits',
};
const MODES = ['off', 'test', 'live'];
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const int = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
export const emailOk = (e) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/i.test(String(e || '').trim());
export const emailKey = (e) => `email:${String(e || '').trim().toLowerCase()}`;

/** Messaging settings (merged into outbound_settings; every new channel starts OFF until Shine switches it on). */
export function msgSettingsFrom(s = {}) {
  const hours = (Array.isArray(s.followup_hours) ? s.followup_hours : [24, 72]).map(int).filter((h) => h >= 4 && h <= 336).slice(0, 3);
  return {
    sms_mode: MODES.includes(s.sms_mode) ? s.sms_mode : 'off',
    auto_reply_leads: s.auto_reply_leads !== false,   // new Bark leads: Aura's first reply (private at once, corporate as a draft)
    email_mode: MODES.includes(s.email_mode) ? s.email_mode : 'off',
    test_emails: (Array.isArray(s.test_emails) ? s.test_emails : []).map((e) => str(e, 120).toLowerCase()).filter(emailOk).slice(0, 5),
    approval_default: APPROVAL_MODES.includes(s.approval_default) ? s.approval_default : 'initial',
    followup_hours: hours.length ? hours : [24, 72],
    daily_cap: Math.min(20, Math.max(2, int(s.daily_cap) || 8)),
    email_signature: str(s.email_signature, 400),
    email_postal_address: str(s.email_postal_address, 200),
  };
}
/** The signature on Aura's emails: Shine's own words if he set one, else the business details the inbound replies already use. */
export function signatureFor(settings) {
  // Aura writes as Shine's team, so her default signature is the business, not Shine's personal sign-off.
  return settings.email_signature || 'Shine the Mentalist\n(737) 271-5308\nwww.texasmentalist.com';
}

export const channelOf = (a) => (CHANNELS.includes(a?.channel) ? a.channel : 'phone');
/** The channel Aura is using right now (it can move from the first one when allowed). */
export const activeChannel = (a) => (CHANNELS.includes(a?.state?.active_channel) ? a.state.active_channel : channelOf(a));

export function contactFor(a, channel) {
  if (channel === 'email') return emailOk(a.email) ? String(a.email).trim().toLowerCase() : null;
  return last10(a.phone).length === 10 ? a.phone : null;
}
export const isTestContact = (a, channel, settings) => (channel === 'email' ? settings.test_emails.includes(String(a.email || '').trim().toLowerCase()) : isTestNumber(a.phone, settings));

/**
 * Permission to text or email this person.
 * Text: 'written' (they agreed in writing to texts), 'express' (they gave this number asking to be contacted about this
 * event; evidence required), 'self' (Shine's own test number). A bought lead with no such request is not permission.
 * Email: an inquiry about their own event is enough to answer it ('inquiry'), as are 'express' and 'written'; every
 * email carries a way to stop. 'none' means do not email.
 */
export function msgConsent(a, channel, settings) {
  const c = a.consent?.[channel] || { status: 'none', evidence: '' };
  const ev = String(c.evidence || '');
  if (c.status === 'self') return isTestContact(a, channel, settings) ? { ok: true, basis: 'test contact' } : { ok: false, why: `Marked as your own ${channel === 'email' ? 'address' : 'number'}, but it is not in your test list.` };
  if (channel === 'sms') {
    if (['written', 'express'].includes(c.status) && ev.length >= 10) return { ok: true, basis: c.status === 'written' ? 'written permission' : 'they asked to be contacted at this number' };
    if (['written', 'express'].includes(c.status)) return { ok: false, why: 'Text permission is ticked, but the evidence (what they agreed to, where, when) is missing.' };
    return { ok: false, why: 'No permission to text. They need to have asked to be contacted at this number (or agreed in writing).' };
  }
  if (['inquiry', 'express', 'written'].includes(c.status)) return { ok: true, basis: c.status === 'inquiry' ? 'answering their inquiry' : 'permission on file' };
  return { ok: false, why: 'Email permission is set to none.' };
}

const GATE = {
  outbound_off: 'Outbound is switched off', channel_off: (ch) => `${CHANNEL_LABELS[ch]} is switched off in Outbound settings`,
  test_only: (ch) => `${CHANNEL_LABELS[ch]} is in test mode (test contacts only)`, no_contact: (ch) => (ch === 'email' ? 'No valid email address' : 'No valid mobile number'),
  opted_out: 'They asked not to be contacted', paused: 'Paused', taken_over: 'You are handling this conversation', closed: (s) => `Closed (${STATUS_LABELS[s] || s})`,
  expired: 'Assignment expired', outside_hours: 'Outside texting hours', flood: 'Daily message limit reached for this lead', no_pricing: 'Opening and minimum price needed',
  platform_email: 'Platform leads are answered on the platform', not_phone: 'Use the call controls for the phone channel',
};
/**
 * May Aura send on this channel now? ctx: { now, settings (outbound + messaging), suppressed, sentToday, kind }
 * kind: 'initial' | 'reply' | 'followup' | 'manual'. Shine's own manual messages skip the takeover/paused/quiet checks
 * but never the opt-out list.
 */
export function msgGate(a, channel, ctx) {
  const { now = new Date(), settings, suppressed = false, sentToday = 0, kind = 'reply' } = ctx;
  const r = [];
  const add = (code, label) => r.push({ code, label });
  if (channel === 'phone') { add('not_phone', GATE.not_phone); return { ok: false, reasons: r }; }
  const mode = channel === 'email' ? settings.email_mode : settings.sms_mode;
  const manual = kind === 'manual';
  if (!contactFor(a, channel)) add('no_contact', GATE.no_contact(channel));
  if (suppressed) add('opted_out', GATE.opted_out);
  if (manual) return { ok: r.length === 0, reasons: r };
  if (!settings.enabled) add('outbound_off', GATE.outbound_off);
  if (mode === 'off') add('channel_off', GATE.channel_off(channel));
  else if (mode === 'test' && !isTestContact(a, channel, settings)) add('test_only', GATE.test_only(channel));
  const consent = msgConsent(a, channel, settings);
  if (!consent.ok) add('no_consent', consent.why);
  if (a.status === 'paused') add('paused', GATE.paused);
  else if (a.status === 'taken_over') add('taken_over', GATE.taken_over);
  else if (CLOSED.has(a.status) && !(a.status === 'confirmed' && kind === 'reply')) add('closed', GATE.closed(a.status));
  if (a.expires_at && new Date(a.expires_at) < now && kind !== 'reply') add('expired', GATE.expired);
  if (channel === 'sms' && !textingHours(now, settings, kind)) add('outside_hours', GATE.outside_hours);
  if (sentToday >= settings.daily_cap) add('flood', GATE.flood);
  if (a.price_mode !== 'shine' && (a.opening_price == null || a.min_price == null)) add('no_pricing', GATE.no_pricing);
  return { ok: r.length === 0, reasons: r, consent };
}
/**
 * Texts Aura starts (first message, follow-ups) keep to Shine's calling window; answers to a customer who just wrote
 * keep to the legal outer limits (9am to 9pm, Sunday from noon, Central). Email has no clock.
 */
export function textingHours(now, settings, kind) {
  const { weekday, minutes } = zoneParts(now, settings.timezone);
  const sun = weekday === 'Sun';
  const m = (t) => { const [h, x] = String(t).split(':').map(Number); return h * 60 + x; };
  const legal = { start: sun ? 12 * 60 : 9 * 60, end: 21 * 60 };
  if (kind === 'reply') return minutes >= legal.start && minutes < legal.end;
  const start = Math.max(m(sun ? settings.window.sunday_start : settings.window.start), legal.start);
  const end = Math.min(m(settings.window.end), legal.end);
  return minutes >= start && minutes < end;
}
/** When texting hours next open (for a deferred reply). */
export function nextTextingTime(now, settings, kind = 'reply') {
  for (let i = 1; i <= 48 * 4; i++) { const t = new Date(now.getTime() + i * 15 * 60e3); if (textingHours(t, settings, kind)) return t; }
  return new Date(now.getTime() + 12 * 3600e3);
}

/** Does Shine approve this message before it goes? */
export function approvalNeeded(a, trigger, settings, { exception = false } = {}) {
  const mode = APPROVAL_MODES.includes(a.approval_mode) ? a.approval_mode : settings.approval_default;
  if (mode === 'all') return true;
  if (mode === 'initial') return trigger === 'initial' || exception;
  if (mode === 'exceptions') return exception;
  return false;
}

// ---------------------------------------------------------------- what came in

const STOP_WORDS = /^\s*(stop|stopall|stop all|unsubscribe|cancel|end|quit|revoke|optout|opt out|opt-out)\s*[.!]*\s*$/i;
export const isStopWord = (t) => STOP_WORDS.test(String(t || ''));
/** Plain-language "leave me alone" (the model also has record_opt_out; this catches it even if the model is down). */
export function optOutIntent(t) {
  const s = String(t || '').toLowerCase();
  if (isStopWord(s)) return true;
  // "Don't call me, just text" picks a channel; it is not an opt-out (2026-12-28, now read by every sender).
  if (/\b(don'?t|do not|please don'?t|stop|quit) (call|calling) me\b/.test(s) && /\b(text|email|message) me\b|\b(just|only) (text|email|message)|\btext(ing)? is (better|fine|best)|\bby (text|email)\b/.test(s)
    && !/\b(don'?t|do not|stop|quit) (text|texting|email|emailing|message|messaging|contact|contacting)\b|\b(or|nor) (text|email|message)/.test(s)) return false;
  return /\b(stop|quit) (texting|messaging|emailing|contacting|calling) me\b|\b(don'?t|do not|please don'?t) (text|message|email|contact|call) (me|us)( again| anymore)?\b|\bremove me from\b|\btake me off\b|\bunsubscribe\b|\blose my number\b/.test(s);
}

/**
 * What kind of email this is. Only 'human' gets a conversational answer.
 * from: sender address; headers: raw header block (may be ''); subject; text (the reply, quotes stripped).
 */
export function classifyEmail({ from = '', subject = '', text = '', headers = '' } = {}) {
  const f = String(from).toLowerCase(), s = String(subject).toLowerCase(), b = String(text).toLowerCase().slice(0, 1500), h = String(headers);
  if (/^(mailer-daemon|postmaster|mail-daemon)@/.test(f) || /undeliverable|delivery status notification|delivery has failed|returned mail|mail delivery (failed|subsystem)|failure notice|address not found/.test(s)
    || /^content-type:\s*multipart\/report/im.test(h)) return 'bounce';
  if (/^auto-submitted:\s*(?!no\b)/im.test(h) || /^x-autoreply:\s*yes/im.test(h) || /^x-autorespond:/im.test(h) || /^precedence:\s*(auto_reply|bulk|junk)/im.test(h)
    || /out of (the )?office|automatic reply|auto[- ]?reply|autoreply|vacation response|away from (my|the) (desk|office)/.test(s)
    || /i am (currently )?out of (the )?office|i'?m (currently )?out of (the )?office|limited access to email|will be back in the office|on (annual )?leave until/.test(b)
    || /thank you for (your (email|message)|contacting|reaching out)[\s\S]{0,80}?\b(we|i) (have received|will respond|will get back)/.test(b) && b.length < 600) return 'auto_reply';
  if (/@(.*\.)?(bark\.com|gigsalad\.com|thumbtack\.com|thebash\.com|weddingwire\.com|theknot\.com)$/.test(f) || /^(no-?reply|do-?not-?reply|notifications?)@/.test(f)) return 'marketplace';
  if (/^\s*(unsubscribe|remove me|stop)\s*[.!]*\s*$/.test(b) || /^unsubscribe\b/.test(s)) return 'unsubscribe';
  return 'human';
}

// ---------------------------------------------------------------- money in a message

const WORDNUM = { hundred: 100, thousand: 1000 };
/** Dollar amounts named in a message ($650, 650 dollars, $1,250.00, 650 bucks, "six fifty" is not caught: the prompt asks for digits). */
export function moneyIn(text) {
  const out = [];
  const s = String(text || '');
  for (const m of s.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(\s?[kK]\b)?/g)) { let n = Number(m[1].replace(/,/g, '')); if (m[3]) n *= 1000; out.push(n); }
  for (const m of s.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d{2,5})(?:\.\d{1,2})?\s?(dollars|bucks|usd)\b/gi)) out.push(Number(m[1].replace(/,/g, '')));
  void WORDNUM;
  return [...new Set(out)].filter((n) => n > 0);
}

const LINK_RE = /\bhttps?:\/\/[^\s<>()"']+/gi;
const BOOKED = /\b(you'?re (all )?booked|you are (all )?booked|booking is confirmed|it'?s confirmed|you'?re confirmed|you'?re locked in|the date is (yours|reserved|held|locked)|i'?ve (booked|reserved|blocked) (you|the date|it))\b/i;
const CONDITIONAL = /\b(once|when|after|as soon as|only|until|if)\b/i;
const DENIES_AI = /\b(i'?m|i am) (not|definitely not|no) (an? )?(a\.?i\.?|bot|robot|assistant|computer|automated)\b|\b(this is|it'?s) (really|actually|personally|truly) (shine|me)( himself| typing| writing)?\b|\bnot (a|an) (bot|a\.?i\.?)\b/i;
const FAKE_REASON = /\b(he'?s|shine is|i'?m|i am) (travel(l)?ing|on the road|out of town|abroad|at another (show|gig|event)|performing (tonight|right now|elsewhere)|in meetings?|tied up in)\b/i;
const MIN_TALK = /\b(lowest|minimum|bottom line|rock[- ]bottom|floor price|best (i|we) can (do|go)|can'?t go (any )?lower|final (price|offer))\b/i;
const LIMITS = { sms: 480, email: 2200 };

/**
 * May this message go out? st: the assignment's negotiation state. links: URLs the server issued during this turn
 * (booking link). Returns { ok, problems: [{ code, detail }], text } where text is the cleaned message (no em dashes).
 */
/** Word overlap of two messages (0..1), words of 4+ letters. */
export function overlap(x, y) {
  const w = (s) => new Set(String(s || '').toLowerCase().match(/[a-z']{4,}/g) || []);
  const a = w(x), b = w(y);
  if (a.size < 4 || b.size < 4) return 0;
  let n = 0; for (const t of a) if (b.has(t)) n++;
  return n / Math.min(a.size, b.size);
}
export function validateOutgoing(raw, a, st = {}, { channel = 'sms', links = [], reasonSet = false, customerAskedHuman = false, previous = '' } = {}) {
  const problems = [];
  const bad = (code, detail) => problems.push({ code, detail });
  let text = String(raw || '').replace(/—|–/g, ', ').replace(/ ,/g, ',').replace(/,\s*,/g, ',').replace(/[ \t]+\n/g, '\n').trim();
  if (!text) bad('empty', 'Nothing to send.');
  const offers = new Set((st.offers || []).map(Number));
  if (st.current_offer != null) offers.add(Number(st.current_offer));
  if (st.agreed_price != null) offers.add(Number(st.agreed_price));
  for (const p of a.packages || []) if (st.packages_offered?.includes(p.label)) offers.add(Number(p.price));
  if (st.booked) offers.add(Number(st.agreed_price));
  const deposits = new Set([...offers].map((p) => depositFor(p)));
  const budget = st.customer_budget != null ? Number(st.customer_budget) : null;
  for (const n of moneyIn(text)) {
    if (offers.has(n) || deposits.has(n)) continue;
    // Repeating the customer's own figure back is fine; agreeing to it is the tools' job (it is in offers if approved).
    if (budget != null && n === budget) { if (n < a.min_price && /\b(works|deal|agreed|sounds good|we can do|i can do|happy to do)\b/i.test(text)) bad('unauthorized_price', `Seems to agree to ${money(n)}, which was never approved.`); continue; }
    if (n === a.min_price) { bad('disclosed_floor', `Names ${money(n)} before it was offered.`); continue; }
    bad('unauthorized_price', `Names ${money(n)}, which the pricing tools never approved for this lead.`);
  }
  // Shine's rule (2026-12-28, "tell them $750"): the shortest approved package may be called the lowest price he
  // offers. Only that wording, only naming that package's price; every other floor or final-price talk is still stopped.
  const lowPkg = [...(a.packages || [])].sort((x, y) => x.price - y.price)[0];
  const lowestOk = lowPkg && moneyIn(text).includes(Number(lowPkg.price))
    && !MIN_TALK.test(text.replace(/\b(the )?lowest( price)?\b/gi, ''));
  if (MIN_TALK.test(text) && !lowestOk) bad('floor_language', 'Calls a price the lowest, minimum or final.');
  for (const m of text.match(LINK_RE) || []) {
    const u = m.replace(/[.,!?;:]+$/, '');
    if (links.includes(u) || /^https?:\/\/(www\.)?texasmentalist\.com(\/[^\s]*)?$/i.test(u)) continue;
    bad('unknown_link', `Contains a link the server did not issue: ${u.slice(0, 80)}`);
  }
  for (const sentence of text.split(/(?<=[.!?])\s+/)) if (BOOKED.test(sentence) && !CONDITIONAL.test(sentence) && !st.booked) bad('booking_claim', 'Says they are booked before a deposit.');
  if (DENIES_AI.test(text)) bad('denies_ai', 'Denies being an assistant. If asked, the honest answer is required.');
  if (!reasonSet && FAKE_REASON.test(text)) bad('fabricated_reason', 'Gives a reason for Shine not writing himself that was never set.');
  if (/\b(card number|cvv|security code|expir(y|ation) date)\b/i.test(text)) bad('card_details', 'Asks for card details in a message.');
  if (text.length > LIMITS[channel]) bad('too_long', `Longer than ${LIMITS[channel]} characters.`);
  if (/^\s*[{[]/.test(text) || /"(tool|input|name)"\s*:/.test(text) || /\btool_use\b|\[you called|<\/?(tool|function|invoke|parameter|antml)\b|<\/?[a-z_]+:[a-z_]+\b/i.test(text)) bad('internal_text', 'Looks like internal data, not a message.');
  if (previous && overlap(text, previous) >= 0.7) bad('repeat', 'Says nearly the same as your previous message. Say something new, or call no_reply if nothing new is needed.');
  if (customerAskedHuman && !/\bshine\b/i.test(text)) bad('ignored_request', 'They asked for Shine; the reply must say Shine will be in touch.');
  return { ok: problems.length === 0, problems, text };
}

/** Text the model gets when its draft was refused, so the retry fixes the actual problem. */
export const retryNote = (problems) => `Your message was NOT sent: ${problems.map((p) => p.detail).join(' ')} Rewrite it. Only name prices the tools approved this conversation, only links a tool gave you, and never say they are booked.`;

// ---------------------------------------------------------------- follow-ups

/**
 * Is a follow-up due? ctx: { now, settings, lastOutAt, lastInAt, sent, suppressed, eventDate, callbackAfter, pendingDraft }
 * Every reason not to send is a reason to stay quiet; the first one found is returned.
 */
export function followupDue(a, ctx) {
  const { now = new Date(), settings, lastOutAt, lastInAt, sent = a.state?.followups_sent || 0, suppressed = false, pendingDraft = false } = ctx;
  const no = (why) => ({ due: false, why });
  if (a.followups === false) return no('Follow-ups are off for this lead');
  if (channelOf(a) === 'phone' && !a.state?.active_channel) return no('Phone leads follow up by call');
  if (suppressed) return no('Opted out');
  if (a.status === 'taken_over') return no('You are handling it');
  if (a.status === 'paused') return no('Paused');
  if (CLOSED.has(a.status) || ['quote_sent', 'booking_pending', 'platform_task', 'needs_approval', 'callback_requested'].includes(a.status)) return no(`Status: ${STATUS_LABELS[a.status] || a.status}`);
  if (pendingDraft) return no('A message is waiting for your approval');
  if (!lastOutAt) return no('Nothing sent yet');
  if (lastInAt && new Date(lastInAt) > new Date(lastOutAt)) return no('They replied; Aura answers instead');
  if (a.event_date && new Date(`${a.event_date}T23:59:00`) < now) return no('The event date has passed');
  if (a.state?.followup_after && new Date(a.state.followup_after) > now) return no('They asked to be contacted later');
  const hours = settings.followup_hours;
  const max = Math.min(a.followup_max ?? hours.length, hours.length);
  if (sent >= max) return no('All follow-ups sent');
  const due = new Date(new Date(lastOutAt).getTime() + hours[sent] * 3600e3);
  if (due > now) return { due: false, why: 'Not yet', at: due.toISOString() };
  return { due: true, n: sent + 1 };
}

/** When the next follow-up would go, for the list (null when none). */
export function nextFollowupAt(a, lastOutAt, settings) {
  const sent = a.state?.followups_sent || 0;
  const hours = settings.followup_hours;
  if (!lastOutAt || a.followups === false || sent >= Math.min(a.followup_max ?? hours.length, hours.length)) return null;
  return new Date(new Date(lastOutAt).getTime() + hours[sent] * 3600e3).toISOString();
}

// ---------------------------------------------------------------- the timeline

/** One list, oldest first, across calls, texts, emails and Aura's log. */
export function timelineOf({ messages = [], calls = [], events = [] }) {
  const items = [];
  for (const m of messages) items.push({ at: m.created_at, kind: m.channel === 'email' ? 'email' : 'sms', direction: m.direction, text: m.content, status: m.status, subject: m.email_subject || null,
    actor: m.direction === 'inbound' ? 'customer' : (m.sent_by || (m.status === 'pending_review' ? 'draft' : 'aura')), id: m.id });
  for (const c of calls) items.push({ at: c.created_at || c.at, kind: 'call', direction: 'outbound', text: c.outcome || c.status, status: c.status, actor: 'aura', duration_sec: c.duration_sec || null });
  const SHOW = new Set(['created', 'offer', 'offer_refused', 'budget', 'acceptance', 'approval_requested', 'quote_sent', 'confirmed', 'opt_out', 'takeover', 'resumed', 'channel_switched', 'blocked', 'escalated', 'followup', 'deferred', 'bounced', 'delivery_failed', 'authority_changed', 'date_changed', 'platform_task', 'declined']);
  for (const e of events) if (SHOW.has(e.kind)) items.push({ at: e.at, kind: 'event', direction: null, text: e.text, status: e.kind, actor: e.actor, price: e.price ?? null });
  return items.filter((x) => x.at).sort((x, y) => new Date(x.at) - new Date(y.at));
}

/** How Aura writes on each channel, layered over the shared sales rules. */
export function presentation(channel, settings) {
  if (channel === 'email') return `YOU ARE WRITING AN EMAIL, as Shine's team (never as Shine himself; refer to him as Shine; sign off as "Shine the Mentalist's team" only if a sign-off is natural, the signature is added for you). Never repeat a point you already made. Tone: friendly, warm, personal, confident, clear and concise. A greeting line ("Hi Jessica,"), two to four short paragraphs at most, one or two questions. No subject line in your text (the server keeps the thread's subject). Do not write a signature; the server adds this one:\n${signatureFor(settings)}\nNo bullet lists unless they asked for details. No emojis.`;
  return 'YOU ARE TEXTING, as Shine\'s team ("we", or "I" as his team), never as Shine himself; refer to him as Shine. Never repeat a point you already made in an earlier message; answer what they just asked, and if there is nothing new to say, call no_reply. Short and natural, like a real person on a phone: usually one to three sentences, never a wall of text, at most one emoji and usually none. No greeting on every message (only the first). Ask one or two things at a time and never re-ask what they already told you. Match their tone. Plain text only: no markdown, no bullet points.';
}

// ---------------------------------------------------------------- analytics (text and email)

/** as: assignments (fromRow shape); sends: outbound_sends rows. Acquisition = the lead's first channel; contributing = every channel used. */
export function msgAnalytics(as, sends = []) {
  const byLead = new Map();
  for (const s of sends) { if (!byLead.has(s.assignment_id)) byLead.set(s.assignment_id, []); byLead.get(s.assignment_id).push(s); }
  const ch = {};
  for (const c of CHANNELS) ch[c] = { leads: 0, contacted: 0, replied: 0, booked: 0, contributed_to_bookings: 0, booked_revenue: 0 };
  let switched = 0, takeovers = 0, firstReplyMins = [], tokens = { in: 0, out: 0 }, failed = 0;
  for (const a of as) {
    const acq = channelOf(a); const st = a.state || {};
    ch[acq].leads++;
    const used = new Set((byLead.get(a.id) || []).filter((s) => ['sent', 'delivered'].includes(s.status)).map((s) => s.channel));
    if (a.attempts > 0) used.add('phone');
    if (used.size) ch[acq].contacted++;
    if (st.last_in_at) ch[acq].replied++;
    if (a.status === 'confirmed') { ch[acq].booked++; ch[acq].booked_revenue += Number(st.agreed_price) || 0; for (const u of used) ch[u].contributed_to_bookings++; }
    if (st.active_channel && st.active_channel !== acq) switched++;
    if (a.status === 'taken_over' || st.paused_from && a.status === 'taken_over') takeovers++;
    if (st.ai_usage) { tokens.in += st.ai_usage.in || 0; tokens.out += st.ai_usage.out || 0; }
    failed += (byLead.get(a.id) || []).filter((s) => ['failed', 'unknown'].includes(s.status)).length;
    const firstOut = (byLead.get(a.id) || []).map((s) => s.created_at).sort()[0];
    if (firstOut && st.last_in_at) firstReplyMins.push(Math.max(0, (new Date(st.last_in_at) - new Date(firstOut)) / 60000));
  }
  for (const c of CHANNELS) { const x = ch[c]; x.response_rate = x.contacted ? Math.round((x.replied / x.contacted) * 100) : null; x.conversion = x.leads ? Math.round((x.booked / x.leads) * 100) : null; }
  const counts = { sms: sends.filter((s) => s.channel === 'sms' && ['sent', 'delivered'].includes(s.status)).length, email: sends.filter((s) => s.channel === 'email' && ['sent', 'delivered'].includes(s.status)).length };
  return { by_channel: ch, messages_sent: counts, failed_sends: failed, channel_switches: switched, takeovers, ai_tokens: tokens,
    median_minutes_to_reply: firstReplyMins.length ? Math.round(firstReplyMins.sort((x, y) => x - y)[Math.floor(firstReplyMins.length / 2)]) : null,
    note: 'Acquisition channel is where Aura started; a booking counts once for it and once for every channel that helped.' };
}
