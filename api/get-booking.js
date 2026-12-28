import { signedMediaUrl } from '../lib/message-media.js';
import { resolveBookingId } from '../lib/booking-alias.js';
import { claudeText } from '../lib/claude-text.js';
import { buildPrompt, parseReply, asText } from '../lib/song-lyrics.js';
import { makeToken, tokenValid } from '../lib/dashboard-token.js';
import { sweepRecentRefunds } from '../lib/refunds.js';
import crypto from 'node:crypto';

// family_events is read-only in practice: it is written by the Mac-side
// note agent (tools/family-note-sync), and the dashboard only reads it to
// warn about clashes. Added here rather than as a new endpoint because
// Vercel Hobby caps this project at 12 serverless functions and api/ is
// already at 12 -- a 13th file fails the build.
const ALLOWED_TABLES = new Set(['clients', 'messages', 'bookings', 'booking_aliases', 'app_settings', 'gigs', 'family_events', 'family_note', 'trip_days', 'trip_items', 'trip_people', 'trip_expenses', 'trip_config', 'agni_testers']);

const SB_HDR = () => ({
  'apikey': process.env.SUPABASE_SECRET_KEY,
  'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
  'Content-Type': 'application/json',
});

// Returns the current date (optionally offset by days) as YYYY-MM-DD in Central time,
// matching the plain-date format bookings.event_date is stored in.
function centralDateString(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// Reads the hour (0-23) out of a free-text start time like "7 PM", "11:30am", "2-3 PM".
// Returns null if it can't be confidently parsed -- callers should treat that as "late"
// (afternoon/evening), the safer default since it still gets a same-day reminder rather
// than none at all.
function parseStartHour(timeStr) {
  if (!timeStr) return null;
  const cleaned = String(timeStr).trim().toLowerCase();
  const firstPart = cleaned.split('-')[0].trim();
  const match = firstPart.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (!match) return null;
  let hour = parseInt(match[1], 10);
  let meridiem = match[3];
  if (!meridiem) {
    const fullMatch = cleaned.match(/(am|pm)/);
    if (fullMatch) meridiem = fullMatch[1];
  }
  if (isNaN(hour) || hour > 23 || !meridiem) return null;
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  return hour;
}

const REMINDER_SUBJECT = 'Show day reminder';

// Same definition of "active gig" as gig-dashboard.html's upcoming-list filter --
// a booking counts if it has an event date and hasn't been marked done/dead, regardless
// of whether a contract was ever sent (Shine often books without one).
const DONE_STATUSES = ['completed', 'lost', 'cancelled'];

// Fired by two Vercel Cron jobs (see vercel.json): a 9am Central "morning" run that
// reminds clients whose show is TODAY and isn't early (>= noon, or unparseable time --
// defaulting unknown times to this bucket means they still get a same-day heads-up
// rather than silently missing one), and a 5pm Central "evening" run the day before
// that catches morning/noon shows, since a 9am-same-day reminder would land too close
// to an early start time to be useful.
async function sendReminders(req, res) {
  const auth = req.headers.authorization || '';
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const run = req.query.run === 'evening' ? 'evening' : 'morning';
  const targetDate = run === 'evening' ? centralDateString(1) : centralDateString(0);

  const results = { run, targetDate, sent: [], skipped: [], errors: [] };

  try {
    const bRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?event_date=eq.${targetDate}&select=*`, {
      headers: SB_HDR(),
    });
    const allBookings = await bRes.json();
    if (!Array.isArray(allBookings)) throw new Error('Unexpected bookings response');
    const bookings = allBookings.filter(b => !DONE_STATUSES.includes(String(b.status || '').toLowerCase()));

    for (const booking of bookings) {
      const hour = parseStartHour(booking.start_time);
      const isEarly = hour !== null && hour < 12;
      // Morning run only handles non-early (afternoon/evening/unknown) shows;
      // evening run only handles early (morning/noon) shows for tomorrow.
      if (run === 'morning' && isEarly) { results.skipped.push({ id: booking.id, reason: 'early show, handled by evening run' }); continue; }
      if (run === 'evening' && !isEarly) { results.skipped.push({ id: booking.id, reason: 'not an early show' }); continue; }

      try {
        // Dedup: skip if we already sent this booking's reminder recently.
        if (booking.client_id) {
          const dupRes = await fetch(
            `${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${booking.client_id}&email_subject=eq.${encodeURIComponent(REMINDER_SUBJECT)}&order=created_at.desc&limit=1`,
            { headers: SB_HDR() }
          );
          const dupRows = await dupRes.json().catch(() => []);
          if (Array.isArray(dupRows) && dupRows[0]) {
            const sentAt = new Date(dupRows[0].created_at).getTime();
            if (Date.now() - sentAt < 3 * 86400000) { results.skipped.push({ id: booking.id, reason: 'already sent' }); continue; }
          }
        }

        const firstName = (booking.client_name || 'there').split(' ')[0];
        // The morning run's targetDate is TODAY (non-early shows), the evening run's is
        // TOMORROW (early shows caught the night before) -- the wording has to match which
        // one actually fired, or a same-day reminder ends up telling the client the show is
        // tomorrow when it's actually today (real incident: 2026-08-06, Rachel's show).
        const dayWord = run === 'morning' ? 'today' : 'tomorrow';
        const smsText = `Hi ${firstName}, this is Shine -- all set for ${dayWord}'s show! I'll arrive about 15 minutes early to get set up before we start. Looking forward to it!`;
        const emailText = `Hi ${firstName},\n\nJust a quick note ahead of ${dayWord}'s event -- everything is set on my end and I'm looking forward to it!\n\nI'll plan to arrive about 15 minutes before the show start time to get set up, so we're ready to go right on schedule.\n\nIf anything changes or you need to reach me before then, just reply to this email or call/text me at (737) 271-5308.\n\nSee you ${dayWord}!\n\n– Shine, The Mentalist`;

        let clientPhone = null;
        if (booking.client_id) {
          const cRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${booking.client_id}&select=phone`, { headers: SB_HDR() });
          const cRows = await cRes.json().catch(() => []);
          if (Array.isArray(cRows) && cRows[0]) clientPhone = cRows[0].phone || null;
        }

        const sentChannels = [];

        if (booking.client_email) {
          const emailRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
            body: JSON.stringify({
              from: 'Shine, The Mentalist <shine@texasmentalist.com>',
              to: booking.client_email,
              bcc: ['shinethementalist@gmail.com'],
              subject: `All set for ${dayWord}!`,
              text: emailText,
            }),
          });
          if (emailRes.ok) {
            sentChannels.push('email');
            if (booking.client_id) {
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST', headers: SB_HDR(),
                body: JSON.stringify({
                  client_id: booking.client_id, channel: 'email', direction: 'outbound',
                  content: emailText, status: 'sent', to_address: booking.client_email,
                  email_subject: REMINDER_SUBJECT, sent_by: 'system',
                }),
              });
            }
          }
        }

        if (clientPhone && process.env.TWILIO_SID) {
          const normPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '+1' + d : (d.length === 11 && d[0] === '1' ? '+' + d : (String(p || '').startsWith('+') ? p : '+' + d)); };
          const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
            method: 'POST',
            headers: { Authorization: 'Basic ' + Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: normPhone(clientPhone), Body: smsText }).toString(),
          });
          if (twRes.ok) {
            sentChannels.push('sms');
            if (booking.client_id) {
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST', headers: SB_HDR(),
                body: JSON.stringify({
                  client_id: booking.client_id, channel: 'sms', direction: 'outbound',
                  content: smsText, status: 'sent', to_address: normPhone(clientPhone),
                  email_subject: REMINDER_SUBJECT, sent_by: 'system',
                }),
              });
            }
          }
        }

        if (sentChannels.length) {
          results.sent.push({ id: booking.id, client: booking.client_name, channels: sentChannels });
        } else {
          results.skipped.push({ id: booking.id, reason: 'no email or phone on file' });
        }
      } catch (bookingErr) {
        results.errors.push({ id: booking.id, error: bookingErr.message });
      }
    }

    // Piggybacked on this same daily cron (morning run only, so it fires once/day) rather
    // than a separate schedule -- texts Shine himself if any active gig falls in the next
    // 2 calendar days, a closer-in heads-up than the Monday weekly summary.
    results.headsUp = run === 'morning' ? await sendUpcomingHeadsUp() : { sent: false, reason: 'evening run, heads-up already handled by morning' };

    // Also once a day: any Stripe refund the webhook missed goes onto its booking.
    if (run === 'morning') {
      try { results.refunds = await sweepRecentRefunds(); }
      catch (e) { results.refunds = { error: e.message }; }
    }

    res.status(200).json(results);
  } catch (e) {
    console.error('send-reminders error:', e);
    res.status(500).json({ error: e.message, ...results });
  }
}

// Shine's own cell -- same number api/reply.js already recognizes as the personal-phone-forward
// sender, kept in sync with that hardcoded value rather than a new env var.
const SHINE_PHONE = '+16128657681';

// Like parseStartHour, but also accepts a bare 24-hour "H:MM"/"HH:MM" value with no am/pm
// suffix (the format normalizeTime() elsewhere in this file writes, and what some bookings
// -- e.g. Jacquie's, "20:30" -- are actually stored as). parseStartHour alone returns null
// for those since it requires an am/pm marker somewhere in the string.
function parseAnyHour(timeStr) {
  if (!timeStr) return null;
  const bare = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (bare) {
    const h = parseInt(bare[1], 10);
    return (h >= 0 && h <= 23) ? h : null;
  }
  return parseStartHour(timeStr);
}

// Human-readable time for the weekly summary sentence. Converts a bare 24-hour value
// ("20:30") to "8:30 PM"; anything already free text ("8 PM", "2-3 PM") is passed through
// as-is since it's presumably already readable.
function formatTimeLabel(timeStr) {
  if (!timeStr) return null;
  const raw = String(timeStr).trim();
  const bare = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!bare) return raw;
  const hour = parseInt(bare[1], 10);
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  const meridiem = hour < 12 ? 'AM' : 'PM';
  return `${displayHour}:${bare[2]} ${meridiem}`;
}

// One full sentence per show, with whatever detail is actually on file -- type, venue, fee
// are each optional clauses so a sparsely-filled booking (like Jacquie's) still reads clean.
function formatShowSentence(b) {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' }).format(new Date(b.event_date + 'T12:00:00Z'));
  const monthDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'long', day: 'numeric' }).format(new Date(b.event_date + 'T12:00:00Z'));
  const time = formatTimeLabel(b.start_time);
  const label = b.event_title || b.client_name || 'Untitled event';
  const typePrefix = b.event_type ? `${b.event_type} for ` : '';
  const timePart = time ? ` at ${time}` : '';
  const venuePart = b.venue_address ? ` at ${b.venue_address}` : '';
  const feeNum = Number(b.fee);
  const feePart = (b.fee !== null && b.fee !== undefined && b.fee !== '' && !isNaN(feeNum)) ? `, fee $${feeNum.toLocaleString()}` : '';
  return `${weekday}, ${monthDay}${timePart}: ${typePrefix}${label}${venuePart}${feePart}.`;
}

// Shared by both personal-digest sends below (Monday weekly summary + the daily 2-day
// heads-up) -- fetches active gigs with event_date in [rangeStart, rangeEnd], sentence-
// formats them, and texts Shine. Tagged so it's unmistakable at a glance in the same
// thread as forwarded client texts (this and the client-forward path in reply.js share
// one Twilio number, by design -- Shine chose to keep it on Twilio rather than a second
// number or a carrier gateway). Never throws; callers get a { sent: false, ... } result.
async function sendShineDigest(rangeStart, rangeEnd, tag) {
  const bRes = await fetch(
    `${process.env.SUPABASE_URL}/rest/v1/bookings?event_date=gte.${rangeStart}&event_date=lte.${rangeEnd}&select=*`,
    { headers: SB_HDR() }
  );
  const allBookings = await bRes.json();
  if (!Array.isArray(allBookings)) return { sent: false, error: 'Unexpected bookings response' };
  const bookings = allBookings.filter(b => !DONE_STATUSES.includes(String(b.status || '').toLowerCase()));

  if (!bookings.length) return { sent: false, count: 0, reason: 'no active gigs in range' };

  bookings.sort((a, b) => {
    if (a.event_date !== b.event_date) return a.event_date < b.event_date ? -1 : 1;
    const ah = parseAnyHour(a.start_time), bh = parseAnyHour(b.start_time);
    if (ah === null && bh === null) return 0;
    if (ah === null) return 1;
    if (bh === null) return -1;
    return ah - bh;
  });

  const sentences = bookings.map(formatShowSentence);
  const smsText = `${tag} (${bookings.length} show${bookings.length > 1 ? 's' : ''}):\n${sentences.join('\n')}`;

  const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: SHINE_PHONE, Body: smsText }).toString(),
  });

  if (!twRes.ok) {
    const twErr = await twRes.text();
    return { sent: false, count: bookings.length, twilioError: twErr };
  }
  return { sent: true, count: bookings.length };
}

// Fired by a third Vercel Cron job (see vercel.json), Monday mornings. Texts Shine himself
// a heads-up of the active gigs on the calendar Mon-Sun that week, so he has a prep reminder
// at the top of the week -- separate from the per-client day-before reminders above. Sends
// nothing (silent no-op) if the week has no active gigs, per Shine's ask ("if I have some
// shows that week").
// Wedding and birthday notes, as DRAFTS in the Replies tab (Shine, 2026-10-31).
// Bachelor and bachelorette intakes give a wedding day; most intakes give the
// guest of honour's date of birth. Each morning: a wedding TOMORROW gets a note
// to whoever booked him, wishing the couple a happy married life, and a
// birthday TODAY gets one asking them to pass on his wishes. Nothing is sent:
// they are pending_review messages, approved and sent from the Replies tab
// like any other draft. Fixed wording rather than generated, so what lands is
// predictable and never needs a model to be up at 9am.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function normalizePhone(phone) {
  const d = String(phone || '').replace(/[^0-9]/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return String(phone || '').trim().startsWith('+') ? '+' + d : phone;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

// "Bachelorette party" -> "bachelorette", "Birthday party" -> "birthday party".
function partyWords(eventType) {
  const t = String(eventType || 'event').trim().toLowerCase();
  if (t.includes('bachelorette')) return 'bachelorette';
  if (t.includes('bachelor')) return 'bachelor party';
  return t;
}

// When the show was, as a person says it: "in August", "in August 2025".
function whenWords(eventDate, today) {
  if (!eventDate) return '';
  const [y, m] = String(eventDate).slice(0, 10).split('-').map(Number);
  if (!y || !m) return '';
  return 'in ' + MONTHS[m - 1] + (String(y) === today.slice(0, 4) ? '' : ' ' + y);
}

function daysBetween(a, b) {
  return Math.round((new Date(a + 'T12:00:00Z') - new Date(b + 'T12:00:00Z')) / 86400000);
}

// "MM-DD" of a Y-M-D (or longer ISO) date string.
function monthDay(dateStr) {
  return String(dateStr || '').slice(5, 10);
}

// 1 -> "1st", 2 -> "2nd", 3 -> "3rd", 11 -> "11th", 21 -> "21st".
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// The occasions one booking produces on `today`, as {kind, subject, text}.
// Exported shape kept plain so it can be checked without the database.
function occasionsFor(b, today, tomorrow) {
  const a = b.intake_answers || {};
  const out = [];
  const booker = firstName(b.client_name) || 'there';
  const party = partyWords(b.event_type);
  const past = b.event_date && String(b.event_date).slice(0, 10) < today;
  const when = whenWords(b.event_date, today);
  const isBachelorette = String(b.event_type || '').toLowerCase().includes('bachelorette');
  const isBachelor = !isBachelorette && String(b.event_type || '').toLowerCase().includes('bachelor');

  if (a.q_wedding_date && String(a.q_wedding_date).slice(0, 10) === tomorrow) {
    const bride = firstName(isBachelorette ? a.q_honoree : a.q_bride_name);
    const groom = firstName(isBachelor ? a.q_honoree : a.q_groom_name);
    const couple = [bride, groom].filter(Boolean).join(' and ') || 'the happy couple';
    const honoree = firstName(a.q_honoree);
    const fun = past && honoree
      ? `I had so much fun at ${honoree}'s ${party}${when ? ' ' + when : ''}, and I know the big day is tomorrow! `
      : 'I know the big day is tomorrow! ';
    out.push({
      kind: 'wedding',
      subject: `Wishing ${couple} a happy married life`,
      text: `Hi ${booker}, it's Shine. ${fun}Please pass on my warmest wishes to ${couple} for a wonderful wedding and a long, happy married life together. Thank you again for letting me be part of the celebration!\n\nShine, The Mentalist`
    });
  }

  // Birthdays: the guest of honour, and the groom on a bachelorette intake.
  // Not when the show itself is within three days: that IS the birthday party.
  const nearShow = b.event_date && Math.abs(daysBetween(String(b.event_date).slice(0, 10), today)) <= 3;
  const people = [[a.q_honoree, a.q_honoree_dob], [a.q_groom_name, a.q_groom_dob]];
  for (const [name, dob] of people) {
    const who = firstName(name);
    if (!who || !dob || nearShow || String(dob).slice(5, 10) !== today.slice(5, 10)) continue;
    const memory = past
      ? `I still remember the fun we had at ${firstName(a.q_honoree) ? firstName(a.q_honoree) + "'s" : 'the'} ${party}${when ? ' ' + when : ''}. `
      : '';
    out.push({
      kind: 'birthday',
      subject: `Happy birthday, ${who}!`,
      text: `Hi ${booker}, it's Shine. Today is ${who}'s birthday! ${memory}Please wish ${who} a very happy birthday from me.\n\nShine, The Mentalist`
    });
  }

  // Anniversary of a PAST wedding, every year (Shine, 2026-11-07). The one-time
  // "wedding is tomorrow" note above keys off q_wedding_date and fires once, before
  // the actual wedding. This one is for weddings that have already happened: it fires
  // the day BEFORE each anniversary (so the draft is ready to send on the morning of),
  // dated off the captured wedding date if there is one, else the gig's own date -- a
  // wedding gig lands on the wedding day. Only for Wedding-type gigs, and only once a
  // full year has gone by. The yearly dedup in occasionDrafts (300-day window) lets it
  // recur each anniversary.
  const isWedding = String(b.event_type || '').toLowerCase().includes('wedding');
  const annivDate = (a.q_wedding_date && String(a.q_wedding_date).slice(0, 10))
    || (isWedding && b.event_date && String(b.event_date).slice(0, 10)) || '';
  if (annivDate && monthDay(annivDate) === monthDay(tomorrow)) {
    const years = Number(tomorrow.slice(0, 4)) - Number(annivDate.slice(0, 4));
    if (years >= 1) {
      const couple = [firstName(a.q_bride_name), firstName(a.q_groom_name)].filter(Boolean).join(' and ');
      const who = couple || 'you both';
      out.push({
        kind: 'anniversary',
        subject: `Happy anniversary${couple ? ', ' + couple : ''}!`,
        text: `Hi ${booker}, it's Shine. Tomorrow is your ${ordinal(years)} wedding anniversary! It was a joy to be part of the wedding${when ? ' ' + when : ''}. Wishing ${who} a very happy anniversary and many more happy years together.\n\nShine, The Mentalist`
      });
    }
  }

  // Birthday inferred from a PAST birthday-party gig when no date of birth was ever
  // captured (Shine, 2026-11-07). A birthday party sits on or beside the birthday, so
  // the gig date's month-day is a good-enough proxy. Guarded so it never doubles the
  // DOB-driven birthday above (only fires when there's no DOB on file), only for
  // Birthday-party gigs, and only once a prior year has elapsed (>= 300 days, which the
  // month-day match makes "about a year or more"). Wording stays hedged because the
  // proxy can be a day or two off the real birthday.
  const isBirthdayParty = String(b.event_type || '').toLowerCase().includes('birthday');
  const haveDob = a.q_honoree_dob || a.q_groom_dob;
  const gig = b.event_date ? String(b.event_date).slice(0, 10) : '';
  if (isBirthdayParty && !haveDob && gig && gig < today
      && daysBetween(today, gig) >= 300 && monthDay(gig) === monthDay(today)) {
    const who = firstName(a.q_honoree) || booker;
    out.push({
      kind: 'birthday-proxy',
      subject: `Happy birthday, ${who}!`,
      text: who === booker
        ? `Hi ${booker}, it's Shine. I think your birthday is around now -- I had such a great time at your birthday party last year! Wishing you a very happy birthday.\n\nShine, The Mentalist`
        : `Hi ${booker}, it's Shine. I think ${who}'s birthday is around now -- I had such a great time at ${who}'s birthday party last year! Please wish ${who} a very happy birthday from me.\n\nShine, The Mentalist`
    });
  }

  return out;
}

async function occasionDrafts(req, res) {
  const auth = req.headers.authorization || '';
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const today = centralDateString(0);
  const tomorrow = centralDateString(1);
  const results = { today, drafted: [], skipped: [], errors: [] };
  try {
    // No intake_answers filter: past birthday/wedding gigs (especially imported ones)
    // may have none, and the gig-date-proxy occasions need exactly those rows. Branches
    // that read intake_answers simply no-op when it is null.
    const bRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?select=id,client_id,client_name,client_email,event_type,event_date,status,intake_answers`, { headers: SB_HDR() });
    const bookings = await bRes.json();
    if (!Array.isArray(bookings)) throw new Error('Unexpected bookings response');
    for (const b of bookings) {
      const status = String(b.status || '').toLowerCase();
      if (status === 'lost' || status === 'cancelled') continue;
      for (const o of occasionsFor(b, today, tomorrow)) {
        try {
          if (!b.client_id) { results.skipped.push({ id: b.id, kind: o.kind, reason: 'no client' }); continue; }
          // Once a year per client and occasion, whatever became of the draft.
          const since = new Date(Date.now() - 300 * 86400000).toISOString();
          const dupRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${b.client_id}&email_subject=eq.${encodeURIComponent(o.subject)}&created_at=gte.${since}&select=id&limit=1`, { headers: SB_HDR() });
          const dup = await dupRes.json().catch(() => []);
          if (Array.isArray(dup) && dup[0]) { results.skipped.push({ id: b.id, kind: o.kind, reason: 'already drafted' }); continue; }

          const cRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${b.client_id}&select=phone,email`, { headers: SB_HDR() });
          const c = ((await cRes.json().catch(() => [])) || [])[0] || {};
          const email = b.client_email || c.email || '';
          const channel = c.phone ? 'sms' : (email ? 'email' : null);
          if (!channel) { results.skipped.push({ id: b.id, kind: o.kind, reason: 'no phone or email' }); continue; }
          const to = channel === 'sms' ? normalizePhone(c.phone) : email;

          const ins = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST', headers: SB_HDR(),
            body: JSON.stringify({
              client_id: b.client_id, channel, direction: 'outbound', content: o.text,
              status: 'pending_review', to_address: to, email_subject: o.subject,
            }),
          });
          if (!ins.ok) throw new Error('insert ' + ins.status + ' ' + (await ins.text()).slice(0, 200));
          results.drafted.push({ id: b.id, client: b.client_name, kind: o.kind, channel });
        } catch (e) {
          results.errors.push({ id: b.id, kind: o.kind, error: e.message });
        }
      }
    }

    // Heads-up to Shine himself: every wish coming in the next 7 days, so he has lead
    // time even though the drafts land day-of (option A, Shine 2026-11-07). Built from
    // the SAME occasion generator, walked one day at a time across the window, so the
    // preview can never disagree with what actually gets drafted. Silent no-op when
    // nothing is coming. Never fails the drafting run.
    try {
      const upcoming = [];
      for (let d = 0; d <= 7; d++) {
        const day = centralDateString(d);
        const next = centralDateString(d + 1);
        const label = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(day + 'T12:00:00Z'));
        for (const b of bookings) {
          const st = String(b.status || '').toLowerCase();
          if (st === 'lost' || st === 'cancelled') continue;
          for (const o of occasionsFor(b, day, next)) upcoming.push(`${label} -- ${o.subject}`);
        }
      }
      results.headsUp = await sendShineWishes(upcoming);
    } catch (e) {
      results.headsUp = { sent: false, error: e.message };
    }

    res.status(200).json(results);
  } catch (e) {
    console.error('occasion-drafts error:', e);
    res.status(500).json({ error: e.message, ...results });
  }
}

// Texts Shine a single heads-up of the wishes due in the next 7 days. Shares the Twilio
// number and tagged-digest style of sendShineDigest. Silent (sent: false) when the week
// is empty, so he only hears from it when there's something to prepare for.
async function sendShineWishes(lines) {
  if (!Array.isArray(lines) || !lines.length) return { sent: false, count: 0, reason: 'no wishes in the next 7 days' };
  const smsText = `WISHES: next 7 days (${lines.length}):\n${lines.join('\n')}`;
  const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: SHINE_PHONE, Body: smsText }).toString(),
  });
  if (!twRes.ok) return { sent: false, count: lines.length, twilioError: (await twRes.text()).slice(0, 200) };
  return { sent: true, count: lines.length };
}

async function sendWeeklySummary(req, res) {
  const auth = req.headers.authorization || '';
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  try {
    const todayStr = centralDateString(0);
    // getUTCDay() on a fixed-noon-UTC Date is a safe way to read the weekday of a plain
    // Y-M-D calendar date without any local-timezone parsing ambiguity. 0=Sun..6=Sat.
    const todayWeekday = new Date(todayStr + 'T12:00:00Z').getUTCDay();
    const daysSinceMonday = (todayWeekday + 6) % 7; // Mon=0, Tue=1, ... Sun=6
    const weekStart = centralDateString(-daysSinceMonday);
    const weekEnd = centralDateString(-daysSinceMonday + 6);

    const result = await sendShineDigest(weekStart, weekEnd, 'WEEKLY PREP');
    res.status(200).json({ weekStart, weekEnd, ...result });
  } catch (e) {
    console.error('send-weekly-summary error:', e);
    res.status(500).json({ error: e.message });
  }
}

// Called from sendReminders' morning run (not a separate cron -- Shine asked for this to
// ride the existing daily job). Texts Shine himself if any active gig falls in the next 2
// calendar days (tomorrow or the day after), a closer-in nudge than the Monday weekly
// summary. No dedup: if a show stays inside this 2-day window across two consecutive
// mornings, he'll get pinged both days -- treated as a feature (a reminder that gets more
// insistent as the date nears), not a bug. Revisit if that turns out to be annoying.
async function sendUpcomingHeadsUp() {
  try {
    const rangeStart = centralDateString(1);
    const rangeEnd = centralDateString(2);
    const result = await sendShineDigest(rangeStart, rangeEnd, 'HEADS UP: next 2 days');
    return { rangeStart, rangeEnd, ...result };
  } catch (e) {
    console.error('send-upcoming-heads-up error:', e);
    return { sent: false, error: e.message };
  }
}

// Session token: see lib/dashboard-token.js. Moved there so the screenshot
// extractor can check the SAME token rather than grow a second copy of this
// comparison -- it had none at all.

// A separate, weaker credential for the family page (family.html), so Shine's
// wife can edit the shared note without the dashboard password -- which would
// also open the leads/revenue dashboard. A family token is scoped in the db
// proxy to just the note (and reading gigs), nothing else.
function makeFamilyToken() {
  return crypto.createHash('sha256')
    .update(String(process.env.FAMILY_PIN || '') + '|' + String(process.env.SUPABASE_SECRET_KEY || '') + '|family')
    .digest('hex');
}
function familyTokenValid(t) {
  if (!t || typeof t !== 'string' || !process.env.FAMILY_PIN) return false;
  const a = Buffer.from(t);
  const b = Buffer.from(makeFamilyToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// What a family token is allowed to touch: the note freely, gigs read-only.
function familyAllowed(table, method) {
  if (table === 'family_note') return true;
  if (table === 'bookings' && method === 'GET') return true;
  return false;
}

// The trip planner is shared with people outside the family, so it gets its own
// PIN and its own token rather than reusing the family one. A friend planning
// Madrid should not be one URL away from the family calendar.
function makeTripToken() {
  return crypto.createHash('sha256')
    .update(String(process.env.TRIP_PIN || '') + '|' + String(process.env.SUPABASE_SECRET_KEY || '') + '|trip')
    .digest('hex');
}
function tripTokenValid(t) {
  if (!t || typeof t !== 'string' || !process.env.TRIP_PIN) return false;
  const a = Buffer.from(t);
  const b = Buffer.from(makeTripToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function tripAllowed(table) {
  return table === 'trip_days' || table === 'trip_items'
      || table === 'trip_people' || table === 'trip_expenses'
      || table === 'trip_config';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }

  // ── Dashboard auth + Supabase proxy (POST) ──────────────────────────────────
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};

    if (body.action === 'login') {
      if (!process.env.DASHBOARD_PASSWORD) {
        res.status(500).json({ error: 'DASHBOARD_PASSWORD is not set on the server.' });
        return;
      }
      const supplied = Buffer.from(String(body.password || ''));
      const real = Buffer.from(String(process.env.DASHBOARD_PASSWORD));
      const ok = supplied.length === real.length && crypto.timingSafeEqual(supplied, real);
      if (!ok) { res.status(401).json({ error: 'Wrong password.' }); return; }
      res.status(200).json({ token: makeToken() });
      return;
    }

    if (body.action === 'family_login') {
      if (!process.env.FAMILY_PIN) {
        res.status(500).json({ error: 'FAMILY_PIN is not set on the server.' });
        return;
      }
      const supplied = Buffer.from(String(body.pin || ''));
      const real = Buffer.from(String(process.env.FAMILY_PIN));
      const ok = supplied.length === real.length && crypto.timingSafeEqual(supplied, real);
      if (!ok) { res.status(401).json({ error: 'Wrong PIN.' }); return; }
      res.status(200).json({ token: makeFamilyToken() });
      return;
    }

    if (body.action === 'trip_login') {
      if (!process.env.TRIP_PIN) {
        res.status(500).json({ error: 'TRIP_PIN is not set on the server.' });
        return;
      }
      const supplied = Buffer.from(String(body.pin || ''));
      const real = Buffer.from(String(process.env.TRIP_PIN));
      const ok = supplied.length === real.length && crypto.timingSafeEqual(supplied, real);
      if (!ok) { res.status(401).json({ error: 'Wrong PIN.' }); return; }
      res.status(200).json({ token: makeTripToken() });
      return;
    }

    // Read a photographed receipt and hand back what it says, so an expense is
    // checked rather than typed.
    //
    // HERE, rather than in its own api/ file, because api/ is at exactly 12
    // functions and Vercel Hobby refuses the thirteenth -- the build fails, it
    // does not degrade. This is also the right home regardless: the trip token
    // already lives in this file, and the trip page already talks to nothing
    // else.
    //
    // It PREFILLS and never saves. A number read off a photograph going
    // straight into a settlement is how money goes quietly wrong between
    // friends, and the one thing a receipt cannot tell you is the two things
    // the split actually turns on: who paid, and who was in on it.
    if (body.action === 'trip_receipt') {
      if (!tripTokenValid(body.token)) {
        res.status(401).json({ error: 'unauthorized' }); return;
      }
      if (!process.env.ANTHROPIC_KEY) {
        res.status(500).json({ error: 'Receipt reading is not configured on the server.' }); return;
      }
      const img = body.image || {};
      if (!img.data || typeof img.data !== 'string') {
        res.status(400).json({ error: 'No photo received.' }); return;
      }
      // The browser downscales before sending; this is the backstop. Base64 is
      // about 4/3 of the bytes, so this is roughly a 5 MB photo.
      if (img.data.length > 7000000) {
        res.status(413).json({ error: 'That photo is too large. Try again, or type the amount in.' }); return;
      }
      const mediaType = ['image/jpeg', 'image/png', 'image/webp', 'image/heic']
        .includes(img.mediaType) ? img.mediaType : 'image/jpeg';
      // The trip's own dates, so a receipt dated the 13th files against the
      // 13th instead of being matched to nothing.
      const dates = Array.isArray(body.dates)
        ? body.dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 40) : [];

      const prompt = `This is a photograph of a receipt from a trip to Spain. Read it and return what it says.

Respond with ONLY a JSON object, no other text, no markdown, no code fences:
{"amount": "42.50", "currency": "EUR", "description": "Dinner at Botin", "date": "2026-10-13", "note": null}

Rules:
- amount: the FINAL TOTAL actually paid, as a plain number with two decimals and no symbol. Not the subtotal, not the pre-tip line, not any single item. If a tip or service was added, the total INCLUDING it is what was paid. If you cannot find a total with confidence, set amount to null rather than guessing a number.
- currency: "EUR" or "USD", read from the symbol or wording on the receipt. This matters more than it looks: everything is settled in euros, so guessing it wrong misprices the whole bill. If the receipt shows no symbol at all and you are only inferring from the country, still answer, but say so in note.
- description: a short, plain name for what this was, the kind of thing a person would write. Prefer the restaurant or shop name if it is on the receipt ("Dinner at Botin", "Taxi to Sants", "Sagrada Familia tickets"). Not a list of items, not a transaction id.
- date: the date on the receipt as YYYY-MM-DD, or null if none is legible.${dates.length ? ' The trip runs across these dates, so prefer whichever one matches: ' + dates.join(', ') + '. If the receipt date is not one of them, still return what the receipt says.' : ''}
- note: null when the receipt was clear. Otherwise ONE short sentence saying what was unclear and what you assumed, so it can be checked. Say it plainly, to a person.
- Never invent a value to fill a field. null is a real answer and is always better than a plausible number.`;

      try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': process.env.ANTHROPIC_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: 'claude-opus-5',
            max_tokens: 1000,
            messages: [{
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: mediaType, data: img.data } },
                { type: 'text', text: prompt },
              ],
            }],
          }),
        });
        if (!r.ok) {
          console.error('receipt read failed:', r.status, (await r.text()).slice(0, 300));
          res.status(502).json({ error: 'Could not read that receipt. Type the amount in instead.' });
          return;
        }
        const data = await r.json();
        // claudeText, not content[0].text: a reply can lead with a thinking
        // block, and block zero then has no text at all.
        const text = claudeText(data);
        let parsed = null;
        try {
          parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
        } catch (parseErr) {
          console.error('receipt JSON unparseable:', text.slice(0, 300));
          res.status(502).json({ error: 'Could not read that receipt. Type the amount in instead.' });
          return;
        }
        // Handed back narrowed and validated. Whatever the model said, the
        // client only ever sees a shape it can put straight into the form.
        const amount = typeof parsed.amount === 'string' || typeof parsed.amount === 'number'
          ? String(parsed.amount).trim() : '';
        res.status(200).json({
          amount: /^\d+(\.\d{1,2})?$/.test(amount) ? amount : '',
          currency: parsed.currency === 'USD' ? 'USD' : 'EUR',
          description: typeof parsed.description === 'string' ? parsed.description.slice(0, 120) : '',
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || '')) ? parsed.date : null,
          note: typeof parsed.note === 'string' && parsed.note.trim() ? parsed.note.trim().slice(0, 200) : null,
        });
      } catch (e) {
        console.error('receipt read error:', e.message);
        res.status(502).json({ error: 'Could not read that receipt. Type the amount in instead.' });
      }
      return;
    }

    // Public and unauthenticated on purpose: it is reached by scanning a QR
    // code at a dinner table, and a PIN in front of that is friction with
    // nothing behind it. Writing is all it can do. Nothing here reads the list
    // back, so a scraper that finds the URL can add rows and learn nothing.
    if (body.action === 'agni_signup') {
      // A bot fills in every field it finds. A person never sees this one.
      if (String(body.website || '').trim()) { res.status(200).json({ ok: true }); return; }

      const name = String(body.name || '').trim().slice(0, 80);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 160);
      const device = String(body.device || '').trim().slice(0, 20);

      if (name.length < 2) { res.status(400).json({ error: 'Please put your name in.' }); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        res.status(400).json({ error: 'That email address does not look right.' });
        return;
      }

      // Upsert on the email, so scanning twice corrects a typo in the name
      // rather than failing with an error nobody at a dinner table can act on.
      // `on_conflict=email` is not optional. PostgREST resolves a conflict
      // against the PRIMARY KEY unless told otherwise, and the key here is a
      // generated id that is never supplied, so a second scan of the same
      // address hit the unique index and came back 500 rather than updating.
      // That is precisely the case the upsert exists for.
      const r = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/agni_testers?on_conflict=email`, {
          method: 'POST',
          headers: { ...SB_HDR(), Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ name, email, device }),
        });
      if (!r.ok) {
        res.status(500).json({ error: 'Could not save that. Try again in a moment.' });
        return;
      }
      res.status(200).json({ ok: true });
      return;
    }

    // A link the app can open for one client photo.
    //
    // The bucket is private -- these are pictures of other people's weddings
    // and children -- so nothing is readable by URL alone. The app asks for a
    // link when it draws the picture and the link stops working within the
    // hour.
    if (body.action === 'message-media-url') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Unauthorized' }); return; }
      const path = String(body.path || '');
      // Paths are written by the server as clientId/messageSid/index.ext.
      // Anything else, in particular anything containing .., is refused rather
      // than handed to the storage API to interpret.
      if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/\d+\.[a-z0-9]+$/.test(path)) {
        res.status(400).json({ error: 'Bad path' });
        return;
      }
      const url = await signedMediaUrl(path);
      if (!url) { res.status(404).json({ error: 'Could not sign that file' }); return; }
      res.status(200).json({ url });
      return;
    }

    if (body.action === 'db') {
      const path = String(body.path || '');
      const table = path.split(/[?/]/)[0];
      const method = String(body.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) { res.status(405).json({ error: 'Method not allowed' }); return; }
      // Full dashboard token: any allowed table. Family token: note + gigs only.
      // Trip token: the two trip tables and nothing else.
      const isFull = tokenValid(body.token);
      const isFamily = !isFull && familyTokenValid(body.token);
      const isTrip = !isFull && !isFamily && tripTokenValid(body.token);
      if (!isFull && !isFamily && !isTrip) { res.status(401).json({ error: 'Unauthorized' }); return; }
      if (isFamily && !familyAllowed(table, method)) { res.status(403).json({ error: 'Not allowed for this login' }); return; }
      if (isTrip && !tripAllowed(table)) { res.status(403).json({ error: 'Not allowed for this login' }); return; }
      if (isFull && !ALLOWED_TABLES.has(table)) { res.status(403).json({ error: 'Table not allowed: ' + table }); return; }

      const opts = {
        method,
        headers: {
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': body.prefer || 'return=representation',
        },
      };
      if (body.body !== undefined && body.body !== null && method !== 'GET' && method !== 'DELETE') {
        opts.body = JSON.stringify(body.body);
      }
      const sbRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, opts);
      const text = await sbRes.text();
      const cr = sbRes.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Content-Type', sbRes.headers.get('content-type') || 'application/json');
      res.status(sbRes.status).send(text);
      return;
    }

    // On-demand "wishes in the next 7 days" for the ShineBooking app (Shine, 2026-11-07).
    // A read-only preview of the same birthday/anniversary occasions the daily cron will
    // draft: it drafts NOTHING and sends NOTHING, just reports what's coming. Built from
    // the same occasionsFor() walk as occasion-drafts and the heads-up text, so a button
    // in the app can never disagree with what actually lands in Replies.
    if (body.action === 'upcoming-wishes') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Unauthorized' }); return; }
      const today = centralDateString(0);
      const bRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?select=id,client_id,client_name,client_email,event_type,event_date,status,intake_answers`, { headers: SB_HDR() });
      const bookings = await bRes.json();
      if (!Array.isArray(bookings)) { res.status(500).json({ error: 'Unexpected bookings response' }); return; }
      const items = [];
      for (let d = 0; d <= 7; d++) {
        const day = centralDateString(d);
        const next = centralDateString(d + 1);
        for (const b of bookings) {
          const st = String(b.status || '').toLowerCase();
          if (st === 'lost' || st === 'cancelled') continue;
          for (const o of occasionsFor(b, day, next)) {
            items.push({ date: day, kind: o.kind, subject: o.subject, text: o.text, client: b.client_name || '', clientId: b.client_id || null });
          }
        }
      }
      res.status(200).json({ today, count: items.length, items });
      return;
    }

    // Song lyrics from the client's questionnaire (Shine, 2026-12-02), for a 2 to 2.5 minute song he makes in
    // Suno. Read-only: writes nothing to the booking and sends nothing to the client. The app saves the text
    // (Desktop on the Mac). Pressed again, it writes a fresh version.
    if (body.action === 'song-lyrics') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Unauthorized' }); return; }
      const clientId = String(body.clientId || '');
      if (!/^[0-9a-f-]{36}$/i.test(clientId)) { res.status(400).json({ error: 'clientId required' }); return; }
      if (!process.env.ANTHROPIC_KEY) { res.status(500).json({ error: 'ANTHROPIC_KEY is not set on the server.' }); return; }
      const bRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?client_id=eq.${clientId}&select=client_name,event_type,intake_answers&order=created_at.desc&limit=1`, { headers: SB_HDR() });
      const b = (await bRes.json())?.[0];
      if (!b || !b.intake_answers || !Object.keys(b.intake_answers).length) {
        res.status(404).json({ error: 'No questionnaire answers on this booking yet.' }); return;
      }
      const prompt = buildPrompt({ eventType: b.event_type, clientName: b.client_name, answers: b.intake_answers });
      let song = null, lastErr = '';
      // Newest model first; the older one only if the newer is refused by the account.
      for (const model of ['claude-opus-5-5', 'claude-opus-5']) {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] }),
        });
        if (!r.ok) { lastErr = `${model} ${r.status} ${(await r.text()).slice(0, 200)}`; if (r.status === 404 || r.status === 400) continue; break; }
        song = parseReply(claudeText(await r.json()));
        if (song) break;
        lastErr = `${model}: reply was not usable lyrics`;
      }
      if (!song) { console.error('song-lyrics failed:', lastErr); res.status(502).json({ error: 'Could not write the lyrics. Try again.' }); return; }
      // Named for the guest of honor when the questionnaire gives one ("Isabell - song lyrics.txt").
      const ia = b.intake_answers || {};
      const who = String(ia.q_honoree || ia.q_bride_name || b.client_name || '').trim();
      res.status(200).json({ ...song, who, text: asText(song, who) });
      return;
    }

    // Delete a client + its messages/bookings (was api/delete-client.js; merged here
    // and now token-protected). FK order: messages -> bookings -> client.
    if (body.action === 'delete-client') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Unauthorized' }); return; }
      const clientId = body.clientId;
      if (!clientId) { res.status(400).json({ error: 'clientId required' }); return; }
      const h = {
        'apikey': process.env.SUPABASE_SECRET_KEY,
        'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
      };
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${clientId}`, { method: 'DELETE', headers: h });
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?client_id=eq.${clientId}`, { method: 'DELETE', headers: h });
      const delRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}`, {
        method: 'DELETE', headers: { ...h, 'Prefer': 'return=representation' }
      });
      if (!delRes.ok) {
        const t = await delRes.text();
        console.error('Client delete failed:', t);
        res.status(500).json({ error: 'Failed to delete client: ' + t });
        return;
      }
      res.status(200).json({ deleted: true });
      return;
    }

    // Register (or refresh) an APNs device token for push notifications. Gated
    // on the dashboard token so only the signed-in app can register a device.
    // Upsert on the token itself so re-registering the same device is idempotent.
    if (body.action === 'register-push') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Unauthorized' }); return; }
      const deviceToken = String(body.deviceToken || '').trim();
      if (!deviceToken) { res.status(400).json({ error: 'deviceToken required' }); return; }
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/device_tokens?on_conflict=token`, {
        method: 'POST',
        headers: {
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates',
        },
        body: JSON.stringify([{
          token: deviceToken,
          platform: body.platform || 'ios',
          environment: body.environment || 'sandbox',
          last_seen: new Date().toISOString(),
        }]),
      });
      res.status(200).json({ success: true });
      return;
    }

    res.status(400).json({ error: 'Unknown action' });
    return;
  }

  function normalizeTime(value) {
    if (!value) return value;
    const match = String(value).trim().match(/^(\d{1,2})(?::(\d{1,2}))?/);
    if (!match) return value;
    let hours = parseInt(match[1], 10);
    let minutes = match[2] !== undefined ? parseInt(match[2], 10) : 0;
    if (isNaN(hours)) return value;
    if (isNaN(minutes)) minutes = 0;
    hours = Math.min(Math.max(hours, 0), 23);
    minutes = Math.min(Math.max(minutes, 0), 59);
    return String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  }

  try {
    const { bid, mode } = req.query;

    if (mode === 'send-reminders') {
      return await sendReminders(req, res);
    }

    if (mode === 'send-weekly-summary') {
      return await sendWeeklySummary(req, res);
    }

    if (mode === 'occasion-drafts') {
      return await occasionDrafts(req, res);
    }

    if (!bid) {
      res.status(400).json({ error: 'Missing booking id' });
      return;
    }

    const fetchBooking = async (id) => {
      const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${id}&limit=1`, {
        headers: {
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
        }
      });
      const rows = await r.json();
      return Array.isArray(rows) ? rows[0] : null;
    };
    let booking = await fetchBooking(bid);
    // A merged-away booking: an old link still opens the booking it was merged into.
    if (!booking) {
      const merged = await resolveBookingId(bid);
      if (merged && merged !== bid) booking = await fetchBooking(merged);
    }

    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    const answers = booking.intake_answers || {};

    // mode=full -> for intake.html (name + event type + event date + any previously saved answers)
    if (mode === 'full') {
      res.status(200).json({
        clientName: booking.client_name,
        eventType: booking.event_type,
        eventDate: booking.event_date || '',
        savedAnswers: answers
      });
      return;
    }

    // mode=contract -> for the contract review modal in dashboard
    if (mode === 'contract') {
      res.status(200).json({
        bookingId: booking.id,
        clientName: booking.client_name,
        clientEmail: booking.client_email,
        eventType: booking.event_type,
        fee: booking.fee,
        venueAddress: booking.venue_address || answers.q_address || '',
        eventDate: answers.q_event_date || booking.event_date || '',
        startTime: normalizeTime(booking.start_time || answers.q_start_time || ''),
        indoorOutdoor: answers.q_indoor_outdoor || '',
        guests: answers.q_guests || ''
      });
      return;
    }

    // mode=invoice -> for invoice-view.html (stable client-facing invoice/pay link)
    if (mode === 'invoice') {
      res.status(200).json({
        clientId: booking.client_id,
        clientEmail: booking.client_email,
        clientName: booking.client_name,
        fee: booking.fee,
        depositPaid: !!booking.deposit_paid,
        paidInFull: !!booking.paid_in_full,
        paymentAmount: booking.payment_amount || null,
        eventDate: booking.event_date,
        eventTitle: booking.event_title,
        venueAddress: booking.venue_address,
        // The invoice as last sent from the app (api/invoice action=send-link),
        // so a short bid-only link shows exactly that invoice.
        invoiceData: booking.invoice_data || null
      });
      return;
    }

    // mode=answers -> for dashboard "View answers" modal
    if (mode === 'answers') {
      res.status(200).json({
        clientName: booking.client_name,
        eventType: booking.event_type,
        intakeCompletedAt: booking.intake_completed_at,
        answers: answers
      });
      return;
    }

    // default mode -> for contract.html signing page
    const eventDateFormatted = booking.event_date
      ? new Date(booking.event_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
      : 'TBD';

    res.status(200).json({
      clientName: booking.client_name,
      venueAddress: booking.venue_address,
      eventTitle: booking.event_title,
      eventDate: eventDateFormatted,
      startTime: booking.start_time,
      duration: booking.duration,
      fee: booking.fee,
      todayDate: new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    });

  } catch(e) {
    console.error('get-booking error:', e);
    res.status(500).json({ error: e.message });
  }
}
