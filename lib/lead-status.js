// Structured lead statuses (Aura 2.0, 2026-12-25). Stored in clients.lead_status (new, nullable column).
// The older free-text `status` column and its workflows are untouched; this is an additional, structured field.

export const LEAD_STATUSES = {
  new_inquiry: 'New inquiry',
  qualified: 'Qualified',
  not_yet_ready: 'Not yet ready',
  quote_sent: 'Quote or booking link sent',
  followup_scheduled: 'Follow-up scheduled',
  premium_opportunity: 'Premium opportunity',
  corporate_opportunity: 'Corporate opportunity',
  callback_requested: 'Callback requested',
  callback_scheduled: 'Callback scheduled',
  deposit_pending: 'Deposit pending',
  booking_confirmed: 'Booking confirmed',
  declined: 'Declined',
  lost: 'Lost',
  unavailable: 'Unavailable',
  spam: 'Spam',
};

/** Statuses that a later, weaker event must never overwrite (a booked client stays booked). */
const STICKY = new Set(['booking_confirmed', 'deposit_pending']);
const LINK_OUT = new Set(['quote_sent', 'followup_scheduled', 'premium_opportunity', 'corporate_opportunity']);
const WEAKER = new Set(['new_inquiry', 'qualified', 'not_yet_ready', 'callback_requested']);

/** Should `next` replace `current`? */
export function canMove(current, next) {
  if (!next || !(next in LEAD_STATUSES)) return false;
  if (!current) return true;
  if (STICKY.has(current) && !['booking_confirmed', 'declined', 'lost'].includes(next)) return false;
  // A sent link (or a Premium / corporate opportunity) outranks softer states: a callback or "not ready" said on the same call must not hide the open quote
  // (the follow-ups and the analytics key off it). Found in simulated call 1, 2026-12-25.
  if (LINK_OUT.has(current) && WEAKER.has(next)) return false;
  return true;
}

/** Map a call's outcome to a status, owner and next action. */
export function fromOutcome(outcome, { linkSent = false, premium = false, callback = false, quoteReq = false, corporate = false, spam = false, dateStatus = '' } = {}) {
  if (spam) return { lead_status: 'spam', owner: null, next_action: null };
  if (linkSent) return { lead_status: 'quote_sent', owner: 'aura', next_action: 'Booking link sent; Aura follows up at 24h and 72h if unpaid' };
  if (premium) return { lead_status: 'premium_opportunity', owner: 'shine', next_action: 'Review and send the Premium quote' };
  if (corporate) return { lead_status: 'corporate_opportunity', owner: 'shine', next_action: 'Call back with a corporate proposal' };
  if (callback) return { lead_status: 'callback_requested', owner: 'shine', next_action: 'Call the client back' };
  if (quoteReq || outcome === 'quote_requested') return { lead_status: 'qualified', owner: 'shine', next_action: 'Confirm availability and send the exact quote (travel expenses, if any, are Shine\'s call)' };
  if (outcome === 'pricing_only') return { lead_status: 'new_inquiry', owner: null, next_action: null };      // saved, no follow-up asked for
  if (dateStatus === 'away') return { lead_status: 'unavailable', owner: 'shine', next_action: 'Shine travelling that date; offer another date' };
  if (dateStatus === 'hold') return { lead_status: 'qualified', owner: 'shine', next_action: 'Confirm whether the date works' };
  if (outcome === 'undecided') return { lead_status: 'not_yet_ready', owner: 'aura', next_action: 'Follow up when they are ready' };
  if (outcome === 'declined') return { lead_status: 'declined', owner: null, next_action: null };
  if (outcome === 'message') return { lead_status: null, owner: 'shine', next_action: 'Read the message' };
  return { lead_status: 'new_inquiry', owner: 'shine', next_action: 'Call back' };
}
