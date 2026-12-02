// Song lyrics from a client's questionnaire (Shine, 2026-12-02): "take all the answers and create song lyrics
// for a 2 to 2.5 minute song that I can create in Suno". Pressed from the ShineBooking app on a booking's
// intake answers. Nothing here sends anything to the client: Shine makes the song in Suno himself.
//
// Pure: builds the prompt and reads the reply, so the shape is tested without calling Claude
// (test/song-lyrics/song-lyrics.test.mjs).

// Fields that are not about the people: logistics, photos, AV. Left out so the song never sings an address,
// a start time or a power socket.
const SKIP = new Set([
  'q_event_date', 'q_start_time', 'q_guests', 'q_address', 'q_indoor_outdoor', 'q_room_type', 'q_av_available',
  'q_av_contact', 'q_power', 'q_clear_area', 'q_show_space', 'q_seating', 'q_accessibility', 'q_day_contact',
  'q_other_entertainment', 'q_resident_count', 'q_kids_present', 'q_participation',
]);

// Readable labels for the answers that matter; anything else keeps its key without the q_ prefix.
const LABELS = {
  q_honoree: 'Guest of honor', q_bride_name: "Bride's full name", q_groom_name: "Groom's name",
  q_honoree_dob: 'Birthday', q_groom_dob: "Groom's birthday", q_wedding_date: 'Wedding date',
  q_vips: 'Important people at the party', q_vibe: 'The vibe they want', q_trivia_bride: 'About the bride',
  q_trivia_groom: 'About the groom', q_trivia: 'About the guest of honor', q_trivia_spouse: 'About the spouse',
  q_spouse: 'Spouse', q_marriage_date: 'Marriage date', q_inside_jokes: 'Inside jokes', q_crowd: 'The crowd',
  q_theme: 'Theme', q_occasion: 'Occasion', q_special_day: 'Why the day is special', q_special_attention: 'Special attention',
  q_baby_name: 'Baby name', q_home_story: 'Story of the home', q_year_recap: 'The year', q_goal: 'Goal',
  q_anything_else: 'Anything else', q_exclude: 'TOPICS TO AVOID',
};

function isPhoto(key, value) {
  return key.startsWith('q_photo') || /^https?:\/\/\S+$/i.test(String(value).trim());
}

/// The answers as labelled lines, logistics and photos left out. Avoid-topics always last, so they stand out.
export function answerLines(answers) {
  const out = [];
  let avoid = null;
  for (const [k, v] of Object.entries(answers || {})) {
    if (v === null || v === undefined) continue;
    const s = (Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)).trim();
    if (!s || SKIP.has(k) || isPhoto(k, s)) continue;
    if (k === 'q_exclude') { avoid = s; continue; }
    out.push(`${LABELS[k] || k.replace(/^q_/, '').replace(/_/g, ' ')}: ${s}`);
  }
  if (avoid) out.push(`TOPICS TO AVOID (never mention these, not even as a joke): ${avoid}`);
  return out;
}

export function buildPrompt({ eventType, clientName, answers, preset }) {
  const lines = answerLines(answers);
  const styleLine = preset && preset.style
    ? `\nThe music style is already chosen: "${preset.name || 'custom'}" (${preset.style}). Write lyrics that fit that genre's feel, rhythm and phrasing.\n`
      + (preset.duet ? `It is a DUET: a female lead and a male voice, with everyone on the chorus. Name the singer in each section tag, e.g. [Verse 1: Female], [Pre-Chorus: Male], [Chorus: All], [Bridge: Female and Male], and give the male voice some lines of his own.\n` : '')
    : '';
  return `Write song lyrics for a custom party song. A live entertainer will make the song in Suno and play it at the party, with the words on every guest's phone karaoke-style, so the whole room sings along about the guest of honor.

The event: ${eventType || 'a party'}${clientName ? ` (booked by ${clientName})` : ''}.
${styleLine}
What the client told us in the questionnaire:
${lines.length ? lines.join('\n') : '(no personal answers)'}

How to write it:
- Length: a 2 to 2.5 minute song. Structure: [Intro] (2 lines), [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Pre-Chorus], [Chorus], [Bridge], [Final Chorus], [Outro]. About 200 to 250 words in all. Use those section tags exactly, in square brackets, each on its own line, because Suno reads them.
- Built for a room to sing along, reading the words off a phone: short lines (about 4 to 8 words), simple words, one idea per line. The chorus is 4 lines, uses the guest of honor's name, and repeats WORD FOR WORD every time it comes back, so by the second chorus everyone knows it. A short catchy hook line the room can shout.
- Make it about THESE people. Work in real details from the answers in the verses: names of friends, stories, hobbies, inside jokes. Specific beats generic every time.
- Fun and warm. Playful teasing is fine; nothing mean, crude or embarrassing beyond what the client clearly offered as a fun story. Clean enough to play with family in the room.
- Never mention anything listed under topics to avoid.
- Do not invent facts that are not in the answers (no made-up names, places or stories). If an answer is thin, write warmly in general terms instead.
- No em dashes anywhere.

Reply with JSON only, no other text:
{"title": "<a short song title>", "style": "<a Suno style prompt under 200 characters: genre, tempo, vocal (e.g. female pop vocals), mood, instruments>", "lyrics": "<the full lyrics with section tags, lines separated by \\n>"}`;
}

/// The model's reply as { title, style, lyrics }, or null when it is not usable.
export function parseReply(text) {
  if (!text) return null;
  const raw = String(text).replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj;
  try { obj = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  // A long dash becomes a comma, with the spaces around it absorbed (Shine never wants em dashes).
  const clean = (s) => String(s || '').replace(/[ \t]*—[ \t]*/g, ', ').replace(/–/g, '-').trim();
  const lyrics = clean(obj.lyrics);
  if (lyrics.split(/\s+/).length < 60) return null;
  return { title: clean(obj.title) || 'Party Song', style: clean(obj.style).slice(0, 200), lyrics };
}

/// The file Shine pastes from: title, Suno style, then the lyrics.
export function asText({ title, style, lyrics }, who) {
  return `${title}${who ? `\nFor ${who}` : ''}\n\nSuno style:\n${style}\n\nLyrics:\n${lyrics}\n`;
}
