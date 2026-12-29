// Song lyrics from a client's questionnaire (Shine, 2026-12-02): "take all the answers and create song lyrics
// for a 2 to 2.5 minute song (now 2.5 to 3 minutes, never over 3: Shine 2026-12-02) that I can create in Suno". Pressed from the ShineBooking app on a booking's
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

// Contact details never go into a song or a prompt (the ChatGPT prompt leaves Shine's hands): any phone,
// email or address field, and any answer that is just an email or a phone number.
function isContact(key, value) {
  if (/phone|email|address|contact|mobile|cell/i.test(key)) return true;
  const v = String(value).trim();
  if (/^\S+@\S+\.\S+$/.test(v)) return true;
  // A phone number: 10+ digits and nothing else. Not a date (1980-05-12 has only 8 digits).
  return /^\+?[\d\s().-]+$/.test(v) && v.replace(/\D/g, '').length >= 10;
}

/// The answers as labelled lines, logistics and photos left out. Avoid-topics always last, so they stand out.
export function answerLines(answers) {
  const out = [];
  let avoid = null;
  for (const [k, v] of Object.entries(answers || {})) {
    if (v === null || v === undefined) continue;
    const s = (Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)).trim();
    if (!s || SKIP.has(k) || isPhoto(k, s) || isContact(k, s)) continue;
    if (k === 'q_exclude') { avoid = s; continue; }
    out.push(`${LABELS[k] || k.replace(/^q_/, '').replace(/_/g, ' ')}: ${s}`);
  }
  if (avoid) out.push(`TOPICS TO AVOID (never mention these, not even as a joke): ${avoid}`);
  return out;
}

/// The length line both writers use (Shine, 2026-12-02: "around 2.5 minutes to 3 minutes max"). Suno has no
/// length setting; the word count sets it, so the words are capped too.
export function lengthRule(preset) {
  const target = preset && /^\d:\d\d$/.test(String(preset.length || '')) ? preset.length : '2:45';
  // A short song (Aura's Song tile, Shine 2026-12-28: "I will cut the song to about 2 minutes"): fewer words.
  if (isShort(preset)) return `about ${target} long and never over ${target}. About 150 to 190 words in all, no more`;
  return `about ${target} long, between 2.5 and 3 minutes and never over 3 minutes. About 230 to 300 words in all, no more`;
}
const isShort = (preset) => { const m = /^(\d+):(\d\d)$/.exec(String(preset?.length || '')); return !!m && Number(m[1]) * 60 + Number(m[2]) <= 135; };
/// The parts in order. A short song leaves out the pre-choruses.
export function structure(preset) {
  return isShort(preset)
    ? '[Intro], [Verse 1], [Chorus], [Verse 2], [Chorus], [Bridge], [Final Chorus], [Outro]'
    : '[Intro], [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Pre-Chorus], [Chorus], [Bridge], [Final Chorus], [Outro]';
}

/// Shine's own words for this song, typed in the app's "Extra instructions" box (Shine, 2026-12-23: "whatever i
/// type in the text box will be additional information on top of the details it already got"). They come from him,
/// not the client, so they lead: they win over the default writing rules, but never over the topics to avoid.
export function cleanNotes(notes) {
  return String(notes || '').replace(/\r\n?/g, '\n').replace(/[ \t]*—[ \t]*/g, ', ').trim().slice(0, 2000);
}
function notesBlock(notes) {
  const n = cleanNotes(notes);
  return n ? `\nExtra instructions from Shine, the entertainer (extra facts and wishes on top of the questionnaire; follow them, and where they differ from the writing rules below, they win, except the topics to avoid):\n${n}\n` : '';
}

export function buildPrompt({ eventType, clientName, answers, preset, notes }) {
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
${notesBlock(notes)}
How to write it:
- Length: a song ${lengthRule(preset)}. Structure: ${structure(preset).replace('[Intro]', '[Intro] (2 lines)')}. Use those section tags exactly, in square brackets, each on its own line, because Suno reads them.
- Built for a room to sing along, reading the words off a phone: short lines (about 4 to 8 words), simple words, one idea per line. The chorus is 4 lines, uses the guest of honor's name, and repeats WORD FOR WORD every time it comes back, so by the second chorus everyone knows it. A short catchy hook line the room can shout.
- Make it about THESE people. Work in real details from the answers in the verses: names of friends, stories, hobbies, inside jokes. Specific beats generic every time.
- Fun and warm. Playful teasing is fine; nothing mean, crude or embarrassing beyond what the client clearly offered as a fun story. Clean enough to play with family in the room.
- Never mention anything listed under topics to avoid.
- Do not invent facts that are not in the answers or Shine's instructions (no made-up names, places or stories). If an answer is thin, write warmly in general terms instead.
- No em dashes anywhere.

Reply with JSON only, no other text:
{"title": "<a short song title>", "style": "<a Suno style prompt under 200 characters: genre, tempo, vocal (e.g. female pop vocals), mood, instruments>", "lyrics": "<the full lyrics with section tags, lines separated by \\n>"}`;
}

/// A song Shine makes for himself in Aura's Song tile (2026-12-28): for friends, family or an occasion, not a show.
/// His own description is the only source of facts. Same reply shape as buildPrompt.
export function personalPrompt({ details, preset }) {
  const d = cleanNotes(details);
  const styleLine = preset && preset.style
    ? `\nThe music style is already chosen: "${preset.name || 'custom'}" (${preset.style}). Write lyrics that fit that genre's feel, rhythm and phrasing.\n`
      + (preset.duet ? `It is a DUET: a female lead and a male voice, with everyone on the chorus. Name the singer in each section tag, e.g. [Verse 1: Female], [Chorus: All], and give the male voice some lines of his own.\n` : '')
    : '';
  return `Write song lyrics for a personal song. Shine will make it in Suno, share it with the people it is about, and put it out with a music video and karaoke-style lyrics.
${styleLine}
What the song is about, in Shine's own words (the only facts you may use; follow his wishes):
${d}

How to write it:
- Length: a song ${lengthRule(preset)}. Structure: ${structure(preset).replace('[Intro]', '[Intro] (2 lines)')}. Use those section tags exactly, in square brackets, each on its own line, because Suno reads them.
- Easy to sing along: short lines (about 4 to 8 words), simple words, one idea per line. A 4-line chorus that repeats WORD FOR WORD every time it comes back, with a short catchy hook.
- Make it about THESE people: use the names, stories and details he gave. Specific beats generic.
- Warm and fun unless he asks for another mood. Nothing mean or crude, nothing sensitive he did not offer.
- Do not invent names, places or stories he did not give.
- No em dashes anywhere.

Reply with JSON only, no other text:
{"title": "<a short song title>", "style": "<a Suno style prompt under 200 characters: genre, tempo, vocal (e.g. female pop vocals), mood, instruments>", "lyrics": "<the full lyrics with section tags, lines separated by \\n>"}`;
}

/// The prompt Shine pastes into ChatGPT when he would rather write the lyrics there (Shine, 2026-12-02:
/// "open ChatGPT with all the details and a prompt to create lyrics and mention that it is for my show").
/// Same answers (contact details left out), same style and sing-along rules as the in-app writer; plain text
/// back, laid out so "Use my lyrics" can take the whole reply as pasted.
export function chatGPTPrompt({ eventType, clientName, answers, preset, notes }) {
  const lines = answerLines(answers);
  const first = String(clientName || '').trim().split(/\s+/)[0] || '';
  const style = preset && preset.style
    ? `Music style (already chosen): ${preset.name ? `${preset.name}, ` : ''}${preset.style}. Write lyrics that fit that genre's feel, rhythm and phrasing.\n`
      + (preset.duet ? `It is a DUET: a female lead and a male voice, with everyone on the chorus. Name the singer in each section tag, e.g. [Verse 1: Female], [Chorus: All], and give the male voice some lines of his own.\n` : '')
    : '';
  return `I'm Shine, a mentalist and magician. At my show I play a personalised song for the guest of honor, made in Suno, with the words on every guest's phone karaoke-style so the whole room sings along. Please write the lyrics for this one.

The event: ${eventType || 'a party'}${first ? ` (booked by ${first})` : ''}.
${style}
What the client told me in the questionnaire:
${lines.length ? lines.join('\n') : '(no personal answers)'}
${notesBlock(notes).replace('from Shine, the entertainer', 'from me')}
How to write it:
- A song ${lengthRule(preset)}. Parts: ${structure(preset)}. Section tags exactly like that, in square brackets, each on its own line, because Suno reads them.
- Easy for a room to sing reading off a phone: short lines (4 to 8 words), simple words, one idea per line. A 4-line chorus with the guest of honor's name that repeats WORD FOR WORD every time, and a short hook line the room can shout.
- Make it about these people, using real details from the answers. Do not invent names, places or stories that are not there.
- Fun and warm. Playful teasing is fine; nothing mean, crude or embarrassing, nothing sensitive (health, money, exes, family trouble), and never anything under topics to avoid. Clean enough for a family room.
- No em dashes.

Reply in exactly this layout and nothing else:
Title: <a short song title>
Style: <a Suno style prompt under 200 characters: genre, tempo, vocals, mood, instruments>

<the lyrics with section tags>`;
}

/// Lyrics Shine pasted: his own, or a ChatGPT reply in the layout above. Picks out an optional Title: and
/// Style: line, drops chat chatter around the song, and cleans dashes. Null when there is no song in it.
export function parsePastedLyrics(text) {
  let t = String(text || '').replace(/\r\n?/g, '\n').replace(/^```\w*\n?|\n?```\s*$/g, '').trim();
  let title = '', style = '';
  t = t.replace(/^\**\s*title\s*\**\s*:\s*(.+)$/im, (_, v) => { title = v; return ''; });
  t = t.replace(/^\**\s*(?:suno\s+)?style\s*\**\s*:\s*(.+)$/im, (_, v) => { style = v; return ''; });
  // A ChatGPT reply may open with "Here are your lyrics" before the first tag: start at the first [Section].
  const tag = t.search(/^\s*\[[^\]\n]{2,40}\]\s*$/m);
  if (tag > 0 && tag < 400) t = t.slice(tag);
  const clean = (s) => String(s || '').replace(/[ \t]*—[ \t]*/g, ', ').replace(/–/g, '-').replace(/\*\*/g, '').trim();
  const lyrics = clean(t).replace(/\n{3,}/g, '\n\n');
  if (lyrics.split(/\s+/).length < 30) return null;
  return { title: clean(title).replace(/^["']|["']$/g, '').slice(0, 80), style: clean(style).slice(0, 200), lyrics: lyrics.slice(0, 8000) };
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
