// Aura 2.2: price acceptance and the sales funnel (2026-12-27). Pure functions, no I/O, no model calls.
//
// Price acceptance  how the caller felt about the LAST specific price they heard (accepted, positive, hesitant,
//                   rejected, pending, unknown). A reaction to the indicative range is kept apart: liking the range
//                   is not accepting a package, a final price, a booking or any follow-up.
// Funnel stage      where the opportunity stands: inquiry, partially_qualified, qualified, sales_ready,
//                   booking_pending, converted. "converted" only ever comes from a real booking or payment.
// Highest stage     the furthest VERIFIED milestone reached; it never goes down, while the current stage, the
//                   outcome and the next action follow what happened since.
// Lead outcome      active, deferred, declined, lost, unavailable, booked. "I just wanted a quote" is deferred,
//                   never lost or rejected.
// None of this is shown to callers or to Aura, and none of it can authorise or refuse a booking.

export const STAGES = ['inquiry', 'partially_qualified', 'qualified', 'sales_ready', 'booking_pending', 'converted'];
export const STAGE_LABELS = { inquiry: 'Inquiry', partially_qualified: 'Partially qualified', qualified: 'Qualified opportunity',
  sales_ready: 'Sales-ready opportunity', booking_pending: 'Booking pending', converted: 'Converted' };
export const ACCEPTANCE = ['accepted', 'positive', 'hesitant', 'rejected', 'pending', 'unknown'];
export const ACCEPTANCE_LABELS = { accepted: 'Accepted', positive: 'Positive indication', hesitant: 'Hesitant', rejected: 'Rejected',
  pending: 'Decision pending', unknown: 'Unknown' };
export const OUTCOMES = ['active', 'deferred', 'declined', 'lost', 'unavailable', 'booked'];
export const OUTCOME_LABELS = { active: 'Active', deferred: 'Deferred', declined: 'Declined', lost: 'Lost', unavailable: 'Unavailable', booked: 'Booked' };

const rank = (s) => Math.max(0, STAGES.indexOf(s));
export const higher = (a, b) => (rank(a) >= rank(b) ? a : b);

/** The analysis field from the 2.1 prompt (accepted/hesitant/too_high) is read too, so older calls still count. */
export function normalizeAcceptance(v) {
  const s = String(v || '').toLowerCase().trim();
  if (['accepted', 'positive', 'hesitant', 'rejected', 'pending', 'unknown'].includes(s)) return s;
  if (s === 'too_high') return 'rejected';
  return 'unknown';
}

/**
 * The acceptance that applies to the package quoted NOW. A reaction given to another package (Signature, then they
 * moved to Deluxe) does not carry over: it becomes unknown until they react to the new price.
 */
export function currentAcceptance({ status, forPackage, quotedPackage, basis, evidence } = {}) {
  let s = normalizeAcceptance(status);
  let note = null;
  if (s !== 'unknown' && forPackage && quotedPackage && forPackage !== quotedPackage) {
    note = `Reaction was to ${forPackage}; ${quotedPackage} not yet discussed.`; s = 'unknown';
  }
  return { status: s, basis: s === 'unknown' ? null : basis === 'explicit' ? 'explicit' : 'inferred', evidence: s === 'unknown' ? null : (evidence || null), note };
}

/**
 * f: facts about the lead. Everything is optional; missing facts never move a lead up.
 *   eventType, date, city, guests, corporate, premium
 *   acceptance (current, per currentAcceptance), rangeAcceptance
 *   interest, readiness, quoteRequested, consultationRequested, callbackRequested, linkRequested, linkSent
 *   quoteOpen (link issued, unpaid, not expired), paid (deposit or full payment), booked (booking confirmed)
 *   declinedContact, pricingOnly, dateTaken, lostStatus ('lost' | 'declined' | 'unavailable' set by Shine)
 */
export function funnelStage(f = {}) {
  if (f.booked || f.paid) return 'converted';
  // A link counts while it can still be paid; an expired or void link drops back (the highest stage remembers it).
  if (f.quoteOpen || (f.linkSent && f.quoteOpen === undefined)) return 'booking_pending';
  const genuine = !!f.eventType && !!(f.date || f.city);
  const acc = f.acceptance?.status || 'unknown';
  if (f.quoteRequested || f.linkRequested || f.readiness === 'ready' || (f.consultationRequested && (f.corporate || f.premium))) return 'sales_ready';
  const fits = ['accepted', 'positive'].includes(acc) || (acc === 'unknown' && ['accepted', 'positive'].includes(f.rangeAcceptance)) || f.interest === 'high';
  if (genuine && fits) return 'qualified';
  if (genuine) return 'partially_qualified';
  return 'inquiry';
}

export function leadOutcome(f = {}, stage) {
  if (stage === 'converted') return 'booked';
  if (['lost', 'declined', 'unavailable'].includes(f.lostStatus)) return f.lostStatus;
  if (f.dateTaken && !f.otherDateOffered) return 'unavailable';
  if (f.declinedContact) return 'declined';
  const acc = f.acceptance?.status || 'unknown';
  if (acc === 'rejected' && !f.callbackRequested && !f.quoteRequested) return 'declined';
  if (acc === 'pending' || f.pricingOnly || f.readiness === 'researching') return stage === 'booking_pending' ? 'active' : 'deferred';
  return 'active';
}

/** One plain next step for Shine. Payment and clashes first; never suggests contacting someone who declined. */
export function nextAction(f = {}, stage, outcome, ctx = {}) {
  if (outcome === 'booked') return 'Booked. Nothing to do until the event prep.';
  if (outcome === 'declined') return f.declinedContact ? 'Declined further contact. Keep for reference; do not reach out.' : 'Said the price does not work. No follow-up unless they come back.';
  if (outcome === 'unavailable') return 'Date already taken. Only if they asked: offer another date.';
  if (outcome === 'lost') return 'Marked lost.';
  if (stage === 'booking_pending') return 'Booking link sent. Watch for the deposit.';
  const acc = f.acceptance?.status || 'unknown';
  if (f.corporate) return 'Corporate: call back with a proposal.';
  if (f.premium) return 'Premium: prepare a customized proposal.';
  if (f.budget != null && ctx.price && f.budget < ctx.price) return 'Review whether an exception is commercially worthwhile.';
  if (f.quoteRequested) return 'Confirm availability and send the exact quote.';
  if (f.callbackRequested) return 'Call them back at the time they asked.';
  if (acc === 'hesitant') return 'Price hesitation. Shine to decide whether to offer an option.';
  if (acc === 'pending') return f.followupPermission === 'obtained' ? 'Waiting on their decision. Follow up as agreed.' : 'Waiting on their decision. No follow-up was agreed.';
  if (f.pricingOnly) return 'Wanted pricing only. No follow-up unless they come back.';
  if (stage === 'qualified') return 'Good fit. Worth a personal follow-up if they agreed to one.';
  return 'Gather the missing details if they get back in touch.';
}

/** Everything at once, for the lead assessment. prevHighest keeps the furthest milestone already verified. */
export function funnel(f = {}, prevHighest = null, ctx = {}) {
  const stage = funnelStage(f);
  const outcome = leadOutcome(f, stage);
  const highest = prevHighest && STAGES.includes(prevHighest) ? higher(prevHighest, stage) : stage;
  return { stage, highest, outcome, next: nextAction(f, stage, outcome, ctx), stageLabel: STAGE_LABELS[stage], highestLabel: STAGE_LABELS[highest], outcomeLabel: OUTCOME_LABELS[outcome] };
}

/**
 * Budget-fit component of sales potential from price acceptance. A stated figure is the stronger evidence and is used
 * instead (never both, so the same evidence is not counted twice). Unknown stays null: no penalty.
 */
export function acceptanceBudgetScore(status) {
  return { accepted: 100, positive: 75, hesitant: 45, pending: null, rejected: 15, unknown: null }[normalizeAcceptance(status)] ?? null;
}
