// node test/show/short-links.test.mjs
import assert from 'node:assert/strict';
import { cleanLinks, resolve, slugProblem, cleanDestination, DEFAULT_LINKS } from '../../lib/short-links.js';

let n = 0; const ok = (name, f) => { f(); n++; console.log('ok', name); };
ok('default instagram link is clean', () => assert.deepEqual(cleanLinks(DEFAULT_LINKS).links, DEFAULT_LINKS));
ok('slug tidied: case, slashes, spaces', () => {
  const { links } = cleanLinks([{ slug: ' /Karaoke Night/ ', destination: 'mindgames.fly.dev' }]);
  assert.equal(links[0].slug, 'karaoke-night'); assert.equal(links[0].destination, 'https://mindgames.fly.dev/');
});
ok('reserved page names refused', () => { assert(slugProblem('about')); assert(slugProblem('colors')); assert(slugProblem('houston-corporate-mentalist')); assert.equal(slugProblem('instagram'), null); });
ok('bad names refused', () => { assert(slugProblem('')); assert(slugProblem('a/b')); assert(slugProblem('-x')); assert(slugProblem('x'.repeat(41))); });
ok('destinations: web only', () => {
  assert.equal(cleanDestination('javascript:alert(1)'), null); assert.equal(cleanDestination('ftp://x.com'), null);
  assert.equal(cleanDestination('localhost'), null); assert.equal(cleanDestination(''), null);
  assert.equal(cleanDestination('http://x.com/a?b=1'), 'http://x.com/a?b=1');
});
ok('any bad row is reported, duplicates too', () => {
  const r = cleanLinks([{ slug: 'a', destination: 'x.com' }, { slug: 'a', destination: 'y.com' }, { slug: 'faq', destination: 'z.com' }, { slug: 'b', destination: 'nope' }]);
  assert.equal(r.links.length, 1); assert.equal(r.errors.length, 3);
});
ok('resolve by tidied slug', () => { assert.equal(resolve(DEFAULT_LINKS, 'Instagram/'), DEFAULT_LINKS[0].destination); assert.equal(resolve(DEFAULT_LINKS, 'nope'), null); });
ok('not a list', () => assert.equal(cleanLinks('x').links, null));
console.log(`${n} passed`);
