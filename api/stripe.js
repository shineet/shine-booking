// One function handles BOTH jobs (to stay within Vercel's 12-function limit):
//   1. POST {action:'create', ...}      -> make a Checkout link (dashboard button / email senders)
//   2. POST from Stripe (webhook)        -> a payment completed; mark the booking paid + notify Shine
// The webhook is detected by the `stripe-signature` header. Since 2026-12-25 it is REQUIRED to carry a valid
// signature over the exact raw body (STRIPE_WEBHOOK_SECRET); the body parser is off so the raw bytes reach us.
// The session is then still re-read from Stripe and checked for status, amount, currency and booking.

import { createCheckoutSession, retrieveSession, verifyWebhookSignature } from '../lib/stripe.js';
import { alertShine } from '../lib/payments.js';
import { cardFeeApproved } from '../lib/link-offer.js';

// The raw body is needed for the Stripe signature, so Vercel must not parse it. Every action parses JSON itself.
export const config = { api: { bodyParser: false } };

async function readRaw(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    return JSON.stringify(req.body);                 // tests and older runtimes hand over parsed JSON
  }
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

// An older pricing link has no signature. It is honoured only when Shine's own records show he sent that exact
// offer to this client (the link logged in the client's messages). Anything else waits for a fresh secure link.
async function historicalOfferVerified(clientId, sel, offer) {
  if (!clientId || !offer) return false;
  const rows = await sbSoft(`messages?client_id=eq.${encodeURIComponent(clientId)}&direction=eq.outbound&content=ilike.*pricing.html%3F*&select=content&order=created_at.desc&limit=40`);
  for (const m of rows || []) {
    for (const hit of String(m.content || '').matchAll(/pricing\.html\?([^\s"'<>)]+)/g)) {
      const o = offerPrice(hit[1].replace(/&amp;/g, '&'), sel);
      if (o && o.price === offer.price && o.amount === offer.amount) return true;
    }
  }
  return false;
}

async function askForFreshLink(clientId, why) {
  try {
    const key = `link:${clientId || 'unknown'}`;
    const row = { call_id: key, kind: 'callback', client_id: clientId || null, status: 'requested',
      topic: `Send a fresh secure booking link: ${why}`.slice(0, 200), requested_window: 'today' };
    const H = { ...sbHeaders(), 'Content-Type': 'application/json', Prefer: 'return=minimal' };
    let r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/callbacks`, { method: 'POST', headers: H, body: JSON.stringify(row) });
    if (r.status === 409) r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/callbacks?call_id=eq.${encodeURIComponent(key)}&kind=eq.callback`, { method: 'PATCH', headers: H,
      body: JSON.stringify({ status: 'requested', topic: row.topic, updated_at: new Date().toISOString() }) });
    if (!r.ok) console.error('fresh-link task', r.status);
    await alertShine('Client needs a fresh booking link', `A client tried to pay from a pricing link that could not be verified (${why}). Nothing was charged. Send them a new link from the app.`);
  } catch (e) { console.error('fresh-link task', e.message); }
}
import { applyChargeRefunds } from '../lib/refunds.js';
import { getQuote, publicView, startCheckout, createQuote, sbq } from '../lib/quotes.js';
import { tokenValid } from '../lib/dashboard-token.js';
import { handlePaidSession } from '../lib/payments.js';
import { signQuery, verifyQuery, offerPrice } from '../lib/link-offer.js';

// Soft Supabase GET for the availability check (rows, or null when unreadable).
async function sbSoft(path) {
  try { return await sbq(path); } catch (e) { console.error('stripe sb', e.message); return null; }
}

const APP_BASE = 'https://shine-booking.vercel.app';

function sbHeaders() {
  return {
    'apikey': process.env.SUPABASE_SECRET_KEY,
    'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
  };
}

function normalizePhone(phone) {
  if (!phone) return phone;
  const d = String(phone).replace(/[^0-9]/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return String(phone).trim().startsWith('+') ? '+' + d : phone;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, stripe-signature');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

  // ── Webhook path (Stripe posts here) ──────────────────────────────────────
  // Trust comes from re-reading the session from Stripe with our secret key (lib/payments.js). The Stripe-Signature
  // check is an extra layer, used when STRIPE_WEBHOOK_SECRET is set and the raw body reached us.
  const raw = await readRaw(req);
  if (req.headers['stripe-signature']) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    // No secret configured: refuse rather than accept unverified events. Stripe retries for three days, so nothing is
    // lost once the secret is added; quote payments are also found by the hourly recovery run.
    if (!secret) { console.error('stripe webhook: STRIPE_WEBHOOK_SECRET is not set; event refused (Stripe will retry)'); res.status(503).json({ error: 'webhook secret not configured' }); return; }
    if (!verifyWebhookSignature(raw, req.headers['stripe-signature'], secret)) {
      console.error('stripe webhook: bad signature'); res.status(400).json({ error: 'bad signature' }); return;
    }
    let event = {};
    try { event = JSON.parse(raw); } catch (e) { res.status(400).json({ error: 'bad body' }); return; }
    try {
      // A refund made in the Stripe dashboard: take it off the booking (lib/refunds.js).
      if (event && event.type === 'charge.refunded' && event.data && event.data.object && event.data.object.id) {
        try { console.log('refunds applied:', JSON.stringify(await applyChargeRefunds(event.data.object.id))); }
        catch (e) { console.error('Refund apply failed:', e.message); }
      }
      if (event && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) && event.data && event.data.object) {
        const session = await retrieveSession(event.data.object.id);   // throws -> 500 -> Stripe retries
        const r = await handlePaidSession(session, { sb: sbSoft, retrieveSession });
        console.log('stripe paid session', session.id, r);
        if (r === 'busy') { res.status(503).json({ retry: true }); return; }   // another delivery is working on it right now
        const md = session.metadata || {};
        const amount = (session.amount_total || 0) / 100;
        if (r === 'done' && md.quoteId) {
          try { const { notify } = await import('../lib/apns.js'); await notify({ title: 'Deposit paid: booked', body: `$${amount} deposit received. The booking is confirmed.` }); } catch (e) {}
        } else if ((r === 'done' || r === 'needs_review') && !md.quoteId) {
          const payerEmail = (session.customer_details && session.customer_details.email) || session.customer_email || 'unknown';
          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({ from: 'Shine Booking Assistant <shine@texasmentalist.com>', to: 'shinethementalist@gmail.com',
                subject: `💵 Payment received: $${amount} (${md.type || 'payment'})`,
                text: `A ${md.type || 'payment'} payment of $${amount} just came in via Stripe.\n\nFrom: ${payerEmail}\nBooking: ${md.bookingId || 'n/a'}\n\n${r === 'done' ? 'It is recorded in the app.' : 'It needs you: open Needs your attention in the app.'}` })
            });
          } catch (e) { console.error('Payment notify failed:', e.message); }
        }
      }
      res.status(200).json({ received: true });
    } catch (e) {
      // Not 200: Stripe retries for up to three days, and the fulfilment ledger makes the retry safe.
      console.error('Stripe webhook error:', e.message);
      res.status(500).json({ received: false });
    }
    return;
  }

  // ── Create-link path (our dashboard / email senders) ──────────────────────
  try {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }
    body = body || {};

    // Send an already-generated payment link to the client by email or SMS (branded + logged).
    if (body.action === 'send-link') {
      const url = body.url;
      const channel = body.send === 'sms' ? 'sms' : 'email';
      if (!url) { res.status(400).json({ error: 'Missing url' }); return; }

      let email = body.clientEmail || '', phone = body.clientPhone || '', name = body.clientName || '';
      if (body.clientId) {
        try {
          const cr = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${body.clientId}&select=email,phone,name&limit=1`, { headers: sbHeaders() });
          const rows = await cr.json();
          if (Array.isArray(rows) && rows[0]) {
            email = email || rows[0].email || '';
            phone = phone || rows[0].phone || '';
            name  = name  || rows[0].name  || '';
          }
        } catch (e) { console.error('client lookup for send-link failed:', e.message); }
      }
      const eventName = body.eventName || 'your event';
      const firstName = (name || 'there').split(' ')[0];

      if (channel === 'email') {
        if (!email) { res.status(400).json({ error: 'No email on file for this client.' }); return; }
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine, The Mentalist <shine@texasmentalist.com>',
            to: email,
            subject: `Payment link — ${eventName}`,
            text: `Hi ${firstName},\n\nHere's a secure link to pay for ${eventName}:\n${url}\n\nThank you!\nShine, The Mentalist\n(737) 271-5308`,
            html: `<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#1a1a2e"><p>Hi ${firstName},</p><p>Here's a secure link to pay for <strong>${eventName}</strong>:</p><div style="text-align:center;margin:24px 0"><a href="${url}" style="background:#1a7f5a;color:#fff;padding:13px 30px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold;display:inline-block">💳 Pay online</a></div><p style="font-size:12px;color:#6b7280">Or open: <a href="${url}">${url}</a></p><p>Thank you!<br>Shine, The Mentalist<br>(737) 271-5308</p></div>`
          })
        });
        if (!r.ok) { const t = await r.text(); res.status(500).json({ error: 'Email failed: ' + t.slice(0, 150) }); return; }
      } else {
        if (!phone) { res.status(400).json({ error: 'No phone number on file for this client.' }); return; }
        const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
        const smsBody = `Hi ${firstName}, here's a secure link to pay for ${eventName} and lock in your date: ${url} — Shine, The Mentalist`;
        const tw = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
          method: 'POST',
          headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: normalizePhone(phone), Body: smsBody }).toString()
        });
        if (!tw.ok) { const t = await tw.text(); res.status(500).json({ error: 'SMS failed: ' + t.slice(0, 150) }); return; }
      }

      if (body.clientId) {
        try {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST', headers: { ...sbHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ client_id: body.clientId, channel, direction: 'outbound', content: 'Payment link sent: ' + url, status: 'sent', to_address: channel === 'email' ? email : normalizePhone(phone) })
          });
        } catch (e) { console.error('log payment-link message failed:', e.message); }
      }
      res.status(200).json({ success: true, sent: channel });
      return;
    }

    // Shine's app signs a pricing link before sending it (dashboard token). Checkout prices a signed link on the server.
    if (body.action === 'link-sign') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Not signed in.' }); return; }
      const q = String(body.query || '').replace(/^\?/, '');
      if (!q || q.length > 4000) { res.status(400).json({ error: 'No link to sign.' }); return; }
      res.status(200).json({ query: signQuery(q) });
      return;
    }

    // Aura 2.0: the booking page reads a quote (safe fields only) and starts its checkout. No price comes from the browser.
    if (body.action === 'quote-view') {
      const q = await getQuote(body.q);
      res.status(200).json(publicView(q));
      return;
    }
    if (body.action === 'quote-checkout') {
      const r = await startCheckout(body.q, { name: body.name || '', contact: body.contact || '',
        successUrl: `${APP_BASE}/payment-success.html`, cancelUrl: `${APP_BASE}/pricing.html?qt=${encodeURIComponent(String(body.q || ''))}` },
        { createCheckoutSession, sb: sbSoft });
      res.status(r.ok ? 200 : r.reason === 'busy' ? 202 : 409).json(r);
      return;
    }
    // Shine's app/dashboard can make a quote too (any agreed price), signed in with the dashboard token.
    if (body.action === 'quote-create') {
      if (!tokenValid(body.token)) { res.status(401).json({ error: 'Not signed in.' }); return; }
      try {
        const q = await createQuote({ clientId: body.clientId, pkgKey: body.package, eventType: body.eventType, eventDate: body.eventDate,
          startTime: body.startTime, city: body.city, honor: body.honor, createdBy: 'shine' });
        res.status(200).json({ ok: true, id: q.id, url: `${APP_BASE}/pricing.html?qt=${q.id}` });
      } catch (e) { res.status(400).json({ error: e.message }); }
      return;
    }

    if (body.action !== 'create') { res.status(400).json({ error: 'Unknown action' }); return; }

    // Pricing links and invoices (2026-12-25 stabilization). The amount is worked out HERE, never taken from the page:
    //  - pricing link (bookOnPay): from the link's own parameters. A link the server signed books on payment; an older
    //    unsigned link can still be paid, priced from the link as written, and its booking waits for Shine to confirm.
    //  - invoice: never less than the booking record says is due for that payment; the part counted toward the fee is
    //    never more than what is paid.
    let amountDollars = Number(body.amountDollars);
    let credit = Number(body.credit) > 0 ? Number(body.credit) : null;
    const em = (body.extraMetadata && typeof body.extraMetadata === 'object') ? { ...body.extraMetadata } : {};
    // Shine's own signed-in app (dashboard token): he set the price, so it is trusted as sent.
    const byShine = tokenValid(body.token);
    const FRESH = 'This booking link needs an update before it can take a payment. Shine will text you a new secure link shortly. Nothing has been charged.';
    if (em.bookOnPay === '1') {
      const lq = String(body.linkQuery || '').replace(/^\?/, '');
      const sel = { category: em.category, tier: em.tier, strollingMinutes: em.dur };
      const signed = !!lq && verifyQuery(lq);
      const offer = lq ? offerPrice(lq, sel) : null;
      if (!byShine) {
        if (signed && !offer) { res.status(400).json({ error: 'This booking link is not valid any more. Please text Shine for a new one.' }); return; }
        // Unsigned (older) link: honoured only when Shine's records show he sent this exact offer to this client.
        const verified = signed || await historicalOfferVerified(body.clientId, sel, offer);
        if (!verified) {
          await askForFreshLink(body.clientId, offer ? `${em.label || em.tier || 'package'} at $${offer.price} could not be matched to a link you sent` : 'the link had no readable price');
          res.status(409).json({ ok: false, reason: 'needs_new_link', error: FRESH }); return;
        }
        amountDollars = offer.amount; credit = offer.baseDep; em.price = String(offer.price);
        if (!signed) em.verifiedFrom = 'sent_link';
      }
      em.trusted = '1';
      em.expected = String(Math.round(amountDollars * 100));
    } else if (!body.bookingId && !byShine) {
      // A payment with no booking and no agreed offer would let anyone pick the amount.
      res.status(400).json({ error: 'This payment needs a booking. Please text Shine for a payment link.' }); return;
    } else if (body.bookingId) {
      try {
        const b = (await sbq(`bookings?id=eq.${encodeURIComponent(String(body.bookingId))}&select=fee,payment_amount,deposit_paid,paid_in_full,invoice_data&limit=1`))[0];
        const total = b ? (Number(b.invoice_data && b.invoice_data.total) || Number(b.fee) || 0) : 0;
        if (b && total) {
          const dep = Number(b.invoice_data && b.invoice_data.depositPercent) || 50;
          const sc = cardFeeApproved() ? Math.max(0, Math.min(10, Number(b.invoice_data && b.invoice_data.cardSurchargePercent) || 0)) : 0;
          const due = body.type === 'deposit' && !b.deposit_paid ? Math.round(total * dep / 100)
            : (b.invoice_data && b.invoice_data.isFinalBalance) ? total : Math.max(0, total - (Number(b.payment_amount) || 0));
          const claimedDue = credit || 0;
          const tip = body.type === 'deposit' ? 0 : Math.max(0, Math.min(due || claimedDue, Math.round(amountDollars / (1 + sc / 100)) - claimedDue));
          const useDue = Math.max(due, claimedDue);                   // a hand-made invoice may ask for more; never less
          const plain = useDue + tip;
          const serverAmount = sc ? Math.round(plain + plain * sc / 100) : plain;
          if (useDue > 0) { amountDollars = serverAmount; credit = useDue; }
        } else if (!byShine) { res.status(400).json({ error: 'This invoice has no amount on file yet. Please text Shine.' }); return; }
      } catch (e) { console.error('invoice amount check', e.message); res.status(503).json({ error: 'Could not check the invoice right now. Please try again in a minute.' }); return; }
    }
    if (credit && amountDollars && credit > amountDollars) credit = amountDollars;
    if (!amountDollars || amountDollars <= 0) { res.status(400).json({ error: 'A positive amount is required.' }); return; }

    const type  = body.type === 'full' ? 'full' : 'deposit';
    const label = body.label || (type === 'deposit' ? 'Event deposit' : 'Performance fee');

    const session = await createCheckoutSession({
      amountCents: Math.round(amountDollars * 100),
      label,
      description: body.description || undefined,
      customerEmail: body.clientEmail || undefined,
      bookingId: body.bookingId || '',
      clientId: body.clientId || '',
      type,
      extraMetadata: { ...em, credit: credit || undefined },
      successUrl: body.successUrl || `${APP_BASE}/payment-success.html`,
      cancelUrl: body.cancelUrl || `${APP_BASE}/payment-success.html?canceled=1`
    });

    res.status(200).json({ success: true, url: session.url, id: session.id });
  } catch (e) {
    console.error('create-payment error:', e);
    res.status(500).json({ error: e.message });
  }
}
