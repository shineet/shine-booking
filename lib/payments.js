// Payment fulfilment (Aura 2.0 stabilization, 2026-12-25). One place that turns a paid Stripe Checkout into a booking
// or a recorded payment, used by the Stripe webhook (api/stripe.js) and by the hourly recovery (api/voice.js cron).
//
// Rules:
//  - Stripe is re-read for every payment (the posted event is never trusted): status must be paid, currency USD,
//    and the amount must equal what OUR server priced when it made the session (metadata.expected / the quote row).
//  - Every paid session gets one row in `fulfillments` (primary key = Stripe session id). That row is the
//    idempotency key, the progress marker and the review queue:
//      processing -> done            normal
//      processing -> needs_review    paid, but nothing was confirmed automatically (Shine decides in the app)
//      processing (stale)            the server died mid-way: the next webhook retry or the hourly sweep re-runs it
//      needs_review -> resolved      Shine confirmed, refunded or dismissed it
//  - A booking is confirmed automatically only when its price came from the server: an Aura quote, or a pricing link
//    the server signed. Anything else is recorded as paid and waits for Shine. Nobody is turned away from paying.
import { sbq, getQuote, onQuotePaid } from './quotes.js';
import { internalKey } from './internal-key.js';
import { PACKAGES } from './aura-policy.js';

export const APP_BASE = 'https://shine-booking.vercel.app';
const STALE_MS = 2 * 60e3;          // a "processing" row older than this is taken to be dead
const RECOVER_AFTER_MS = 10 * 60e3; // the hourly sweep re-runs anything stuck this long
const MAX_ATTEMPTS = 5;

const isDup = (e) => e && (e.status === 409 || /duplicate key|23505/.test(e.body || e.message || ''));
const isMissingTable = (e) => e && (e.status === 404 || /42P01|does not exist|schema cache/.test(e.body || e.message || ''));

export async function alertShine(title, body, deps = {}) {
  const f = deps.fetch || fetch;
  try { const { notify } = await import('./apns.js'); await notify({ title, body }); } catch (e) { console.error('alert push', e.message); }
  try {
    await f('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_KEY}` },
      body: JSON.stringify({ from: 'Shine Booking Assistant <shine@texasmentalist.com>', to: 'shinethementalist@gmail.com', subject: `Action needed: ${title}`, text: body }) });
  } catch (e) { console.error('alert email', e.message); }
}

// ---- the ledger -------------------------------------------------------------------------------------------------
/** Claim a session. 'new' | 'retry' (a dead earlier attempt) | 'done' (already handled) | 'busy' (being handled now) | 'nolog' (table missing). */
export async function claimFulfillment(row, now = new Date()) {
  try {
    await sbq('fulfillments', { method: 'POST', body: JSON.stringify({ ...row, status: 'processing', attempts: 1, updated_at: now.toISOString() }) });
    return 'new';
  } catch (e) {
    if (isMissingTable(e)) return 'nolog';
    if (!isDup(e)) throw e;
  }
  const cur = (await sbq(`fulfillments?session_id=eq.${encodeURIComponent(row.session_id)}&select=status,attempts,updated_at&limit=1`))[0];
  if (!cur) return 'busy';
  if (cur.status !== 'processing') return 'done';
  if (now - new Date(cur.updated_at) < STALE_MS) return 'busy';
  if ((cur.attempts || 0) >= MAX_ATTEMPTS) {
    // Out of retries: hand it to Shine instead of leaving it stuck out of sight.
    await sbq(`fulfillments?session_id=eq.${encodeURIComponent(row.session_id)}&status=eq.processing`, { method: 'PATCH', body: JSON.stringify({ status: 'failed', reason: 'failed', updated_at: now.toISOString() }) }).catch(() => {});
    return 'done';
  }
  // Compare-and-set on updated_at: of two retries, only one takes it over.
  const got = await sbq(`fulfillments?session_id=eq.${encodeURIComponent(row.session_id)}&status=eq.processing&updated_at=eq.${encodeURIComponent(cur.updated_at)}`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ attempts: (cur.attempts || 0) + 1, updated_at: now.toISOString() }) });
  return got.length ? 'retry' : 'busy';
}

export async function settle(sessionId, status, fields = {}, now = new Date()) {
  const body = { status, updated_at: now.toISOString(), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
  await sbq(`fulfillments?session_id=eq.${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: JSON.stringify(body) }).catch((e) => { if (!isMissingTable(e)) console.error('fulfillment settle', e.message); });
}

// ---- booking helpers --------------------------------------------------------------------------------------------
async function selectPackage(body, deps) {
  const f = deps.fetch || fetch;
  const r = await f(`${APP_BASE}/api/select-package`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-internal-key': internalKey() }, body: JSON.stringify({ ...body, readyToBook: true }) });
  if (!r.ok) throw new Error(`select-package ${r.status}`);
  const rows = await sbq(`clients?id=eq.${body.clientId}&select=booking_id&limit=1`);
  const bookingId = rows[0] && rows[0].booking_id;
  if (!bookingId) throw new Error('no booking id after select-package');
  return bookingId;
}

/** Add a payment to a booking's running total (never twice for one session). */
async function addPayment(bookingId, { sessionId, credit, type, depositMet, paidInFull, now }) {
  const cur = (await sbq(`bookings?id=eq.${bookingId}&select=payment_amount,stripe_session_id,deposit_paid,paid_in_full&limit=1`))[0] || {};
  if (cur.stripe_session_id === sessionId) return cur;
  const patch = { paid_at: now.toISOString(), payment_amount: (Number(cur.payment_amount) || 0) + credit, payment_type: type, stripe_session_id: sessionId };
  if (depositMet) patch.deposit_paid = true;
  if (paidInFull) patch.paid_in_full = true;
  await sbq(`bookings?id=eq.${bookingId}`, { method: 'PATCH', body: JSON.stringify(patch) });
  return { ...cur, ...patch };
}

/** The booking for a paid Aura quote, fed only from the quote row. A different date never reuses an older booking. */
export async function bookFromQuote(q, session, deps = {}) {
  const md = session.metadata || {};
  const pkg = PACKAGES[q.package] || {};
  const bookingId = await selectPackage({ clientId: q.client_id, name: md.name || undefined, contact: md.contact || undefined, category: 'private',
    tier: q.package === 'deluxe30' ? 'deluxe' : q.package, label: pkg.name || q.package, price: q.price, format: 'stage', eventDate: q.event_date }, deps);
  await sbq(`bookings?id=eq.${bookingId}`, { method: 'PATCH', body: JSON.stringify({ start_time: q.start_time || undefined, event_date: q.event_date || undefined }) });
  await addPayment(bookingId, { sessionId: session.id, credit: q.deposit, type: 'deposit', depositMet: true, now: deps.now || new Date() });
  if (q.client_id) await sbq(`clients?id=eq.${q.client_id}`, { method: 'PATCH', body: JSON.stringify({ lead_status: 'booking_confirmed', outcome: 'booked', next_action: null }) }).catch(() => {});
  return { bookingId };
}

// ---- the non-quote payments: pricing links and invoices ---------------------------------------------------------
export async function fulfillLegacy(session, deps = {}) {
  const now = deps.now || new Date();
  const md = session.metadata || {};
  const amount = (Number(session.amount_total) || 0) / 100;
  // The part that counts toward the fee (not a card fee or tip), never more than was actually paid.
  const credit = Math.min(Number(md.credit) > 0 ? Number(md.credit) : amount, amount);
  const type = md.type === 'full' ? 'full' : md.type || 'payment';

  if (md.bookOnPay === '1' && md.clientId) {
    const trusted = md.trusted === '1' && Number(md.expected) === Number(session.amount_total);
    if (!trusted) {
      const reason = md.trusted === '1' ? 'amount_mismatch' : 'unsigned_link';
      await (deps.alert || alertShine)('Paid: confirm this booking', `${md.name || 'A client'} paid $${amount} (deposit $${credit}) for ${md.label || 'a package'} at $${md.price || '?'}, from ${reason === 'unsigned_link' ? 'a pricing link sent before links were signed' : 'a link whose amount did not match'}. Nothing is booked yet. Open Needs your attention in the app to confirm it or refund it.`);
      return { status: 'needs_review', reason };
    }
    const bookingId = await selectPackage({ clientId: md.clientId, name: md.name || undefined, contact: md.contact || undefined, category: md.category || undefined, tier: md.tier || undefined,
      label: md.label || undefined, price: md.price ? Number(md.price) : undefined, format: md.format || undefined, strollingDurationMinutes: md.dur ? Number(md.dur) : undefined }, deps);
    await addPayment(bookingId, { sessionId: session.id, credit, type: 'deposit', depositMet: true, now });
    return { status: 'done', bookingId };
  }

  if (md.bookingId) {
    const b = (await sbq(`bookings?id=eq.${md.bookingId}&select=fee,payment_amount,deposit_paid,paid_in_full,invoice_data,stripe_session_id&limit=1`))[0];
    if (!b) return { status: 'needs_review', reason: 'booking_missing' };
    const total = Number(b.invoice_data?.total) || Number(b.fee) || 0;
    const depPct = Number(b.invoice_data?.depositPercent) || 50;
    const paidAfter = (b.stripe_session_id === session.id ? 0 : credit) + (Number(b.payment_amount) || 0);
    const depositMet = total ? paidAfter >= Math.round(total * depPct / 100) - 1 : true;
    const paidInFull = total ? paidAfter >= total - 1 : type === 'full';
    await addPayment(md.bookingId, { sessionId: session.id, credit, type, depositMet, paidInFull, now });
    if (!total) return { status: 'needs_review', reason: 'no_price_on_file', bookingId: md.bookingId };
    if (!depositMet && !b.deposit_paid) return { status: 'needs_review', reason: 'partial_payment', bookingId: md.bookingId };
    return { status: 'done', bookingId: md.bookingId };
  }
  return { status: 'needs_review', reason: 'no_booking_reference' };
}

/**
 * The one entry point for a paid Checkout Session (already re-read from Stripe by the caller).
 * Returns 'done' | 'needs_review' | 'duplicate' | 'busy' | 'not_paid'. Throws if it should be retried.
 */
export async function handlePaidSession(session, deps = {}) {
  const now = deps.now || new Date();
  if (!session || session.payment_status !== 'paid') return 'not_paid';
  const md = session.metadata || {};
  const kind = md.quoteId ? 'quote' : md.bookOnPay === '1' ? 'link' : md.bookingId ? 'invoice' : 'other';
  const claim = await claimFulfillment({ session_id: session.id, kind, amount_cents: Number(session.amount_total) || 0, currency: session.currency || null,
    client_id: md.clientId || null, booking_id: md.bookingId || null, quote_id: md.quoteId || null, detail: md }, now);
  if (claim === 'done') return 'duplicate';
  if (claim === 'busy') return 'busy';
  const alert = deps.alert || alertShine;

  let out;
  if (String(session.currency || '').toLowerCase() !== 'usd') {
    await alert('Payment in the wrong currency', `Stripe session ${session.id} was paid in ${session.currency}. Nothing was booked; check Stripe.`);
    out = { status: 'needs_review', reason: 'currency' };
  } else if (kind === 'quote') {
    const r = await onQuotePaid(session, { book: (q, s) => bookFromQuote(q, s, deps), alert, sb: deps.sb, now, retry: claim === 'retry' });
    out = r === 'booked' ? { status: 'done' } : r === 'duplicate' ? { status: 'done', reason: 'already_booked' } : { status: 'needs_review', reason: r };
  } else if (kind === 'other') {
    await alert('Payment with no booking', `$${(Number(session.amount_total) || 0) / 100} was paid (Stripe ${session.id}) with no booking or quote attached. Match it by hand.`);
    out = { status: 'needs_review', reason: 'no_booking_reference' };
  } else {
    out = await fulfillLegacy(session, { ...deps, alert, now });
  }
  if (claim !== 'nolog') await settle(session.id, out.status, { reason: out.reason || null, booking_id: out.bookingId || undefined }, now);
  return out.status;
}

// ---- recovery (hourly) ------------------------------------------------------------------------------------------
/**
 * Finds payments that never finished and runs them again: ledger rows stuck in processing, quotes stuck in paid, and
 * checkouts whose hold is ending but whose Stripe session was in fact paid (the webhook never arrived). Run it before
 * the hold sweep so a paid checkout is never released.
 */
export async function recoverPayments(now = new Date(), deps = {}) {
  const retrieve = deps.retrieveSession;
  const out = { checked: 0, recovered: 0, errors: 0 };
  if (!retrieve) return out;
  const old = encodeURIComponent(new Date(now - RECOVER_AFTER_MS).toISOString());
  const ids = new Set();
  const stuck = await sbq(`fulfillments?status=eq.processing&updated_at=lt.${old}&attempts=lt.${MAX_ATTEMPTS}&select=session_id&limit=20`).catch(() => []);
  stuck.forEach((r) => ids.add(r.session_id));
  const paidQuotes = await sbq(`quotes?status=eq.paid&updated_at=lt.${old}&stripe_session_id=not.is.null&select=stripe_session_id&limit=20`).catch(() => []);
  paidQuotes.forEach((q) => ids.add(q.stripe_session_id));
  const ending = await sbq(`quotes?status=eq.checkout&hold_until=lt.${encodeURIComponent(new Date(now.getTime() + 5 * 60e3).toISOString())}&stripe_session_id=not.is.null&select=stripe_session_id&limit=20`).catch(() => []);
  ending.forEach((q) => ids.add(q.stripe_session_id));
  for (const id of [...ids].slice(0, 25)) {
    out.checked++;
    try {
      const s = await retrieve(id);
      if (s && s.payment_status === 'paid') {
        if (!(await sbq(`fulfillments?session_id=eq.${encodeURIComponent(id)}&select=status&limit=1`).catch(() => [])).some((r) => r.status !== 'processing')) {
          const r = await handlePaidSession(s, { ...deps, now: deps.now || now });
          if (['done', 'needs_review'].includes(r)) out.recovered++;
        }
      }
    } catch (e) { out.errors++; console.error('recover payment', id, e.message); }
  }
  return out;
}

// ---- Shine's decisions ------------------------------------------------------------------------------------------
/** Payments waiting on Shine, for the Needs your attention list. */
export async function paymentsNeedingShine() {
  const rows = await sbq('fulfillments?status=in.(needs_review,failed)&select=session_id,kind,reason,amount_cents,client_id,booking_id,quote_id,detail,created_at&order=created_at.desc&limit=50').catch(() => []);
  const words = { unsigned_link: 'Paid from an older pricing link. Check the price, then confirm the booking.', amount_mismatch: 'The amount paid did not match the link.',
    date_unavailable: 'Paid, but the date is no longer free.', failed: 'Paid, but the booking could not be made.', mismatch: 'The payment did not match its quote.',
    double_payment: 'This quote was paid twice. Refund one payment in Stripe.', partial_payment: 'Less than the deposit was paid.',
    no_price_on_file: 'Payment recorded; the booking has no price to check it against.', booking_missing: 'The booking this paid for no longer exists.',
    no_booking_reference: 'Payment with no booking attached.', currency: 'Paid in a currency other than USD.', hold_lost: 'Paid after another client took the date.' };
  return rows.map((r) => ({
    id: r.session_id, kind: 'payment', at: r.created_at, clientId: r.client_id || null, bookingId: r.booking_id || null, callId: null,
    title: `$${Math.round((r.amount_cents || 0) / 100)} paid${r.detail?.name ? ` by ${r.detail.name}` : ''}${r.detail?.label ? `, ${r.detail.label}` : ''}`,
    detail: words[r.reason] || 'Check this payment.',
    actions: r.kind === 'invoice' ? ['confirm', 'dismiss'] : ['confirm', 'refunded', 'refunded_external', 'dismiss'],
  }));
}

/** Shine resolves a payment: confirm (book it / accept it), refunded (he refunded in Stripe), dismiss (not a booking). */
export async function resolvePayment(sessionId, action, deps = {}) {
  const now = deps.now || new Date();
  const row = (await sbq(`fulfillments?session_id=eq.${encodeURIComponent(sessionId)}&select=*&limit=1`))[0];
  if (!row) return { error: 'Not found.' };
  if (!['needs_review', 'failed'].includes(row.status)) return { error: 'Already resolved.' };
  // "Refunded" must be true: it is checked against Stripe. A refund made some other way needs Shine to say so explicitly.
  let refundedCents = null;
  if (action === 'refunded') {
    try {
      const s = await (deps.retrieveSession || (await import('./stripe.js')).retrieveSession)(sessionId);
      const pi = s && (typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id);
      const refunds = pi ? await (deps.listRefunds || (await import('./stripe.js')).listRefunds)(pi) : [];
      refundedCents = refunds.reduce((n, x) => n + (Number(x.amount) || 0), 0);
    } catch (e) { return { error: `Could not check Stripe for a refund (${e.message}). Try again.` }; }
    if (!refundedCents) return { error: 'No refund found in Stripe for this payment. Refund it in Stripe first, or choose "Refunded outside Stripe" if you returned the money another way.' };
  }
  if (action === 'refunded' || action === 'refunded_external' || action === 'dismiss') {
    if (row.quote_id) await sbq(`quotes?id=eq.${row.quote_id}&status=in.(paid,failed)`, { method: 'PATCH', body: JSON.stringify({ status: 'void', updated_at: now.toISOString() }) }).catch(() => {});
    const resolution = action === 'refunded' ? 'refunded' : action === 'refunded_external' ? 'refunded_outside_stripe' : 'dismissed_not_refunded';
    await settle(sessionId, 'resolved', { resolution, resolved_at: now.toISOString(), detail: { ...(row.detail || {}), refunded_cents: refundedCents ?? undefined } }, now);
    return { ok: true, resolution };
  }
  if (action !== 'confirm') return { error: 'Unknown action.' };
  const md = row.detail || {};
  const credit = Math.min(Number(md.credit) > 0 ? Number(md.credit) : row.amount_cents / 100, row.amount_cents / 100);
  let bookingId = row.booking_id || null;
  if (row.kind === 'quote' && row.quote_id) {
    const q = await getQuote(row.quote_id);
    if (!q) return { error: 'Quote not found.' };
    ({ bookingId } = await bookFromQuote(q, { id: sessionId, metadata: md }, deps));
    await sbq(`quotes?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'booked', booking_id: bookingId, updated_at: now.toISOString() }) });
  } else if (row.kind === 'link' && md.clientId) {
    bookingId = await selectPackage({ clientId: md.clientId, name: md.name || undefined, contact: md.contact || undefined, category: md.category || undefined, tier: md.tier || undefined,
      label: md.label || undefined, price: md.price ? Number(md.price) : undefined, format: md.format || undefined, strollingDurationMinutes: md.dur ? Number(md.dur) : undefined }, deps);
    await addPayment(bookingId, { sessionId, credit, type: 'deposit', depositMet: true, now });
  } else if (bookingId) {
    await sbq(`bookings?id=eq.${bookingId}`, { method: 'PATCH', body: JSON.stringify({ deposit_paid: true }) });
  } else return { error: 'Nothing to confirm against.' };
  await settle(sessionId, 'resolved', { resolution: 'confirmed', booking_id: bookingId || undefined, resolved_at: now.toISOString() }, now);
  return { ok: true, bookingId };
}
