// Is Shine free on a date? (2026-12-24, Shine: "check my booking app for any events I already have on the same
// day, then hold. If I am free then book. Aura should also check if I am traveling ... let the family calendar be
// primary.")
//
//   away  - the family calendar has a travel / away / not-available entry covering the date (a range like
//           "Jan 12 - Jan 15 Chicago trip" counts for every day in it). Not bookable.
//   hold  - anything else is on that day: a booking in the app (not cancelled or lost), or ANY other line in the
//           family calendar (a gig, a family birthday, an anniversary, a date he cannot do). Shine decides; the
//           caller is told he may have something and he will check and confirm. (Shine, 2026-12-24: "I will add
//           birthdays of my family members, anniversaries and other dates I cannot do a show to the family calendar.
//           So whenever Aura sees something on that day, tell the lead ... Shine may have something on his calendar.")
//   free  - nothing on that day.
//
// The family calendar is the plain-text family_note row (family.html). Its parsing is a COPY of the rules in
// lib/family-note.js (dated lines, "Mon D - Mon D" ranges, year anchored to today, away words, gig words).
// KEEP IN STEP with that file, the same way lib/family-note-server.js does.

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};
const EVENT_RE = /^\s*([A-Za-z]{3,9})\s*(\d{1,2})(?:st|nd|rd|th)?\s*[-–:,]?\s*(.*)$/;
const MONTH_RE_SRC = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const RANGE_RE = new RegExp(
  '^\\s*(' + MONTH_RE_SRC + ')\\s*(\\d{1,2})(?:st|nd|rd|th)?' +
  '\\s*(?:-|–|—|\\bto\\b|\\bthrough\\b|\\bthru\\b|\\buntil\\b|\\btill\\b)\\s*' +
  '(?:(' + MONTH_RE_SRC + ')\\s*)?(\\d{1,2})(?:st|nd|rd|th)?' +
  '\\s*[-–:,]?\\s*(.*)$', 'i');
const GRACE_PAST_DAYS = 90;
const AWAY_WORDS = ['trip', 'travel', 'travelling', 'traveling', 'vacation', 'holiday', 'holidays', 'away', 'abroad',
  'overseas', 'unavailable', 'blocked', 'ooo', 'na'];
const AWAY_PHRASES = ['out of town', 'out-of-town', 'not available', 'day off', 'off day', 'on leave', 'time off'];
const GIG_WORDS = ['magic', 'show', 'gig', 'performance'];

const pad = (n) => String(n).padStart(2, '0');

export function isAway(title) {
  const t = String(title || '').toLowerCase();
  if (AWAY_PHRASES.some((p) => t.includes(p))) return true;
  return AWAY_WORDS.some((w) => new RegExp(`\\b${w}\\b`).test(t));
}
const isGig = (title) => GIG_WORDS.some((w) => String(title || '').toLowerCase().includes(w));

// Same rules as FamilyNote.parseEvents: one entry per dated line, with its start and end date.
export function parseEvents(text, today = new Date()) {
  const baseYear = today.getFullYear();
  const todayMid = new Date(baseYear, today.getMonth(), today.getDate());
  const validOn = (y, mo, d) => { const dt = new Date(y, mo - 1, d); return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d; };
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const r = RANGE_RE.exec(line);
    const m = r || EVENT_RE.exec(line);
    if (!m) continue;
    const month = MONTHS[m[1].toLowerCase()];
    if (!month) continue;
    const day = parseInt(m[2], 10);
    const endMonth = r ? (r[3] ? MONTHS[r[3].toLowerCase()] : month) : null;
    const endDay = r ? parseInt(r[4], 10) : null;
    const title = (r ? r[5] : m[3]).trim();
    if (r && !endMonth) continue;
    let year = baseYear;
    if (!validOn(year, month, day)) { if (validOn(year + 1, month, day)) year += 1; else continue; }
    const daysOut = Math.round((new Date(year, month - 1, day) - todayMid) / 86400000);
    if (daysOut < -GRACE_PAST_DAYS && validOn(year + 1, month, day)) year += 1;
    const start = `${year}-${pad(month)}-${pad(day)}`;
    let end = start;
    if (r) {
      let ey = year;
      if (endMonth * 100 + endDay < month * 100 + day) ey += 1;
      if (validOn(ey, endMonth, endDay)) end = `${ey}-${pad(endMonth)}-${pad(endDay)}`;
    }
    // A span longer than 120 days is a typo, not a trip (FamilyNote.MAX_SPAN_DAYS).
    if ((Date.parse(end) - Date.parse(start)) / 86400000 > 120) end = start;
    out.push({ start, end, title, raw: line });
  }
  return out;
}

/** What the family calendar text says about one date. */
export function familyDay(text, dateISO, today = new Date()) {
  const hits = parseEvents(text, today).filter((e) => e.start <= dateISO && dateISO <= e.end);
  return {
    away: hits.filter((e) => isAway(e.title)).map((e) => e.raw),
    gigs: hits.filter((e) => !isAway(e.title) && isGig(e.title)).map((e) => e.raw),
    other: hits.filter((e) => !isAway(e.title) && !isGig(e.title)).map((e) => e.raw),
  };
}

/** The decision. bookings: rows for that date from the bookings table. */
export function decide({ familyText, bookings = [], dateISO, today = new Date() }) {
  const fam = familyDay(familyText, dateISO, today);
  const live = (bookings || []).filter((b) => !['cancelled', 'lost'].includes(String(b.status || '').toLowerCase()));
  const booked = live.map((b) => [b.client_name, b.event_type, b.event_time || b.start_time].filter(Boolean).join(', ') || 'a booking');
  if (fam.away.length) return { status: 'away', reasons: fam.away, notes: [...booked, ...fam.gigs, ...fam.other] };
  if (live.length || fam.gigs.length || fam.other.length) return { status: 'hold', reasons: [...booked, ...fam.gigs, ...fam.other], notes: [] };
  return { status: 'free', reasons: [], notes: [] };
}

/** Reads both sources. sb(path) is the caller's Supabase GET helper (returns rows or null). */
export async function checkDate(sb, dateISO) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO || '') || isNaN(Date.parse(dateISO))) return { status: 'unknown', reasons: ['no valid date'], notes: [] };
  const [note, bookings] = await Promise.all([
    sb('family_note?id=eq.1&select=content'),
    sb(`bookings?event_date=eq.${dateISO}&select=client_name,event_type,status`),
  ]);
  if (!Array.isArray(note) || !Array.isArray(bookings)) return { status: 'unknown', reasons: ['calendar could not be read'], notes: [] };
  return decide({ familyText: note[0]?.content || '', bookings, dateISO });
}
