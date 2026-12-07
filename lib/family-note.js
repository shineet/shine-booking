// Family note parsing, in the browser.
//
// The shared family list is now a plain-text note stored in the database and
// edited on family.html, exactly like the Apple Note it replaced. Both that
// page and the gig dashboard parse it with the rules here -- a faithful port
// of the old Mac agent's Python parser (tools/family-note-sync/family_note.py),
// so behaviour is identical, only now with no Mac and no sync lag.
(function () {
  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
    aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  // Must START with a month; that anchoring skips detail lines like
  // "Move-In Appointment: Monday, August 17..." that mention a date but are
  // not events of their own.
  const EVENT_RE = /^\s*([A-Za-z]{3,9})\s*(\d{1,2})(?:st|nd|rd|th)?\s*[-–:,]?\s*(.*)$/;

  const MONTH_RE_SRC = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

  // A multi-day entry: "Oct 9th - Oct 16th Barcelona trip", "Sep 1 to 5 away",
  // "Dec 28 - Jan 3 holidays".
  //
  // Shine wrote "Oct 9th - Oct 16th Barcelona trip" and checking Oct 10th did
  // not show the trip. EVENT_RE swallowed the "-" as its optional separator, so
  // the line parsed as a single event on Oct 9th titled "Oct 16th Barcelona
  // trip" -- the whole middle of the trip was uncovered, and Oct 10th only saw
  // it at all because Oct 9th falls inside the 3-day "nearby" window.
  //
  // Anchored at the start of the line and requiring the separator IMMEDIATELY
  // after the first day, so times later in the line cannot be mistaken for a
  // second date. "Aug 31st Magic show at 7 pm" must not become Aug 31 to Aug 7,
  // and does not: after "31st" comes "Magic", which is not a separator.
  const RANGE_RE = new RegExp(
    '^\\s*(' + MONTH_RE_SRC + ')\\s*(\\d{1,2})(?:st|nd|rd|th)?' +
    '\\s*(?:-|–|—|\\bto\\b|\\bthrough\\b|\\bthru\\b|\\buntil\\b|\\btill\\b)\\s*' +
    '(?:(' + MONTH_RE_SRC + ')\\s*)?(\\d{1,2})(?:st|nd|rd|th)?' +
    '\\s*[-–:,]?\\s*(.*)$', 'i');

  // Availability directives with no single date ("Shine not to travel the week
  // after 22nd"). Narrow on purpose so ordinary lines are left alone.
  const STANDING_KEYWORDS = [
    'travel', 'not available', 'unavailable', 'out of town', 'out-of-town',
    'away', 'blackout', 'no gig', 'no gigs', "don't book", 'do not book',
    'not to book', 'keep free', 'keep the week', 'no shows', 'no bookings',
  ];

  // A dated event whose title marks Shine as unavailable that day -- travel
  // ("Barcelona trip"), time off, or an explicit "(not available)" style flag.
  // Distinct from STANDING_KEYWORDS above: those are undated directives; this
  // tags an ordinary dated/ranged event so Check Date can show an "away"
  // warning on those days instead of a green "no gig booked" all-clear (a green
  // all-clear on a day he is in Barcelona is worse than no check at all).
  //
  // Whole-word matched so "office" never trips "off" and "trips" over prose is
  // avoided; birthdays ("Nadia's bday") and dinners never match, which is the
  // point -- only genuine away/blocked days should turn the banner amber.
  const AWAY_WORDS = [
    'trip', 'travel', 'travelling', 'traveling', 'vacation', 'holiday',
    'holidays', 'away', 'abroad', 'overseas', 'unavailable', 'blocked',
    'ooo', 'na',
  ];
  const AWAY_PHRASES = [
    'out of town', 'out-of-town', 'not available', 'day off', 'off day',
    'on leave', 'time off',
  ];

  function isAway(title) {
    const t = String(title || '').toLowerCase();
    if (AWAY_PHRASES.some(function (p) { return t.indexOf(p) !== -1; })) return true;
    return AWAY_WORDS.some(function (w) {
      return new RegExp('\\b' + w + '\\b').test(t);
    });
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  // Years are never written in the note. Each date is anchored to TODAY rather
  // than to the line before it: a date is this year unless it sits comfortably
  // in the past (GRACE_PAST_DAYS), in which case it means next year's occurrence
  // -- a Dec date read in January, or a whole list carried into the new year.
  //
  // The old logic assumed the note ran in strict date order and rolled the year
  // forward on any backwards step. Real notes are not sorted: Shine's had two
  // "Nov 7" lines sitting above the August/September entries, which flipped
  // everything after them to next year, so checking Oct 10 found the Barcelona
  // trip filed under the wrong year and reported the day free. Anchoring to
  // today makes each line's year independent of the lines around it.
  const GRACE_PAST_DAYS = 90;
  function parseEvents(text, today) {
    today = today || new Date();
    const baseYear = today.getFullYear();
    const todayMid = new Date(baseYear, today.getMonth(), today.getDate());
    const out = [];
    (text || '').split('\n').forEach(function (raw) {
      const line = raw.trim();
      if (!line) return;
      // Try the multi-day form first: its separator would otherwise be eaten by
      // EVENT_RE's optional one, hiding the second date inside the title.
      const r = RANGE_RE.exec(line);
      const m = r || EVENT_RE.exec(line);
      if (!m) return;
      const month = MONTHS[m[1].toLowerCase()];
      if (!month) return;
      const day = parseInt(m[2], 10);
      // In a range the end month is optional ("Sep 1 to 5"), meaning the same
      // month as the start.
      const endMonth = r ? (r[3] ? MONTHS[r[3].toLowerCase()] : month) : null;
      const endDay = r ? parseInt(r[4], 10) : null;
      const title = (r ? r[5] : m[3]).trim();
      if (r && !endMonth) return;

      function validOn(y, mo, d) {
        const dt = new Date(y, mo - 1, d);
        return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
      }
      // Anchor to today. Start at this year; if that occurrence is comfortably
      // past, it means next year. (validOn guards Feb 29 on a non-leap year.)
      let year = baseYear;
      if (!validOn(year, month, day)) {
        if (validOn(year + 1, month, day)) year += 1; else return; // e.g. Feb 30
      }
      const daysOut = Math.round((new Date(year, month - 1, day) - todayMid) / 86400000);
      if (daysOut < -GRACE_PAST_DAYS && validOn(year + 1, month, day)) year += 1;

      const startIso = year + '-' + pad(month) + '-' + pad(day);
      let endIso = startIso;
      if (r) {
        // The end rolls into the next year when it reads earlier than the
        // start, which is what "Dec 28 - Jan 3" looks like without years.
        let ey = year;
        if (endMonth * 100 + endDay < month * 100 + day) ey += 1;
        if (validOn(ey, endMonth, endDay)) {
          endIso = ey + '-' + pad(endMonth) + '-' + pad(endDay);
        }
      }
      out.push({ date: startIso, end: endIso, title: title, raw: line });
    });
    return out;
  }

  // Longest span we will expand day by day. A note is a family list, not a
  // calendar of years -- anything longer is a typo, and expanding it would
  // carpet every date with one entry.
  const MAX_SPAN_DAYS = 120;

  const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function isoAddDays(iso, n) {
    const dt = new Date(iso + 'T00:00:00Z');
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
  }

  // "Oct 9–16", or "Dec 28 – Jan 3" when the range crosses a month.
  function spanLabel(startIso, endIso) {
    if (endIso === startIso) return null;
    const a = startIso.split('-'), b = endIso.split('-');
    const am = SHORT_MONTHS[parseInt(a[1], 10) - 1], bm = SHORT_MONTHS[parseInt(b[1], 10) - 1];
    const ad = parseInt(a[2], 10), bd = parseInt(b[2], 10);
    return am === bm && a[0] === b[0]
      ? am + ' ' + ad + '–' + bd
      : am + ' ' + ad + ' – ' + bm + ' ' + bd;
  }

  // One entry PER DAY the event covers, so a caller that keys off a single
  // date needs no range logic of its own: a date inside a trip is a same-day
  // hit, and a date just outside still lands in the nearby window against the
  // closest end. `span` is set on multi-day entries for display.
  function expandEvents(text, today) {
    const out = [];
    parseEvents(text, today).forEach(function (e) {
      const label = spanLabel(e.date, e.end || e.date);
      let d = e.date;
      const end = e.end || e.date;
      for (let i = 0; i <= MAX_SPAN_DAYS && d <= end; i++) {
        out.push({ date: d, title: e.title, span: label, start: e.date, end: end, raw: e.raw });
        d = isoAddDays(d, 1);
      }
    });
    return out;
  }

  function parseStanding(text) {
    const out = [];
    const seen = {};
    (text || '').split('\n').forEach(function (raw) {
      const line = raw.trim();
      if (!line || seen[line]) return;
      const m = EVENT_RE.exec(line);
      if (m && MONTHS[m[1].toLowerCase()]) return; // it's a dated event line
      const low = line.toLowerCase();
      if (STANDING_KEYWORDS.some(function (k) { return low.indexOf(k) !== -1; })) {
        out.push(line);
        seen[line] = true;
      }
    });
    return out;
  }

  // ── Standing notes as date ranges ─────────────────────────────────────────
  // A standing note usually refers to a stretch of dates ("not to travel the
  // week after 22nd Aug", "away Sep 1 to 5"). Check Date should only surface it
  // when the date being checked falls inside that stretch -- not on every date.
  // Returns [{ text, start, end }] where start/end are YYYY-MM-DD, or null when
  // no range can be read (then the caller shows it always, erring safe).
  const MONTH_ALT = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

  function isoOf(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function shift(y, m, d, n) {
    const dt = new Date(y, m - 1, d); dt.setDate(dt.getDate() + n);
    return isoOf(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
  }
  function yearFor(m, d, today) {
    // The note carries no years. Choose the one that keeps the date from being
    // far in the past, so "22nd Aug" checked in August means this year.
    let y = today.getFullYear();
    if ((today - new Date(y, m - 1, d)) / 86400000 > 180) y += 1;
    return y;
  }

  // Pull dates out of a line in reading order, pairing loose day-numbers with
  // the month in effect -- handles "22 Aug", "Aug 22", "Sep 1 to 5", "Dec 20-31".
  function datesIn(line, today) {
    const tokenRe = new RegExp('(' + MONTH_ALT + ')|(\\d{1,2})(?:st|nd|rd|th)?', 'gi');
    const dates = [];
    let pendingDays = [];
    let curMonth = null;
    let m2;
    while ((m2 = tokenRe.exec(line)) !== null) {
      if (m2[1]) {
        curMonth = MONTHS[m2[1].toLowerCase()];
        pendingDays.forEach(function (d) { dates.push({ m: curMonth, d: d }); });
        pendingDays = [];
      } else if (m2[2]) {
        const day = parseInt(m2[2], 10);
        if (day < 1 || day > 31) continue;
        if (curMonth) dates.push({ m: curMonth, d: day });
        else pendingDays.push(day);
      }
    }
    return dates.map(function (x) {
      const y = yearFor(x.m, x.d, today);
      return { y: y, m: x.m, d: x.d, iso: isoOf(y, x.m, x.d) };
    });
  }

  function standingNotes(text, today) {
    today = today || new Date();
    return parseStanding(text).map(function (line) {
      const low = line.toLowerCase();
      const dates = datesIn(line, today);
      let start = null, end = null;
      if (dates.length) {
        if (/week\s+after/.test(low)) {
          const a = dates[dates.length - 1];
          start = shift(a.y, a.m, a.d, 1); end = shift(a.y, a.m, a.d, 7);
        } else if (/week\s+of/.test(low)) {
          const a = dates[0];
          start = a.iso; end = shift(a.y, a.m, a.d, 6);
        } else if (dates.length >= 2 && /(\bto\b|\bthrough\b|\bthru\b|\buntil\b|\btill\b|-|–|\bbetween\b|\band\b)/.test(low)) {
          start = dates[0].iso; end = dates[1].iso;
        } else if (dates.length === 1) {
          start = dates[0].iso; end = dates[0].iso;
        }
        if (start && end && end < start) { const t = start; start = end; end = t; }
      }
      return { text: line, start: start, end: end };
    });
  }

  // True if a standing note applies on the given date. No parsed range means
  // it applies always (safer to over-show a vague note than to hide it).
  function standingApplies(note, dateStr) {
    if (!note.start || !note.end) return true;
    return dateStr >= note.start && dateStr <= note.end;
  }

  const GIG_WORDS = ['magic', 'show', 'gig', 'performance'];

  // Is a gig already written on this date? Matches loosely -- her hand-typed
  // "Aug 31st Magic show at 7 pm" and an auto line "Aug 31 Magic Show" are the
  // same gig, so a date with any show-like line counts as covered.
  function hasGigOn(text, dateStr) {
    return expandEvents(text).some(function (e) {
      if (e.date !== dateStr) return false;
      const t = e.title.toLowerCase();
      return GIG_WORDS.some(function (w) { return t.indexOf(w) !== -1; });
    });
  }

  // Inserts a line in date order, so gigs land inline among the family
  // entries exactly as the note reads now -- never clubbed at the top. Comment
  // lines with no date are left where they are.
  function insertByDate(text, dateStr, line) {
    const lines = (text || '').split('\n');
    const events = parseEvents(text);
    // First dated line that falls AFTER the new date; insert just before it.
    let anchorRaw = null;
    for (let i = 0; i < events.length; i++) {
      if (events[i].date > dateStr) { anchorRaw = events[i].raw; break; }
    }
    if (anchorRaw === null) {
      // Nothing later -- append at the end (trim a trailing blank line first).
      while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
      return placeSpaced(lines, lines.length, line).join('\n');
    }
    const idx = lines.findIndex(function (l) { return l.trim() === anchorRaw; });
    return placeSpaced(lines, idx === -1 ? lines.length : idx, line).join('\n');
  }

  // One blank line between the new entry and any row above or below it, as the
  // family writes the note; an existing gap is reused, never doubled. Same rule
  // as lib/family-note-server.js and the app's FamilyNote.swift.
  function placeSpaced(lines, idx, line) {
    var out = lines.slice(0, idx);
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    out.push(line);
    var rest = lines.slice(idx);
    if (rest.length && rest[0].trim() !== '') out.push('');
    return out.concat(rest);
  }

  // Line number (0-based) where "today onwards" starts: the line whose event is
  // the soonest one still to come, an ongoing trip counting as today. Picked by
  // date, not by position, so an unsorted note or a last-January line (read as
  // next January) never wins over next week. null when nothing is upcoming.
  function firstUpcomingLine(text, today) {
    today = today || new Date();
    var todayIso = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());
    var best = null;
    (text || '').split('\n').forEach(function (raw, i) {
      var e = parseEvents(raw, today)[0];
      if (!e || e.end < todayIso) return;
      var key = e.date > todayIso ? e.date : todayIso;
      if (!best || key < best.key) best = { key: key, idx: i };
    });
    return best ? best.idx : null;
  }

  window.FamilyNote = {
    parseEvents: parseEvents, expandEvents: expandEvents, parseStanding: parseStanding,
    standingNotes: standingNotes, standingApplies: standingApplies,
    hasGigOn: hasGigOn, insertByDate: insertByDate, isAway: isAway,
    firstUpcomingLine: firstUpcomingLine,
  };
})();
