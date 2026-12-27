// Stripe TEST-MODE acceptance for Aura 2.0 payments. Real Stripe test API; every other service (Supabase, Twilio,
// Resend, APNs, Retell) is the in-memory fake world, so no real record, text or email is written or sent.
//   STRIPE_TEST_KEY=sk_test_... node scripts/stripe-test-acceptance.mjs      (refuses any key that is not a test key)
//   node scripts/stripe-test-acceptance.mjs --offline                         (checks the wiring with a fake Stripe)
// It prints a Checkout link: pay it with Stripe's test card 4242 4242 4242 4242, any future date, any CVC.
import assert from 'node:assert/strict';
const offline = process.argv.includes('--offline');
const key = process.env.STRIPE_TEST_KEY || '';
if (!offline && !/^(sk|rk)_test_/.test(key)) { console.error('Refusing: STRIPE_TEST_KEY must be a Stripe TEST key (sk_test_...). Live keys are never used.'); process.exit(2); }
const realFetch = globalThis.fetch;
const W = await import('../test/aura2/fake-world.mjs');
const { DB, STRIPE, stripe, call, live, fn, private1, world } = W;
if (!offline) {
  const fake = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).includes('api.stripe.com') ? realFetch(url, init) : fake(url, init));
  process.env.STRIPE_SECRET_KEY = key;
}
// The fake world froze Date at Feb 2027; Stripe checks expiry against the real clock, so run on real time.
const realNow = () => Math.round(performance.timeOrigin + performance.now());
world.now = realNow();
const date = new Date(Date.now() + 120 * 86400e3).toISOString().slice(0, 10);
const crypto = await import('node:crypto');
// The webhook is simulated locally, signed with the test world's own secret, exactly as Stripe signs it.
const hook = (id) => { const raw = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id } } }); const ts = Math.floor(Date.now() / 1000);
  const sig = `t=${ts},v1=${crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${ts}.${raw}`).digest('hex')}`;
  return call(stripe, { body: raw, headers: { 'stripe-signature': sig } }); };
const { retrieveSession } = await import('../lib/stripe.js');

live({ from_number: '+15125550999' });
const sent = await fn('send_booking_link', { ...private1, permission: 'yes', package: 'signature', date, start_time: '19:00' });
assert.match(sent.result, /^SENT/);
const q = DB.quotes.at(-1);
const co = await call(stripe, { body: { action: 'quote-checkout', q: q.id, price: 1, amountDollars: 1 } });   // edited amounts are ignored
assert.ok(co.json.ok, JSON.stringify(co.json));
const again = await call(stripe, { body: { action: 'quote-checkout', q: q.id } });
assert.equal(again.json.url, co.json.url, 'a second tap reuses the same checkout');
const id = new URL(co.json.url).searchParams.get('session_id') || (offline ? STRIPE.created.at(-1).id : co.json.sessionId || co.json.url.split('/').pop().split('#')[0]);
console.log(`\n1. Quote ${q.id.slice(0, 8)}: Signature $1500 on ${date}, deposit $750.`);
console.log(`2. Pay this TEST checkout with card 4242 4242 4242 4242:\n   ${co.json.url}\n`);

let s;
if (offline) { s = STRIPE.created.at(-1); s.payment_status = 'paid'; }
else {
  const until = realNow() + 10 * 60e3;
  for (;;) {
    world.now = realNow();
    s = await retrieveSession(id);
    if (s.payment_status === 'paid') break;
    if (realNow() > until) { console.error('Not paid within 10 minutes; stopping. Nothing was booked.'); process.exit(1); }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
assert.equal(s.amount_total, 75000, 'Stripe charged the server price'); assert.equal(s.currency, 'usd');
assert.equal(s.livemode, offline ? undefined : false, 'test mode only');
world.now = realNow();
const a = await hook(s.id), b = await hook(s.id);              // delivered twice, as Stripe may
assert.equal(a.status, 200); assert.equal(b.status, 200);
assert.equal(DB.bookings.length, 1, 'one booking'); assert.equal(DB.quotes.at(-1).status, 'booked');
assert.equal(DB.fulfillments.length, 1); assert.equal(DB.fulfillments[0].status, 'done');
assert.equal(DB.bookings[0].payment_amount, 750); assert.equal(DB.bookings[0].deposit_paid, true);
console.log('3. PASS: paid in test mode, $750 USD, webhook delivered twice, one booking, deposit recorded, quote booked.');
console.log('   Isolated: bookings/quotes/fulfilments lived in memory only; no text, email or push went out.');
