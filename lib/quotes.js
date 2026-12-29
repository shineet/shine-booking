// Quotes (Aura 2.0, 2026-12-25): server-authoritative booking links.
//
// A booking link is now just `pricing.html?q=<quote id>`. The id is a random UUID; the package, price,
// deposit, date and expiry live in the `quotes` row, priced from lib/aura-policy.js. The page asks the server
// what the quote says, and the server alone builds the Stripe Checkout from it. Editing the URL can change
// nothing but which quote is opened, and a guessed id is a 122-bit guess.
//
// Lifecycle: open -> checkout (date held for CHECKOUT_HOLD_MINUTES, one per date by a unique index)
//            -> paid (Stripe confirmed, re-read from Stripe) -> booked (booking row made)
//            failed = paid but could not be booked (Shine alerted). expired / void = closed without paying.

import { PACKAGES, autoPackage, depositFor, QUOTE_TTL_HOURS, CHECKOUT_HOLD_MINUTES, POLICY_VERSION, TIMING, eventEligible } from './aura-policy.js';
import { checkDate } from './availability.js';

const SBH = () => ({ apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, 'Content-Type': 'application/json' });
export async function sbq(path, init = {}) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...SBH(), ...(init.headers || {}) } });
  const text = await r.text();
  if (!r.ok) { const e = new Error(`supabase ${r.status} ${text.slice(0, 200)}`); e.status = r.status; e.body = text; throw e; }
  try { return text ? JSON.parse(text) : []; } catch { return []; }
}
const sbSoft = async (path) => { try { return await sbq(path); } catch (e) { console.error('quotes read', e.message); return null; } };

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Make a quote for one of the fixed, auto-bookable packages. Throws with a plain reason if not allowed. */
export async function createQuote({ clientId, pkgKey, eventType, eventDate, startTime = '', city = '', honor = '', callId = '', createdBy = 'aura', smsConsent = false, now = new Date() }) {
  const pkg = autoPackage(pkgKey);
  if (!pkg) throw new Error('package not bookable by link');
  if (!eventEligible(eventType)) throw new Error('event type not bookable by link');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate || '')) throw new Error('no valid date');
  const row = {
    client_id: clientId || null, package: pkg.key, price: pkg.price, deposit: depositFor(pkg.price), minutes: pkg.minutes,
    event_type: String(eventType).slice(0, 80), event_date: eventDate, start_time: String(startTime || '').slice(0, 10) || null,
    city: String(city || '').slice(0, 80) || null, guest_of_honor: String(honor || '').slice(0, 80) || null,
    status: 'open', created_by: createdBy, call_id: callId || null, policy_version: POLICY_VERSION, sms_consent: !!smsConsent,
    expires_at: new Date(now.getTime() + QUOTE_TTL_HOURS * 3600e3).toISOString(),
  };
  const rows = await sbq('quotes', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
  return rows[0];
}

/**
 * Outbound Aura: a quote at a price Shine authorized for ONE assignment (lib/outbound.js quoteCheck already re-checked it
 * against that assignment). The global package prices are untouched; this row carries assignment_id, the authority
 * version and the agreed scope. One open link per assignment (partial unique index).
 */
export async function createAssignmentQuote({ assignment: a, clientId, price, callId = '', now = new Date() }) {
  // An approved alternative package (2026-12-29) only at exactly its price and its own length.
  const pkg = (a?.packages || []).some((p) => p.price === price && p.minutes === a.duration_minutes);
  if (!a?.id || !Number.isInteger(price) || (!pkg && (price < (a.min_price || Infinity) || price > a.opening_price))) throw new Error('price outside the assignment');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.event_date || '')) throw new Error('no valid date');
  const ttl = Math.min(QUOTE_TTL_HOURS * 3600e3, a.expires_at ? Math.max(24 * 3600e3, new Date(a.expires_at) - now) : QUOTE_TTL_HOURS * 3600e3);
  const row = {
    client_id: clientId || null, package: 'outbound', price, deposit: depositFor(price), minutes: a.duration_minutes || TIMING.defaultShowMinutes,
    event_type: String(a.event_type || 'Private event').slice(0, 80), event_date: a.event_date, start_time: a.start_time || null,
    city: String(a.city || '').slice(0, 80) || null, guest_of_honor: String(a.guest_of_honor || '').slice(0, 80) || null,
    status: 'open', created_by: 'outbound', call_id: callId || null, policy_version: POLICY_VERSION, sms_consent: false,
    expires_at: new Date(now.getTime() + ttl).toISOString(),
    assignment_id: a.id, authority_version: a.authority_version || 1,
    label: `${a.duration_minutes || 60}-minute interactive mentalism show`, included: String(a.included || '').slice(0, 300) || null,
  };
  const rows = await sbq('quotes', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) });
  return rows[0];
}

export async function getQuote(id) {
  if (!UUID.test(String(id || ''))) return null;
  const rows = await sbSoft(`quotes?id=eq.${id}&select=*&limit=1`);
  return rows && rows[0] ? rows[0] : null;
}

/** What the booking page may see: nothing private, no other customer, no internal rules. */
export function publicView(q, now = new Date()) {
  if (!q) return { ok: false, reason: 'not_found' };
  const pkg = PACKAGES[q.package] || {};
  const expired = new Date(q.expires_at) < now;
  const status = q.status === 'open' && expired ? 'expired' : q.status;
  return {
    ok: true, status, package: q.package, page: pkg.page || (q.package === 'outbound' ? 'custom' : q.package), name: pkg.name || q.label || q.package, minutes: q.minutes,
    label: q.package === 'outbound' ? q.label : undefined, included: q.package === 'outbound' ? q.included || '' : undefined,
    price: q.price, deposit: q.deposit, depositPct: Math.round(q.deposit * 100 / q.price),
    eventType: q.event_type, eventDate: q.event_date, startTime: q.start_time, honor: q.guest_of_honor,
    expiresAt: q.expires_at,
  };
}

/**
 * Start paying a quote. Re-checks the date, takes the date hold (only one per date, enforced by the database),
 * and makes a Stripe Checkout for exactly the stored deposit, expiring with the hold.
 * deps: { createCheckoutSession, sb (soft GET for availability), now }
 */
export async function startCheckout(id, { name = '', contact = '', successUrl, cancelUrl }, deps) {
  const now = deps.now || new Date();
  const q = await getQuote(id);
  if (!q) return { ok: false, reason: 'not_found' };
  if (['paid', 'booked'].includes(q.status)) return { ok: false, reason: 'already_paid' };
  if (['void', 'failed', 'expired'].includes(q.status) || new Date(q.expires_at) < now) return { ok: false, reason: 'expired' };
  const holdLive = q.status === 'checkout' && q.hold_until && new Date(q.hold_until) > now;
  if (holdLive && q.stripe_session_url) return { ok: true, url: q.stripe_session_url };   // same person, second click
  if (holdLive) return { ok: false, reason: 'busy' };                                     // a first click is still making the checkout
  // Re-check availability now, ignoring this quote's own hold.
  const avail = await checkDate(deps.sb, q.event_date, { startTime: q.start_time || '', minutes: q.minutes || TIMING.defaultShowMinutes, excludeQuoteId: q.id });
  if (avail.status !== 'free') return { ok: false, reason: 'date_unavailable', status: avail.status };
  // Take the hold. The partial unique index (one 'checkout' per date) makes a second concurrent hold fail.
  const holdUntil = new Date(now.getTime() + CHECKOUT_HOLD_MINUTES * 60e3);
  try {
    // Compare-and-set: only an open quote, or one whose hold has run out, can be taken. Two clicks at the same moment
    // both reach this line; the database lets exactly one of them through.
    const nowIso = encodeURIComponent(now.toISOString());
    const got = await sbq(`quotes?id=eq.${q.id}&or=(status.eq.open,and(status.eq.checkout,hold_until.lt.${nowIso}))`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'checkout', hold_until: holdUntil.toISOString(), updated_at: now.toISOString() }),
    });
    if (!got.length) return { ok: false, reason: 'busy' };
  } catch (e) {
    if (e.status === 409 || /duplicate key|23505/.test(e.body || '')) return { ok: false, reason: 'date_unavailable', status: 'held' };
    throw e;
  }
  const pkg = PACKAGES[q.package] || {};
  let session;
  try {
    session = await deps.createCheckoutSession({
      amountCents: q.deposit * 100,
      label: `Deposit (${Math.round(q.deposit * 100 / q.price)}%) for ${pkg.name || q.package}`,
      description: `Shine, The Mentalist${q.event_date ? `, ${q.event_date}` : ''}`,
      customerEmail: /@/.test(contact) ? contact : undefined,
      bookingId: '', clientId: q.client_id || '', type: 'deposit',
      // quoteId is the only booking instruction the webhook trusts; everything else is looked up from the row.
      extraMetadata: { quoteId: q.id, credit: q.deposit, name: String(name).slice(0, 80), contact: String(contact).slice(0, 120) },
      expiresAt: Math.floor(holdUntil.getTime() / 1000),
      idempotencyKey: `quote-${q.id}-${holdUntil.getTime()}`,
      successUrl, cancelUrl,
    });
  } catch (e) {
    await sbq(`quotes?id=eq.${q.id}&status=eq.checkout`, { method: 'PATCH', body: JSON.stringify({ status: 'open', hold_until: null }) }).catch(() => {});
    throw e;
  }
  await sbq(`quotes?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ stripe_session_id: session.id, stripe_session_url: session.url, updated_at: now.toISOString() }) });
  return { ok: true, url: session.url, id: session.id };
}

/**
 * Stripe says a quote's checkout was paid (session already re-read from Stripe by the caller).
 * Idempotent: a retried webhook finds the quote already paid and does nothing.
 * deps: { book(q, session) -> {bookingId} | throws, alert(title, body), sb, now }
 * Returns 'booked' | 'duplicate' | 'failed' | 'mismatch' | 'not_found'.
 */
export async function onQuotePaid(session, deps) {
  const now = deps.now || new Date();
  const id = session?.metadata?.quoteId;
  const q = await getQuote(id);
  if (!q) return 'not_found';
  const pkgName = PACKAGES[q.package]?.name || q.package;
  if (q.stripe_session_id && q.stripe_session_id !== session.id) {
    // A second checkout for the same quote was paid. If the first one was paid too, that is a double payment.
    if (['paid', 'booked'].includes(q.status)) {
      await deps.alert('A quote was paid twice', `Quote ${q.id} (${pkgName}, ${q.event_date}) was already paid; Stripe session ${session.id} paid it again. Refund one of the two payments in Stripe.`);
      return 'double_payment';
    }
  }
  if (Number(session.amount_total) !== q.deposit * 100) { await deps.alert('Payment amount does not match the quote', `Quote ${q.id} expects ${q.deposit * 100} cents, Stripe charged ${session.amount_total}. The booking was not made; check Stripe.`); await setStatus(q.id, 'failed'); return 'mismatch'; }
  // Claim it exactly once: only the first delivery moves it to paid. A retry of a run that died after this point
  // (deps.retry, granted by the fulfilment ledger to one process only) may pick up a quote it already moved to paid.
  const reclaim = deps.retry ? `,and(status.eq.paid,stripe_session_id.eq.${encodeURIComponent(session.id)})` : '';
  let claimed;
  try {
    claimed = await sbq(`quotes?id=eq.${q.id}&or=(status.in.(open,checkout,expired)${reclaim})`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'paid', stripe_session_id: session.id, hold_until: null, updated_at: now.toISOString() }),
    });
  } catch (e) {
    // The one-hold-per-date index: another client is checking out that date right now (this payment came in late).
    if (e.status === 409 || /duplicate key|23505/.test(e.body || '')) {
      await setStatus(q.id, 'failed');
      await deps.alert('Paid, but another client holds the date', `A ${pkgName} deposit of $${q.deposit} was paid for ${q.event_date} after its hold ran out, and another client is checking out that date. Nothing was booked. Decide in the app: confirm it anyway, or refund.`);
      return 'hold_lost';
    }
    throw e;
  }
  if (!claimed.length) return 'duplicate';
  // Last check before booking: the payment may have landed after its hold ran out and someone else booked.
  const avail = await checkDate(deps.sb, q.event_date, { startTime: q.start_time || '', minutes: q.minutes || 60, excludeQuoteId: q.id });
  if (avail.status !== 'free') {
    await setStatus(q.id, 'failed');
    await deps.alert('Paid, but the date is no longer free', `A ${pkgName} deposit of $${q.deposit} was paid for ${q.event_date}, but the date is now ${avail.status}. Nothing was booked. Call the client, then confirm it anyway or refund in Stripe (Needs your attention in the app).`);
    return 'date_unavailable';
  }
  try {
    const { bookingId } = await deps.book(q, session);
    await sbq(`quotes?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'booked', booking_id: bookingId || null, updated_at: now.toISOString() }) });
    // Customer-first (2026-12-29): a callback this client asked for earlier is obsolete once they have booked and paid
    // through the link, so it leaves Needs your attention. Premium, travel and corporate requests are left alone.
    if (q.client_id) await sbq(`callbacks?client_id=eq.${q.client_id}&kind=eq.callback&status=eq.requested`, { method: 'PATCH',
      body: JSON.stringify({ status: 'done', updated_at: now.toISOString() }) }).catch((e) => console.error('quote callback resolve', e.message));
    return 'booked';
  } catch (e) {
    // Left at 'paid' (not failed) so the ledger's retry and the hourly recovery can finish it.
    console.error('quote booking failed', q.id, e.message);
    if (deps.retry) await deps.alert('Paid, but the booking is not saved yet', `A $${q.deposit} deposit was paid for quote ${q.id} (${q.event_date}). Saving the booking failed twice: ${String(e.message).slice(0, 160)}. It will be retried hourly; you can also confirm it in the app.`);
    throw e;
  }
}

async function setStatus(id, status) {
  await sbq(`quotes?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ status, updated_at: new Date().toISOString() }) }).catch((e) => console.error('quote status', e.message));
}

/** Close quotes past their expiry and release holds whose checkout ran out. Safe to run any time. */
export async function sweepQuotes(now = new Date()) {
  const iso = encodeURIComponent(now.toISOString());
  const released = await sbq(`quotes?status=eq.checkout&hold_until=lt.${iso}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: 'open', hold_until: null, stripe_session_url: null }) }).catch(() => []);
  const expired = await sbq(`quotes?status=eq.open&expires_at=lt.${iso}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: 'expired' }) }).catch(() => []);
  return { released: released.length, expired: expired.length };
}
