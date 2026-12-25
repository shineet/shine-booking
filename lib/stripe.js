// Shared Stripe helpers — plain fetch against the Stripe REST API (no SDK), matching
// how the rest of this app talks to Twilio/Resend/Anthropic. Lives in /lib so it is
// bundled into the functions that import it and is NOT counted as a Vercel function.

const STRIPE_API = 'https://api.stripe.com/v1';

// Build an application/x-www-form-urlencoded body from a flat map, skipping empties.
function form(obj) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    usp.append(k, String(v));
  }
  return usp.toString();
}

export function stripeConfigured() {
  return !!process.env.STRIPE_SECRET_KEY;
}

// Create a one-time hosted Checkout Session and return { url, id }.
export async function createCheckoutSession({
  amountCents, label, description, customerEmail,
  bookingId, clientId, type, successUrl, cancelUrl, extraMetadata, expiresAt, idempotencyKey
}) {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured (STRIPE_SECRET_KEY missing).');
  const amt = Math.round(Number(amountCents));
  if (!amt || amt < 50) throw new Error('Amount too small.'); // Stripe minimum is 50 cents

  const params = {
    mode: 'payment',
    success_url: successUrl,
    cancel_url: cancelUrl,
    customer_email: customerEmail,
    'line_items[0][quantity]': 1,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': amt,
    'line_items[0][price_data][product_data][name]': label || 'Performance payment',
    'line_items[0][price_data][product_data][description]': description,
    'metadata[bookingId]': bookingId,
    'metadata[clientId]': clientId,
    'metadata[type]': type || 'payment',
    // mirror onto the PaymentIntent so it also shows in the payment record
    'payment_intent_data[metadata][bookingId]': bookingId,
    'payment_intent_data[metadata][type]': type || 'payment',
    // Aura 2.0 quotes: the session dies with the date hold, so nobody can pay after the hold is released.
    expires_at: expiresAt || undefined
  };
  if (extraMetadata && typeof extraMetadata === 'object') {
    for (const k of Object.keys(extraMetadata)) {
      const v = extraMetadata[k];
      if (v !== undefined && v !== null && v !== '') params['metadata[' + k + ']'] = String(v);
    }
  }
  const body = form(params);

  const r = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      // Same key = same session: two clicks at once on one quote cannot make two checkouts.
      ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey).slice(0, 255) } : {})
    },
    body
  });
  const data = await r.json();
  if (!r.ok || data.error) throw new Error('Stripe: ' + ((data.error && data.error.message) || ('HTTP ' + r.status)));
  return { url: data.url, id: data.id };
}

// Re-fetch a Checkout Session straight from Stripe. Used by the webhook to VERIFY a
// payment really happened (a forged webhook event can't survive this, because only our
// secret key can read our own sessions), so we don't need a webhook signing secret.
/** Refunds Stripe holds for a payment intent (to confirm a "Refunded" resolution really happened). */
export async function listRefunds(paymentIntent) {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured.');
  const r = await fetch(`${STRIPE_API}/refunds?payment_intent=${encodeURIComponent(paymentIntent)}&limit=20`, { headers: { 'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}` } });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || `Stripe ${r.status}`);
  return (j.data || []).filter((x) => x.status === 'succeeded' || x.status === 'pending');
}

export async function retrieveSession(id) {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured.');
  const r = await fetch(`${STRIPE_API}/checkout/sessions/${encodeURIComponent(id)}`, {
    headers: { 'Authorization': `Bearer ${process.env.STRIPE_SECRET_KEY}` }
  });
  const data = await r.json();
  if (!r.ok || data.error) throw new Error('Stripe: ' + ((data.error && data.error.message) || ('HTTP ' + r.status)));
  return data;
}

// Stripe webhook signature (Stripe-Signature: t=...,v1=...). Checked when STRIPE_WEBHOOK_SECRET is set and the raw body
// is available. It is a second layer: the webhook already re-reads every session from Stripe with the secret key, so a
// forged event cannot produce a paid booking either way. Returns true / false; tolerance 5 minutes.
import crypto from 'node:crypto';
export function verifyWebhookSignature(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!rawBody || !header || !secret) return false;
  const parts = Object.fromEntries(String(header).split(',').map((kv) => kv.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const sigs = String(header).split(',').filter((kv) => kv.trim().startsWith('v1=')).map((kv) => kv.trim().slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const want = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex'));
  return sigs.some((s) => { const got = Buffer.from(s); return got.length === want.length && crypto.timingSafeEqual(got, want); });
}
