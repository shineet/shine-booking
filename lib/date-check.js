// Deterministic date and time checks for Aura (2026-12-25, simulated call 8: a caller said "Saturday, March 28, 2027",
// which is a Sunday, and the date went through). Every tool that checks a date or makes a booking link runs this first.
// Nothing here guesses: if what the caller said does not add up, Aura is told exactly what to ask.
//
// All "today" logic is Austin time (America/Chicago, with daylight saving), never the server's UTC clock.

export const TZ = 'America/Chicago';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MAX_AHEAD_DAYS = 730;

const pad = (n) => String(n).padStart(2, '0');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Today's date in Austin, YYYY-MM-DD. */
export function austinToday(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: TZ });
}

/** A real calendar date in YYYY-MM-DD form (rejects 2027-02-30). */
export function isRealDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const toUTC = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fromUTC = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (iso, n) => fromUTC(new Date(toUTC(iso).getTime() + n * 86400e3));
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400e3);

export function weekdayOf(iso) { return DAYS[toUTC(iso).getUTCDay()]; }

/** "Saturday, March 27, 2027" */
export function spokenDate(iso) {
  const d = toUTC(iso);
  return `${cap(DAYS[d.getUTCDay()])}, ${cap(MONTHS[d.getUTCMonth()])} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** The weekday a phrase names, or null ("Saturday the 28th" -> saturday). */
export function weekdayIn(text) {
  const t = String(text || '').toLowerCase();
  return DAYS.find((d) => new RegExp(`\\b${d}s?\\b|\\b${d.slice(0, 3)}\\b`).test(t)) || null;
}

/**
 * A start time. Accepts "19:00", "7:30 pm", "7pm", "noon" (Aura passes digits, not words). Returns { minutes, hhmm } or null.
 */
export function parseTime(t) {
  const s = String(t || '').trim().toLowerCase();
  if (!s) return null;
  if (/^noon$/.test(s)) return { minutes: 720, hhmm: '12:00', hasMeridiem: true };
  if (/^midnight$/.test(s)) return { minutes: 0, hhmm: '00:00', hasMeridiem: true };
  const m = /^(\d{1,2})(?::?(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|am|pm|in the morning|in the evening|at night|tonight)?$/.exec(s);
  if (!m) return null;
  let h = +m[1]; const min = m[2] ? +m[2] : 0; const mer = m[3] || '';
  if (h > 23 || min > 59) return null;
  const pm = /p|evening|night/.test(mer), am = /a|morning/.test(mer) && !pm;
  if (mer && h > 12) return null;                    // "19 pm"
  if (pm && h < 12) h += 12;
  if (am && h === 12) h = 0;
  return { minutes: h * 60 + min, hhmm: `${pad(h)}:${pad(min)}` };
}

/** Whether what the caller SAID about a time is clear about morning or evening. */
function timeSaidIsClear(said) {
  const s = String(said || '').toLowerCase();
  if (!s.trim()) return null;   // not given: nothing to judge
  if (/\b(a\.?m\.?|p\.?m\.?|morning|afternoon|evening|night|tonight|noon|midnight|lunch|dinner|brunch|breakfast)\b/.test(s)) return true;
  if (/\d\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/.test(s)) return true;   // "8pm", "7:30pm" (2026-12-29: no word break between 8 and pm)
  const n = /\b(\d{1,2})(?::\d{2})?\b/.exec(s);
  if (n && (+n[1] >= 13 || +n[1] === 0)) return true;   // 24-hour "19:00"
  return false;
}

/**
 * Turn what a caller said into a date, against Austin's today. Returns { iso, ambiguous, options } or null.
 * Handles: today, tomorrow, this/next/coming <weekday>, bare <weekday>, "<month> <day>[, <year>]", "<day> <month>",
 * "M/D[/YYYY]". A date without a year is the next one that has not passed (December 25 call, "January 5" = next year).
 * "next Saturday" said within the week is genuinely ambiguous (this coming one, or the one after): both are returned.
 */
export function resolveDateSaid(text, now = new Date()) {
  const s = String(text || '').toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const today = austinToday(now);
  if (/\btoday\b|\btonight\b/.test(s)) return { iso: today };
  if (/\bday after tomorrow\b/.test(s)) return { iso: addDays(today, 2) };
  if (/\btomorrow\b/.test(s)) return { iso: addDays(today, 1) };

  const mName = MONTHS.findIndex((m) => new RegExp(`\\b(${m}|${m.slice(0, 3)})\\b`).test(s));
  if (mName >= 0) {
    const yr = /\b(20\d{2})\b/.exec(s);
    const rest = s.replace(/\b20\d{2}\b/, '');
    const dm = /\b(\d{1,2})\b/.exec(rest);
    if (!dm) return null;
    const day = +dm[1];
    return withYear(mName + 1, day, yr ? +yr[1] : null, today);
  }
  const slash = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s);
  if (slash) {
    let y = slash[3] ? +slash[3] : null; if (y && y < 100) y += 2000;
    return withYear(+slash[1], +slash[2], y, today);
  }
  const wd = weekdayIn(s);
  if (wd) {
    const target = DAYS.indexOf(wd);
    const dow = toUTC(today).getUTCDay();
    let ahead = (target - dow + 7) % 7;          // 0 = today
    if (/\bnext\b/.test(s)) {
      // "next Saturday" on a Wednesday: some people mean in 3 days, some in 10. Ask.
      const near = addDays(today, ahead === 0 ? 7 : ahead);
      const far = addDays(near, 7);
      return { iso: null, ambiguous: true, options: [near, far] };
    }
    if (/\bthis\b/.test(s) && !/\bcoming\b/.test(s)) return { iso: addDays(today, ahead) };
    if (/\bcoming\b/.test(s)) return { iso: addDays(today, ahead === 0 ? 7 : ahead) };
    if (ahead > 0) return { iso: addDays(today, ahead) };
    return { iso: null, ambiguous: true, options: [today, addDays(today, 7)] };   // "Saturday", said on a Saturday
  }
  return null;
}

function withYear(month, day, year, today) {
  if (year) { const iso = `${year}-${pad(month)}-${pad(day)}`; return isRealDate(iso) ? { iso } : { iso: null, invalid: true }; }
  const y0 = +today.slice(0, 4);
  for (const y of [y0, y0 + 1]) {
    const iso = `${y}-${pad(month)}-${pad(day)}`;
    if (isRealDate(iso) && iso >= today) return { iso };
  }
  return { iso: null, invalid: true };
}

/**
 * The one gate every date-using tool calls. Returns { ok, date, spoken, problems: [{ code, say }] }.
 * Inputs (all optional except date): date YYYY-MM-DD as Aura understood it; weekday_said and date_said, the caller's
 * own words; start_time as Aura understood it; time_said, the caller's own words.
 */
export function checkEventDate({ date = '', weekday_said = '', date_said = '', start_time = '', time_said = '' } = {}, now = new Date()) {
  const problems = [];
  const today = austinToday(now);
  let iso = String(date || '').trim();
  const fromSaid = date_said ? resolveDateSaid(date_said, now) : null;

  if (!iso && fromSaid?.iso) iso = fromSaid.iso;
  if (fromSaid?.ambiguous) {
    const [a, b] = fromSaid.options;
    problems.push({ code: 'relative_ambiguous', say: `"${date_said}" could mean ${spokenDate(a)} or ${spokenDate(b)}. Ask which one they mean.` });
  }
  if (!iso) {
    if (!problems.length) problems.push({ code: 'no_date', say: 'Ask for the date of the party.' });
    return { ok: false, date: null, spoken: null, problems };
  }
  if (!isRealDate(iso)) {
    problems.push({ code: 'invalid_date', say: `That is not a real date (${iso}). Ask them for the date again.` });
    return { ok: false, date: null, spoken: null, problems };
  }
  // What the caller said vs what Aura understood (only when the caller's words name a specific day).
  if (fromSaid?.iso && fromSaid.iso !== iso && !fromSaid.ambiguous) {
    problems.push({ code: 'date_mismatch', say: `They said "${date_said}", which is ${spokenDate(fromSaid.iso)}, not ${spokenDate(iso)}. Confirm the date with them.` });
  }
  const saidDay = (weekday_said && weekdayIn(weekday_said)) || weekdayIn(date_said);
  if (saidDay && saidDay !== weekdayOf(iso)) {
    const target = DAYS.indexOf(saidDay);
    const dow = toUTC(iso).getUTCDay();
    const before = addDays(iso, -((dow - target + 7) % 7 || 7));
    const after = addDays(iso, (target - dow + 7) % 7 || 7);
    problems.push({ code: 'weekday_mismatch',
      say: `${cap(MONTHS[toUTC(iso).getUTCMonth()])} ${toUTC(iso).getUTCDate()}, ${iso.slice(0, 4)} is a ${cap(weekdayOf(iso))}, not a ${cap(saidDay)}. Ask which they meant: ${spokenDate(iso)}, or the ${cap(saidDay)} nearby (${spokenDate(before)} or ${spokenDate(after)}).` });
  }
  if (iso < today) {
    const nextYear = `${+iso.slice(0, 4) + 1}${iso.slice(4)}`;
    const hint = isRealDate(nextYear) && nextYear >= today ? ` Did they mean ${spokenDate(nextYear)}?` : '';
    problems.push({ code: 'past_date', say: `${spokenDate(iso)} has already passed.${hint} Confirm the date with them.` });
  } else if (daysBetween(today, iso) > MAX_AHEAD_DAYS) {
    problems.push({ code: 'too_far', say: `${spokenDate(iso)} is more than two years away. Confirm the year with them.` });
  }
  // Time: unclear morning/evening, or an unusual early hour.
  let hhmm = null;
  if (start_time) {
    const t = parseTime(start_time);
    if (!t) problems.push({ code: 'bad_time', say: `"${start_time}" is not a clear start time. Ask what time the party starts.` });
    else {
      hhmm = t.hhmm;
      const clear = timeSaidIsClear(time_said);
      if (clear === false) problems.push({ code: 'ampm_unclear', say: `They said "${time_said}" without morning or evening. Ask: is that ${fmt12(t.minutes % 720)} in the morning or ${fmt12((t.minutes % 720) + 720)} in the evening?` });
      else if (t.minutes < 5 * 60 && iso) problems.push({ code: 'after_midnight', say: `${fmt12(t.minutes)} is after midnight. Confirm: do they mean the night of ${spokenDate(addDays(iso, -1))} going past midnight (so ${spokenDate(iso)} at ${fmt12(t.minutes)}), or ${fmt12(t.minutes + 720)} on ${spokenDate(iso)}?` });
      else if (t.minutes < 9 * 60 && clear !== true) problems.push({ code: 'early_time', say: `${fmt12(t.minutes)} is very early for a party. Confirm: ${fmt12(t.minutes)} or ${fmt12(t.minutes + 720)}?` });
    }
  }
  return { ok: problems.length === 0, date: iso, startTime: hhmm, spoken: spokenDate(iso), problems };
}

function fmt12(minutes) {
  const h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}${m ? `:${pad(m)}` : ''} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

/** What a tool tells Aura when the date check fails. One clear instruction; nothing is checked or sent. */
export function clarifyResult(check) {
  return `CLARIFY before anything else: ${check.problems.map((p) => p.say).join(' ')} Do not check the calendar or send anything until the date${check.problems.some((p) => /time|ampm/.test(p.code)) ? ' and time are' : ' is'} clear.`;
}

/** Spoken dates Aura confirmed in a transcript that do not add up ("Saturday, March 28, 2027" when it is a Sunday). */
export function wrongDatesSaid(agentText, now = new Date()) {
  const out = [];
  const re = new RegExp(`\\b(${DAYS.join('|')}),?\\s+(?:the\\s+)?(${MONTHS.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?`, 'gi');
  for (const m of String(agentText || '').matchAll(re)) {
    const r = withYear(MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[3], m[4] ? +m[4] : null, austinToday(now));
    if (r.iso && weekdayOf(r.iso) !== m[1].toLowerCase()) out.push(`${m[0]} (is a ${cap(weekdayOf(r.iso))})`);
  }
  return out;
}
