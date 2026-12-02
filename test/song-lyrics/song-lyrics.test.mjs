// node test/song-lyrics/song-lyrics.test.mjs
import assert from 'node:assert/strict';
import { answerLines, buildPrompt, parseReply, asText } from '../../lib/song-lyrics.js';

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
  assert(p.includes('[Chorus]') && p.includes('2 to 2.5 minute') && p.includes('Bachelorette Party') && p.includes('JSON only'));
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
console.log(`${n}/8 passed`);
