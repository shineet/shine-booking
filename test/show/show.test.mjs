// node test/show/show.test.mjs
import assert from 'node:assert/strict';
import { cleanPresets, DEFAULT_PRESETS, jobVoice, KARAOKE, uploadPath, isStoreUrl, newest, versionName, applyWorkerUpdate } from '../../lib/show-store.js';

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
  assert.equal(p[0].vocal, 'any'); assert.equal(p[0].length, '2:30');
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
console.log(`${n}/8 passed`);
