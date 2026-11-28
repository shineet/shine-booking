// Refunds onto bookings, with Stripe, Supabase and Resend faked. Run: node test/refunds/refunds.test.mjs
import assert from 'node:assert/strict';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_SECRET_KEY = 'x';
process.env.RESEND_KEY = 'x';
const { applyChargeRefunds, sweepRecentRefunds, creditPart, afterRefund } = await import('../../lib/refunds.js');

let pass = 0;
const t = (name, f) => f().then(() => { pass++; console.log('ok', name); });

// Fake world
function world({ paid = 250, credit, chargeCents = 25000, refundCents = 25000, piBooking = 'b1', applied = false, sessionBooking = '' } = {}) {
  const w = { booking: { id: 'b1', client_name: 'Test Client', payment_amount: paid }, patches: [], stamps: [], emails: 0,
    refund: { id: 're_1', amount: refundCents, status: 'succeeded', charge: 'ch_1', metadata: applied ? { booking_applied: 'b1' } : {} } };
  globalThis.fetch = async (url, opt = {}) => {
    const u = String(url), m = opt.method || 'GET';
    const j = d => ({ ok: true, status: 200, json: async () => d });
    if (u.startsWith('https://api.stripe.com/v1/charges/ch_1')) return j({ id: 'ch_1', amount: chargeCents, payment_intent: 'pi_1', refunds: { data: [w.refund] } });
    if (u.includes('/checkout/sessions?payment_intent=')) return j({ data: [{ id: 'cs_1', metadata: { bookingId: sessionBooking, ...(credit ? { credit: String(credit) } : {}) } }] });
    if (u.includes('/payment_intents/pi_1')) return j({ id: 'pi_1', metadata: piBooking ? { bookingId: piBooking } : {} });
    if (u.includes('/v1/refunds?')) return j({ data: [w.refund] });
    if (u.includes('/v1/refunds/re_1') && m === 'POST') { w.stamps.push(opt.body); w.refund.metadata = { booking_applied: 'b1' }; return j({}); }
    if (u.startsWith('https://db.example/rest/v1/bookings?stripe_session_id')) return j([{ id: 'b1' }]);
    if (u.startsWith('https://db.example/rest/v1/bookings') && m === 'GET') return j([w.booking]);
    if (u.startsWith('https://db.example/rest/v1/bookings') && m === 'PATCH') { const p = JSON.parse(opt.body); w.patches.push(p); Object.assign(w.booking, p); return j([]); }
    if (u.startsWith('https://api.resend.com')) { w.emails++; return j({}); }
    throw new Error('unexpected fetch ' + m + ' ' + u);
  };
  return w;
}

await t('full refund clears the deposit', async () => {
  const w = world();
  const r = await applyChargeRefunds('ch_1');
  assert.equal(r[0].paidNow, 0);
  assert.deepEqual(w.patches[0], { payment_amount: 0, paid_in_full: false, deposit_paid: false, payment_type: 'refunded' });
  assert.equal(w.stamps.length, 1); assert.match(w.stamps[0], /booking_applied/);
  assert.equal(w.emails, 1);
});
await t('same event twice applies once', async () => {
  const w = world();
  await applyChargeRefunds('ch_1'); await applyChargeRefunds('ch_1');
  assert.equal(w.patches.length, 1); assert.equal(w.booking.payment_amount, 0);
});
await t('webhook then morning sweep applies once', async () => {
  const w = world();
  await applyChargeRefunds('ch_1'); await sweepRecentRefunds();
  assert.equal(w.patches.length, 1);
});
await t('sweep catches a refund the webhook missed', async () => {
  const w = world();
  const r = await sweepRecentRefunds();
  assert.equal(r.length, 1); assert.equal(w.booking.payment_amount, 0);
});
await t('already stamped refund is skipped', async () => {
  const w = world({ applied: true });
  await applyChargeRefunds('ch_1');
  assert.equal(w.patches.length, 0);
});
await t('partial refund leaves deposit paid', async () => {
  const w = world({ paid: 500, chargeCents: 50000, refundCents: 10000 });
  await applyChargeRefunds('ch_1');
  assert.equal(w.booking.payment_amount, 400); assert.equal(w.patches[0].payment_type, 'partly refunded');
  assert.equal('deposit_paid' in w.patches[0], false);
});
await t('card fee on top: full refund removes only the credited part', async () => {
  // Paid $258 for a $250 deposit; booking recorded $250 plus a later $250 balance.
  const w = world({ paid: 500, credit: 250, chargeCents: 25800, refundCents: 25800 });
  await applyChargeRefunds('ch_1');
  assert.equal(w.booking.payment_amount, 250);
});
await t('pay-to-book payment found through the session', async () => {
  const w = world({ piBooking: '' });
  await applyChargeRefunds('ch_1');
  assert.equal(w.patches.length, 1);
});
await t('pure maths', async () => {
  assert.equal(creditPart(25800, 25800, 250), 250);
  assert.equal(creditPart(12900, 25800, 250), 125);
  assert.equal(creditPart(5000, 25000, 0), 50);
  assert.deepEqual(afterRefund(100, 250), { payment_amount: 0, paid_in_full: false, deposit_paid: false, payment_type: 'refunded' });
});
console.log(`${pass} passed`);
