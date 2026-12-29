// Aura 2.0 policy: the ONE place for packages, prices, deposits and booking rules (2026-12-25).
//
// Everything that decides money or a booking reads from here: the Retell prompt is generated from it
// (scripts/retell-line-agent.mjs), the voice server enforces it (api/voice.js), quotes are priced from it
// (lib/quotes.js) and checkout amounts come only from a stored quote (api/stripe.js). The prompt can
// describe the rules, but the server is what holds them: a caller talking the model into a lower price
// still gets the price below.
//
// Change a number here, run the tests, deploy, and rerun the agent script so Aura says the same thing.

export const POLICY_VERSION = '2.0.0';

/** Packages Aura may quote. `auto` = Aura may send a fixed-price booking link for it on her own. */
export const PACKAGES = {
  deluxe: {
    key: 'deluxe', page: 'deluxe', name: 'Deluxe', minutes: 45, price: 1000, auto: true,
    summary: 'a 45-minute interactive show combining incredible mind reading, visual magic, humor and surprising moments, where the whole group gets involved',
  },
  deluxe30: {
    key: 'deluxe30', page: 'deluxe', name: 'Deluxe (30 minutes)', minutes: 30, price: 750, auto: true,
    budgetOnly: true,   // never advertised; only offered for a genuine budget concern
    summary: 'a shorter 30-minute version of the Deluxe show',
  },
  signature: {
    key: 'signature', page: 'signature', name: 'Signature experience', minutes: 60, price: 1500, auto: true, flagship: true,
    summary: 'a full-hour interactive experience that builds to a grand finale that makes the guest of honor the star, ending in a magical moment set to a song written just for them',
  },
  premium: {
    key: 'premium', page: 'premium', name: 'Premium', minutes: 60, priceMin: 2000, priceMax: 2500, auto: false,
    summary: 'a customized, Las Vegas style production with additional personalized effects for the guest of honor',
  },
};

/** Corporate pricing Shine sets himself (his floor and usual anchor). Aura never quotes these; drafters and coaches use them. */
export const CORPORATE = { floor: 2500, anchor: 3500 };

const usd = (n) => `$${Number(n).toLocaleString('en-US')}`;
/**
 * One price brief for every writer that is not Aura's own engine (reply drafts, research, call prep), so no prompt
 * carries its own figures (2026-12-28 audit: one drafter still said "minimum $350").
 */
export const PRICE_BRIEF = `Prices (one source for every writer): private parties in the Austin area are ${PACKAGES.deluxe.name}, ${PACKAGES.deluxe.minutes} minutes, ${usd(PACKAGES.deluxe.price)}, and ${PACKAGES.signature.name}, ${PACKAGES.signature.minutes} minutes, ${usd(PACKAGES.signature.price)}. The shortest show, ${PACKAGES.deluxe30.minutes} minutes for ${usd(PACKAGES.deluxe30.price)}, is offered only when a budget is below those, and it is the lowest price Shine offers; never offer to ask him for less. ${PACKAGES.premium.name} (customised, ${PACKAGES.premium.minutes} minutes) is ${usd(PACKAGES.premium.priceMin)} to ${usd(PACKAGES.premium.priceMax)}. Corporate events, weddings and out-of-town events: Shine prices them himself; his corporate floor is ${usd(CORPORATE.floor)} and his usual corporate anchor ${usd(CORPORATE.anchor)}. Never state a figure that is not here.`;

/** The indicative range Aura may give an eligible private caller before details are known. */
export const PRIVATE_RANGE = { min: 1000, max: 2500 };

export const DEPOSIT_PCT = 50;

/** Event types Aura may quote and book on her own (birthday, bachelorette, bachelor parties paid by a person). */
export const AUTO_EVENT = /\b(birthday|bday|bachelorette|bachelor|hen party|stag)\b/i;
/** Never auto: these always go to Shine, whatever the caller says. */
export const SHINE_ONLY_EVENT = /\b(wedding|reception|anniversary|reunion|corporate|company|office|conference|offsite|gala|fundraiser|school|church|charity|strolling)\b/i;

/** Service area: Aura may send a link only for these places. Elsewhere, travel needs Shine. Conservative list. */
export const SERVICE_AREA = [
  'austin', 'round rock', 'cedar park', 'leander', 'georgetown', 'pflugerville', 'hutto', 'lakeway', 'bee cave',
  'west lake hills', 'westlake', 'dripping springs', 'driftwood', 'buda', 'kyle', 'manor', 'del valle', 'liberty hill',
  'spicewood', 'jonestown', 'lago vista', 'steiner ranch', 'barton creek', 'tarrytown', 'mueller', 'domain',
  'downtown', 'south congress', 'east austin', 'north austin', 'south austin', 'circle c', 'sunset valley',
];

/** Timing used for time-aware availability. Used only when BOTH bookings have a start time. */
export const TIMING = { setupMinutes: 45, teardownMinutes: 30, travelBufferMinutes: 60, defaultShowMinutes: 60 };

/** Quotes and holds. */
export const QUOTE_TTL_HOURS = 168;         // a booking link stays valid 7 days (the 72h nudge must still work)
export const CHECKOUT_HOLD_MINUTES = 35;    // a date is held this long once checkout starts (Stripe needs at least 30)

/** Call handling. */
export const LINE_MODES = ['available', 'busy', 'dnd'];
// 2026-12-29 (customer-first inbound): Aura-first ("busy": Aura answers at once) is the default when no mode is saved.
// A mode Shine picked in the app always wins; available and dnd are unchanged.
export const DEFAULT_LINE = { mode: 'busy', ringSeconds: 15 };

/**
 * Inbound conversation style (2026-12-29). customer_first: Aura offers a personal callback from Shine first and helps
 * or sells only when the caller wants that (prompt 3.x). sales: the 2.2.0 flow, kept for rollback and comparison.
 * The style is chosen when the Retell agent is published (scripts/retell-line-agent.mjs --style=sales); the server
 * sends the greeting for both styles and the published agent picks its own, so the two can never disagree.
 */
export const INBOUND_STYLES = ['customer_first', 'sales'];
export const DEFAULT_INBOUND_STYLE = 'customer_first';

/** What a caller chose about talking to Aura (stored per call; never a sales signal by itself). */
export const INTERACTION_PREFS = ['personal_callback', 'details_for_callback', 'ai_information', 'ai_booking', 'undecided', 'unknown'];

/** Follow-up for an unpaid booking link. Times are hours after the link was sent. */
export const FOLLOWUP = {
  linkSteps: [24, 72],          // two nudges, then stop
  maxPerQuote: 2,
  businessHours: { start: 9, end: 20, tz: 'America/Chicago' },   // never text outside 9am to 8pm Austin time
};

/** Callback windows Aura may offer. Empty = she only takes a request and never names a time. */
export const CALLBACK_WINDOWS = [];          // e.g. [{ day: 'weekday', start: '10:00', end: '12:00' }]

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────

export function depositFor(price) { return Math.round(price * DEPOSIT_PCT / 100); }

export function eventEligible(eventType) {
  const t = String(eventType || '');
  return AUTO_EVENT.test(t) && !SHINE_ONLY_EVENT.test(t);
}

/**
 * Out of town (Shine 2026-12-25): anywhere outside the Austin area is fine for a package above TRAVEL_MIN_PRICE
 * (Signature or Premium). Travel expenses MAY apply (Shine 2026-12-27): Aura says so and that Shine confirms; she never
 * calculates, promises or waives them. No booking link goes out for these; Shine confirms the total and sends it.
 */
export const TRAVEL_MIN_PRICE = 1000;   // strictly above: Deluxe ($1,000) and the short Deluxe are Austin only
const NAMED_ELSEWHERE = ['dallas', 'houston', 'san antonio', 'el paso', 'fort worth', 'waco', 'corpus christi'];

/** A named place that is not in the Austin area (returns the place, or null when unknown or Austin). */
export function outOfTown(place) {
  const p = String(place || '').trim().toLowerCase();
  if (!p) return null;
  if (NAMED_ELSEWHERE.some((c) => p.includes(c))) return place;
  return SERVICE_AREA.some((a) => p.includes(a)) ? null : place;
}
export function inServiceArea(place) {
  const p = String(place || '').toLowerCase();
  if (!p.trim() || NAMED_ELSEWHERE.some((c) => p.includes(c))) return false;   // "downtown Dallas" is not downtown Austin
  return SERVICE_AREA.some((a) => p.includes(a));
}
/** Packages that may be taken (for Shine to confirm the T&E) out of town. */
export function travelPackageAllowed(key) {
  const p = PACKAGES[String(key || '')];
  return !!p && (p.price || p.priceMin || 0) > TRAVEL_MIN_PRICE;
}

/** The only prices a fixed-price link can carry. Returns the package or null. */
export function autoPackage(key) {
  const p = PACKAGES[String(key || '')];
  return p && p.auto && typeof p.price === 'number' ? p : null;
}

export function money(n) { return `$${Number(n).toLocaleString('en-US')}`; }

/** Austin wall-clock parts for a moment. */
export function austinParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const o = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
  return { day, minutes: (parseInt(o.hour, 10) % 24) * 60 + parseInt(o.minute, 10) };
}
export function inBusinessHours(now = new Date()) {
  const { day, minutes } = austinParts(now);
  // Sunday from noon, the same as Outbound Aura's texting hours (2026-12-28 audit: one set of hours for every sender).
  const start = day === 0 ? Math.max(12, FOLLOWUP.businessHours.start) : FOLLOWUP.businessHours.start;
  return minutes >= start * 60 && minutes < FOLLOWUP.businessHours.end * 60;
}

/**
 * The line mode right now. row: app_settings {line_mode, line_ring_seconds, line_schedule}.
 * line_schedule (optional JSON): [{ "days": [1,2,3,4,5], "from": "09:00", "to": "17:00", "mode": "busy" }] in Austin time;
 * the first matching entry wins, otherwise line_mode. Missing or bad values fall back to DEFAULT_LINE.
 */
export function resolveLineMode(row = {}, now = new Date()) {
  let mode = LINE_MODES.includes(row.line_mode) ? row.line_mode : DEFAULT_LINE.mode;
  const secs = Number(row.line_ring_seconds);
  const ringSeconds = Number.isFinite(secs) && secs >= 5 && secs <= 30 ? Math.round(secs) : DEFAULT_LINE.ringSeconds;
  let sched = row.line_schedule;
  if (typeof sched === 'string') { try { sched = JSON.parse(sched); } catch { sched = null; } }
  if (Array.isArray(sched)) {
    const { day, minutes } = austinParts(now);
    const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null; };
    const hit = sched.find((s) => s && LINE_MODES.includes(s.mode) && (!Array.isArray(s.days) || s.days.includes(day))
      && toMin(s.from) != null && toMin(s.to) != null && minutes >= toMin(s.from) && minutes < toMin(s.to));
    if (hit) mode = hit.mode;
  }
  return { mode, ringSeconds };
}

/** Follow-up texts. Placeholders: {first} {package} {day} {link}. Edit here; no em dashes. */
export const FOLLOWUP_TEMPLATES = {
  link24: 'Hi{first}, Aura here, Shine the Mentalist\'s assistant. Just checking you got the link for the {package} on {day}: {link} Happy to answer any questions.',
  link72: 'Hi{first}, Aura again for Shine the Mentalist. Your {package} link for {day} is still here: {link} If you would rather talk it through with Shine, just reply CALL and he will ring you.',
};
