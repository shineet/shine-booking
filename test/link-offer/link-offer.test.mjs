// node test/link-offer/link-offer.test.mjs : the server's price for a pricing link equals what pricing.html shows.
import assert from 'node:assert/strict';
process.env.SUPABASE_SECRET_KEY = 'k';
const { offerPrice, signQuery, verifyQuery, canonical } = await import('../../lib/link-offer.js');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ok ', name); };
t('standard private cards (defaults and custom d1..d3)', () => {
  assert.equal(offerPrice('type=private', { category: 'private', tier: 'signature' }).price, 500);
  assert.equal(offerPrice('type=private&d1=1000&d2=1500&d3=2200', { category: 'private', tier: 'premium' }).price, 2200);
  assert.equal(offerPrice('type=corporate', { category: 'corporate', tier: 'deluxe' }).price, 1000);
  assert.equal(offerPrice('type=corporate', { category: 'private', tier: 'deluxe' }), null);          // not offered on this link
});
t('agreed single package with deposit percent and card fee (pricing.html rounding)', () => {
  const off = offerPrice('type=private&only=signature&price=1650&dep=30&sc=3', { category: 'private', tier: 'signature' });
  assert.deepEqual([off.price, off.baseDep, off.amount, off.sc], [1650, 495, 495, 0]);          // card fee off until approved
  process.env.CARD_FEE_APPROVED = '1';
  const o = offerPrice('type=private&only=signature&price=1650&dep=30&sc=3', { category: 'private', tier: 'signature' });
  assert.deepEqual([o.price, o.baseDep, o.amount], [1650, 495, 495 + Math.round(495 * 3 / 100)]);
  delete process.env.CARD_FEE_APPROVED;
  assert.equal(offerPrice('type=private&only=signature&price=1650', { category: 'private', tier: 'deluxe' }), null);
});
t('custom quote options with travel', () => {
  const q = 'quote=1&type=corporate&q1t=Stage&q1p=3000&q2t=Stage%2Broam&q2p=4200&tf=600';
  assert.equal(offerPrice(q, { category: 'corporate', tier: 'quote2' }).price, 4800);
  assert.equal(offerPrice(q, { category: 'corporate', tier: 'quote3' }), null);
});
t('strolling: rate per hour, finale, minimum hour, half-hour steps, no-finale links', () => {
  assert.equal(offerPrice('format=strolling&type=private&sr=500&sf=250', { category: 'private', tier: 'strolling-finale', strollingMinutes: 90 }).price, 1000);
  assert.equal(offerPrice('format=strolling&type=corporate&tf=300', { category: 'corporate', tier: 'strolling-only', strollingMinutes: 120 }).price, 2300);
  assert.equal(offerPrice('format=strolling&type=private', { category: 'private', tier: 'strolling-only', strollingMinutes: 45 }), null);
  assert.equal(offerPrice('format=strolling&type=private&nf=1', { category: 'private', tier: 'strolling-finale', strollingMinutes: 60 }), null);
});
t('signature: order does not matter; any edit breaks it', () => {
  const s = signQuery('type=private&only=signature&price=1800&cid=abc');
  assert.equal(verifyQuery(s), true);
  const shuffled = new URLSearchParams(s); const re = [...shuffled.entries()].reverse().map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  assert.equal(verifyQuery(re), true);
  assert.equal(verifyQuery(s.replace('price=1800', 'price=180')), false);
  assert.equal(verifyQuery(s + '&d1=1'), false);
  assert.equal(verifyQuery('type=private&only=signature&price=1800'), false);
  assert.equal(canonical('b=2&a=1&sig=x'), 'a=1&b=2');
});
console.log(`\n${n} link-offer checks passed`);
