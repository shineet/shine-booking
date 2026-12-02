// node test/show/show.test.mjs
import assert from 'node:assert/strict';
import { cleanPresets, DEFAULT_PRESETS, jobVoice, KARAOKE, sunoSongId, isSunoShortLink, useOwnSong, uploadPath, isStoreUrl, newest, versionName, applyWorkerUpdate } from '../../lib/show-store.js';

let n = 0; const ok = (name, f) => { f(); n++; console.log('ok', name); };
const B = '3f1c2b9a-1111-4222-8333-444455556666';
const HOST = 'abc123.public.blob.vercel-storage.com';

ok('default presets are clean as they are', () => {
  assert.deepEqual(cleanPresets(DEFAULT_PRESETS), DEFAULT_PRESETS);
  assert(DEFAULT_PRESETS.some((p) => p.name === 'Bollywood romantic') && DEFAULT_PRESETS.some((p) => p.name === 'Hip hop'));
});
ok('presets: blanks dropped, ids made, vocal and length checked', () => {
  const p = cleanPresets([{ name: 'Reggae Sunsplash', style: 'roots reggae', vocal: 'robot', length: '9' }, { name: '', style: 'x' }, { name: 'Reggae Sunsplash', style: 'dub' }]);
  assert.equal(p.length, 2); assert.equal(p[0].id, 'reggae-sunsplash'); assert.equal(p[1].id, 'reggae-sunsplash-2');
  assert.equal(p[0].vocal, 'any'); assert.equal(p[0].length, '2:45');
  assert.equal(cleanPresets([{ name: 'x', style: 'y', length: '4:10' }])[0].length, '3:00');
  assert.equal(cleanPresets('nope'), null);
});
ok('upload paths per kind', () => {
  assert.equal(uploadPath({ kind: 'photo', bookingId: B, contentType: 'image/jpeg' }).pathname, `shows/${B}/photo.jpg`);
  assert.equal(uploadPath({ kind: 'lrc', bookingId: B, contentType: 'text/plain' }).pathname, `shows/${B}/song.lrc`);
  assert.equal(uploadPath({ kind: 'review-music', contentType: 'audio/mpeg' }).pathname, 'media/review-music.mp3');
  assert(uploadPath({ kind: 'photo', bookingId: 'x', contentType: 'image/jpeg' }).error);
  assert(uploadPath({ kind: 'photo', bookingId: B, contentType: 'text/html' }).error);
  assert(uploadPath({ kind: 'script', bookingId: B, contentType: 'image/jpeg' }).error);
});
ok('only store links are accepted', () => {
  assert(isStoreUrl(`https://${HOST}/shows/x.mp3`));
  assert(isStoreUrl(`https://${HOST}/a.mp3`, HOST));
  assert(!isStoreUrl('https://other.public.blob.vercel-storage.com/a.mp3', HOST));
  assert(!isStoreUrl('https://evil.com/a.mp3')); assert(!isStoreUrl('http://' + HOST + '/a')); assert(!isStoreUrl('junk'));
});
ok('newest version wins', () => {
  const a = versionName('docs/job/k'); const b = 'docs/job/k/999999999999999-ffff.json';
  assert.equal(newest([{ pathname: a }, { pathname: b }]).pathname, b);
  assert.equal(newest([]), null);
  assert.match(a, /^docs\/job\/k\/\d{15}-[0-9a-f]{8}\.json$/);
});
const job = { id: 'j', status: 'queued', takes: [], mp3_url: null, lrc_url: null, error: null };
ok('worker: making, then takes, then ready', () => {
  let r = applyWorkerUpdate(job, { status: 'making' }); assert.equal(r.job.status, 'making');
  assert(applyWorkerUpdate(job, { status: 'takes_ready' }).error, 'takes_ready without takes');
  r = applyWorkerUpdate(r.job, { status: 'takes_ready', takes: [{ id: 'a', url: 'https://suno.com/song/a', audio_url: 'https://cdn1.suno.ai/a.mp3', duration: '149' }, { id: 'b' }] });
  assert.equal(r.job.takes.length, 2); assert.equal(r.job.takes[0].duration, 149);
  assert(applyWorkerUpdate(r.job, { status: 'ready' }).error, 'ready without files');
  assert(applyWorkerUpdate(r.job, { status: 'ready', mp3_url: 'https://evil.com/a.mp3', lrc_url: 'https://evil.com/a.lrc' }).error);
  r = applyWorkerUpdate(r.job, { status: 'ready', mp3_url: `https://${HOST}/s.mp3`, lrc_url: `https://${HOST}/s.lrc` }, HOST);
  assert.equal(r.job.status, 'ready');
});
ok('worker: bad status refused, failure keeps its error, recovery clears it', () => {
  assert(applyWorkerUpdate(job, { status: 'done' }).error);
  const f = applyWorkerUpdate(job, { status: 'failed', error: 'Suno said no' }).job; assert.equal(f.error, 'Suno said no');
  assert.equal(applyWorkerUpdate(f, { status: 'making' }).job.error, null);
});
ok('every preset carries the karaoke wording after its genre; duet goes out as any', () => {
  for (const p of DEFAULT_PRESETS) assert(p.style.includes(KARAOKE) && !p.style.startsWith('karaoke'), p.name);
  const d = jobVoice(DEFAULT_PRESETS.find((p) => p.vocal === 'duet'));
  assert.equal(d.vocal, 'any'); assert(d.duet && d.style.startsWith('duet, female lead vocal'));
  const old = jobVoice({ style: 'reggae', vocal: 'duet' });
  assert(old.style.startsWith('duet,') && old.style.includes(KARAOKE));
  assert.equal(jobVoice({ style: 'reggae', vocal: 'male' }).style, `reggae, ${KARAOKE}`);
  assert.equal(cleanPresets([{ name: 'D', style: 's', vocal: 'duet' }])[0].vocal, 'duet');
});
ok('Suno links: song pages read, others refused, short links spotted', () => {
  const id = '3382d1ea-f04f-4194-806a-b5637f5d4b9c';
  assert.equal(sunoSongId(`https://suno.com/song/${id}?sh=abc`), id);
  assert.equal(sunoSongId(`https://app.suno.ai/song/${id.toUpperCase()}`), id);
  assert.equal(sunoSongId(`https://evil.com/song/${id}`), null); assert.equal(sunoSongId('nonsense'), null);
  assert(isSunoShortLink('https://suno.com/s/AbC123')); assert(!isSunoShortLink('https://suno.com/song/x'));
});
ok('own Suno song becomes the chosen take and goes to finalising', () => {
  const id = 'aaaaaaaa-1111-4222-8333-444455556666';
  const j = useOwnSong({ status: 'ready', takes: [{ id: 't1' }, { id: 't2' }], chosen_take: 't1', mp3_url: 'old' }, id);
  assert.equal(j.status, 'finalising'); assert.equal(j.chosen_take, id); assert.equal(j.takes.length, 3);
  assert(j.takes[2].from_link && j.takes[2].url.endsWith(id)); assert.equal(j.mp3_url, 'old');
  assert.equal(useOwnSong(j, id).takes.length, 3, 'same link twice is one take');
});
ok('worker may replace the lyrics, never with nothing', () => {
  assert.equal(applyWorkerUpdate(job, { lyrics: '[Verse]\nnew words' }).job.lyrics, '[Verse]\nnew words');
  assert(applyWorkerUpdate(job, { lyrics: '  ' }).error);
});
console.log(`${n}/11 passed`);
