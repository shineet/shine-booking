// Stripe refunds -> the booking's payment record.
//
// A refund made in the Stripe dashboard used to leave the booking saying the deposit
// was paid (Sarah P., Nov 28 2026: show cancelled, deposit refunded, app still "paid").
// Two routes call applyRefund: the Stripe webhook (charge.refunded, instant) and the
// morning reminder cron (sweepRecentRefunds, catches anything the webhook missed,
// including refunds made before this existed).
//
// Each refund is applied once. After it is applied we stamp the refund itself in
// Stripe (metadata[booking_applied]), so Stripe is the record of what has been done
// and no table change was needed. A refund already stamped is skipped.

const STRIPE_API = 'https://api.stripe.com/v1';

function stripeGet(path) {
  return fetch(`${STRIPE_API}/${path}`, {
    headers: { 'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}` }
  }).then(async r => {
    const d = await r.json();
    if (!r.ok || d.error) throw new Error('Stripe: ' + ((d.error && d.error.message) || ('HTTP ' + r.status)));
    return d;
  });
}

function stripePost(path, params) {
  return fetch(`${STRIPE_API}/${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams(params).toString()
  }).then(async r => {
    const d = await r.json();
    if (!r.ok || d.error) throw new Error('Stripe: ' + ((d.error && d.error.message) || ('HTTP ' + r.status)));
    return d;
  });
}

function sb() {
  return {
    'apikey': process.env.SUPABASE_SECRET_KEY,
    'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
  };
}

async function sbRows(path) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { headers: sb() });
  const d = await r.json();
  return Array.isArray(d) ? d : [];
}

const round2 = n => Math.round(n * 100) / 100;

// Which booking did this payment belong to? The PaymentIntent carries bookingId for
// links made with one; a pay-to-book link only gets its booking after payment, so fall
// back to the Checkout Session: its bookingId, the client's booking, or the booking
// that recorded the session.
async function findBooking(paymentIntentId) {
  let session = null;
  try {
    const list = await stripeGet(`checkout/sessions?payment_intent=${encodeURIComponent(paymentIntentId)}&limit=1`);
    session = (list.data && list.data[0]) || null;
  } catch (e) { console.error('refund: session lookup failed:', e.message); }

  let pi = null;
  try { pi = await stripeGet(`payment_intents/${encodeURIComponent(paymentIntentId)}`); }
  catch (e) { console.error('refund: payment intent lookup failed:', e.message); }

  const md = (session && session.metadata) || {};
  let bookingId = (pi && pi.metadata && pi.metadata.bookingId) || md.bookingId || '';
  if (!bookingId && session) {
    const rows = await sbRows(`bookings?stripe_session_id=eq.${encodeURIComponent(session.id)}&select=id&limit=1`);
    if (rows[0]) bookingId = rows[0].id;
  }
  if (!bookingId && md.clientId) {
    const rows = await sbRows(`clients?id=eq.${encodeURIComponent(md.clientId)}&select=booking_id&limit=1`);
    if (rows[0] && rows[0].booking_id) bookingId = rows[0].booking_id;
  }
  return { bookingId, session };
}

// How much of a refund comes off the fee. The booking records only the part that
// counts towards the fee (a card fee or tip paid on top is left out, see md.credit in
// api/stripe.js), so a refund comes off in the same proportion: a full refund removes
// exactly what that payment added.
export function creditPart(refundCents, chargeCents, creditDollars) {
  const refund = refundCents / 100, charge = chargeCents / 100;
  if (!(charge > 0)) return round2(refund);
  const credit = creditDollars > 0 ? creditDollars : charge;
  return round2(Math.min(credit, refund * credit / charge));
}

// What the booking looks like after a refund of `minus` dollars.
export function afterRefund(paidSoFar, minus) {
  const left = round2(Math.max(0, (Number(paidSoFar) || 0) - minus));
  return left > 0
    ? { payment_amount: left, paid_in_full: false, payment_type: 'partly refunded' }
    : { payment_amount: 0, paid_in_full: false, deposit_paid: false, payment_type: 'refunded' };
}

// Apply one refund (a Stripe refund object). Returns what happened, for logs.
export async function applyRefund(refund, { notify = true } = {}) {
  if (!refund || !refund.id) return { skipped: 'no refund' };
  if (refund.metadata && refund.metadata.booking_applied) return { id: refund.id, skipped: 'already applied' };
  if (refund.status === 'failed' || refund.status === 'canceled') return { id: refund.id, skipped: 'refund ' + refund.status };

  const charge = typeof refund.charge === 'object' && refund.charge ? refund.charge : await stripeGet(`charges/${encodeURIComponent(refund.charge)}`);
  const piId = typeof charge.payment_intent === 'object' && charge.payment_intent ? charge.payment_intent.id : charge.payment_intent;
  if (!piId) return { id: refund.id, skipped: 'no payment intent' };

  const { bookingId, session } = await findBooking(piId);
  if (!bookingId) return { id: refund.id, skipped: 'no booking for this payment' };

  const rows = await sbRows(`bookings?id=eq.${encodeURIComponent(bookingId)}&select=id,client_name,payment_amount&limit=1`);
  if (!rows[0]) return { id: refund.id, skipped: 'booking not found' };

  const credit = Number(session && session.metadata && session.metadata.credit) || 0;
  const minus = creditPart(refund.amount, charge.amount, credit);
  const patch = afterRefund(rows[0].payment_amount, minus);

  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}`, {
    method: 'PATCH',
    headers: { ...sb(), 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!r.ok) throw new Error('booking update failed: HTTP ' + r.status);

  // Stamp it in Stripe so neither route applies it again.
  await stripePost(`refunds/${encodeURIComponent(refund.id)}`, { 'metadata[booking_applied]': String(bookingId) });

  const refunded = round2(refund.amount / 100);
  if (notify && process.env.RESEND_KEY) {
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
        body: JSON.stringify({
          from: 'Shine Booking Assistant <shine@texasmentalist.com>',
          to: 'shinethementalist@gmail.com',
          subject: `↩️ Refund recorded: $${refunded}${rows[0].client_name ? ' (' + rows[0].client_name + ')' : ''}`,
          text: `A Stripe refund of $${refunded} is now on the booking${rows[0].client_name ? ' for ' + rows[0].client_name : ''}.\n\nPaid now: $${patch.payment_amount}${patch.deposit_paid === false ? ' (deposit no longer counted as paid)' : ''}.`
        })
      });
    } catch (e) { console.error('refund notify failed:', e.message); }
  }
  return { id: refund.id, bookingId, minus, paidNow: patch.payment_amount };
}

// Webhook route: a charge.refunded event. Re-read the charge from Stripe (the posted
// body is not trusted, same as the payment path) and apply each of its refunds.
export async function applyChargeRefunds(chargeId) {
  const charge = await stripeGet(`charges/${encodeURIComponent(chargeId)}?expand[]=refunds`);
  const out = [];
  for (const refund of ((charge.refunds && charge.refunds.data) || [])) {
    try { out.push(await applyRefund({ ...refund, charge })); }
    catch (e) { out.push({ id: refund.id, error: e.message }); }
  }
  return out;
}

// Cron route: every refund in the last `days` days not yet applied.
export async function sweepRecentRefunds(days = 14) {
  if (!process.env.STRIPE_SECRET_KEY) return { skipped: 'stripe not configured' };
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const list = await stripeGet(`refunds?limit=100&created[gte]=${since}`);
  const out = [];
  for (const refund of (list.data || [])) {
    if (refund.metadata && refund.metadata.booking_applied) continue;
    try { out.push(await applyRefund(refund)); }
    catch (e) { out.push({ id: refund.id, error: e.message }); }
  }
  return out;
}
