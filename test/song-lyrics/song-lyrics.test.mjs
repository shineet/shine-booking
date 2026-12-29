// node test/song-lyrics/song-lyrics.test.mjs
import assert from 'node:assert/strict';
import { answerLines, buildPrompt, parseReply, asText, chatGPTPrompt, parsePastedLyrics, cleanNotes } from '../../lib/song-lyrics.js';

let n = 0; const ok = (name, f) => { f(); n++; console.log('ok', name); };
const answers = {
  q_honoree: 'Maya', q_bride_name: 'Maya Lopez', q_vips: 'Sis Ana, college roommate Jo', q_trivia_bride: 'Loves karaoke, once fell into a pool at a wedding',
  q_exclude: 'her ex, her job', q_address: '123 Main St', q_start_time: '8 PM', q_photo_bride: 'https://example.com/p.jpg', q_vibe: 'loud and silly', q_empty: '',
};
ok('logistics, photos and empties left out', () => {
  const t = answerLines(answers).join('\n');
  assert(!t.includes('123 Main') && !t.includes('8 PM') && !t.includes('example.com') && !t.includes('empty'));
  assert(t.includes('Maya Lopez') && t.includes('karaoke') && t.includes('Sis Ana'));
});
ok('topics to avoid come last and are marked', () => {
  const l = answerLines(answers); assert(l.at(-1).startsWith('TOPICS TO AVOID') && l.at(-1).includes('her ex'));
});
ok('prompt asks for Suno tags, length and JSON', () => {
  const p = buildPrompt({ eventType: 'Bachelorette Party', clientName: 'Jo', answers });
  assert(p.includes('[Chorus]') && p.includes('never over 3 minutes') && p.includes('about 2:45') && p.includes('Bachelorette Party') && p.includes('JSON only'));
});
const lyrics = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
ok('reads a fenced JSON reply and strips em dashes', () => {
  const s = parseReply('```json\n' + JSON.stringify({ title: 'Maya — Queen', style: 'upbeat pop', lyrics: '[Verse 1]\n' + lyrics }) + '\n```');
  assert.equal(s.title, 'Maya, Queen'); assert(s.lyrics.startsWith('[Verse 1]'));
});
ok('too short or broken replies are refused', () => {
  assert.equal(parseReply('{"title":"x","style":"y","lyrics":"too short"}'), null);
  assert.equal(parseReply('not json'), null); assert.equal(parseReply(''), null);
});
ok('text file has title, style and lyrics', () => {
  const t = asText({ title: 'T', style: 'S', lyrics: 'L' }, 'Jo'); assert(t.startsWith('T\nFor Jo') && t.includes('Suno style:\nS') && t.includes('Lyrics:\nL'));
});
ok('sing-along rules and a chosen style reach the prompt', () => {
  const p = buildPrompt({ eventType: 'Birthday', answers, preset: { name: 'Hip hop', style: 'boom bap, 92 bpm' } });
  assert(p.includes('WORD FOR WORD') && p.includes('short lines') && p.includes('"Hip hop" (boom bap, 92 bpm)'));
  assert(!buildPrompt({ answers }).includes('already chosen'));
});
ok('a duet asks for singer tags', () => {
  assert(buildPrompt({ answers, preset: { name: 'Duet', style: 'duet, pop', duet: true } }).includes('[Chorus: All]'));
  assert(!buildPrompt({ answers, preset: { name: 'Pop', style: 'pop' } }).includes('DUET'));
});
ok('contact details never reach a prompt, dates do', () => {
  const t = answerLines({ q_client_phone: '512 555 0100', q_email: 'a@b.co', q_misc: '+1 (512) 555-0100', q_note: 'jo@x.com', q_honoree_dob: '1980-05-12' }).join('\n');
  assert(!t.includes('555') && !t.includes('@')); assert(t.includes('1980-05-12'));
});
ok('ChatGPT prompt says it is for the show, keeps the rules, first name only', () => {
  const p = chatGPTPrompt({ eventType: 'Birthday', clientName: 'Jo Smith', answers, preset: { name: 'Hip hop', style: 'boom bap', length: '2:30' } });
  assert(p.includes('mentalist') && p.includes('karaoke') && p.includes('WORD FOR WORD') && p.includes('Hip hop, boom bap') && p.includes('about 2:30') && p.includes('never over 3 minutes'));
  assert(p.includes('booked by Jo)') && !p.includes('Smith') && !p.includes('123 Main') && p.includes('Title:'));
});
ok('pasted ChatGPT reply: title, style and lyrics picked out, chatter dropped', () => {
  const r = parsePastedLyrics('Here you go!\n\n**Title:** "Maya — Queen"\n**Style:** upbeat pop, female vocals\n\n[Verse 1]\n' + lyrics);
  assert.equal(r.title, 'Maya, Queen'); assert.equal(r.style, 'upbeat pop, female vocals'); assert(r.lyrics.startsWith('[Verse 1]'));
  const own = parsePastedLyrics('[Chorus]\n' + lyrics); assert.equal(own.title, ''); assert.equal(own.style, '');
  assert.equal(parsePastedLyrics('la la la'), null);
});
ok('extra instructions from Shine reach both prompts, cleaned, and lose to topics to avoid', () => {
  const notes = 'Mention her new puppy Biscuit — she loves him. Make the chorus about Austin.';
  const p = buildPrompt({ eventType: 'Birthday', answers, notes });
  assert(p.includes('Extra instructions from Shine') && p.includes('puppy Biscuit, she loves him') && !p.includes('—'));
  assert(p.includes('except the topics to avoid'));
  assert(p.indexOf('Extra instructions') > p.indexOf('TOPICS TO AVOID') && p.indexOf('Extra instructions') < p.indexOf('How to write it'));
  assert(!buildPrompt({ answers }).includes('Extra instructions'));
  assert(!buildPrompt({ answers, notes: '   ' }).includes('Extra instructions'));
  const c = chatGPTPrompt({ answers, notes }); assert(c.includes('Extra instructions from me') && c.includes('Biscuit'));
  assert.equal(cleanNotes('x'.repeat(5000)).length, 2000);
});
console.log(`${n}/12 passed`);

// Aura's Song tile (2026-12-28): a 2-minute song is shorter and has no pre-choruses; the personal prompt uses his words only.
{
  const { lengthRule, structure, personalPrompt } = await import('../../lib/song-lyrics.js');
  const assert = (await import('node:assert/strict')).default;
  assert.match(lengthRule({ length: '2:00' }), /150 to 190 words/);
  assert.match(lengthRule({ length: '2:45' }), /230 to 300 words/);
  assert.ok(!structure({ length: '2:00' }).includes('Pre-Chorus'));
  assert.ok(structure({ length: '2:45' }).includes('Pre-Chorus'));
  const p = personalPrompt({ details: 'For Arun and Bindu, 25 years married — they met in Kochi', preset: { name: 'Pop', style: 'pop', length: '2:00' } });
  assert.ok(p.includes('Arun and Bindu') && !p.includes('—') && !p.includes('questionnaire'));
  console.log('song tile prompts ok');
}
