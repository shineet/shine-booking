// What to change on an existing contact who fills in the website form again.
//
// Both website paths (api/intake.js webform, api/email-reply.js Wix email) used
// to only touch last_activity when the email was already known. A past client
// or an old Lost/Inactive lead asking for a NEW date kept their old status and
// old date, so the lead sat in a hidden section and Shine could not find it
// (a Dec 31 request, 2026-12-05).
//
// Rules:
// - Closed contacts (lost, inactive, declined, completed, cancelled) and open leads whose
//   event date has passed are a fresh lead again: status new, the new event
//   details, lead source Website form.
// - Open leads (still talking) keep their status; a new date or event type from
//   the form replaces the old one.
// - Booked clients (booked through contract_signed) keep everything: their gig
//   is real. The request shows as an unanswered message instead.
// Every case appends the form message to notes, dated, so nothing is lost.
// sub.source (2026-12-28): a returning contact from Bark or another marketplace uses the same rules, under its own source.

const CLOSED = new Set(['lost', 'inactive', 'declined', 'completed', 'cancelled']);
const CONFIRMED = new Set(['booked', 'intake_sent', 'intake_completed', 'contract_sent', 'contract_signed']);

export function repeatLeadPatch(client, sub, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const status = String(client?.status || 'new');
  const patch = { last_activity: now.toISOString(), last_channel: sub.channel || 'web' };

  const oldDate = client?.event_date || null;
  const datePassed = !!oldDate && oldDate < today;
  const reopen = CLOSED.has(status) || (!CONFIRMED.has(status) && datePassed);

  if (reopen) {
    patch.status = 'new';
    patch.lead_source = sub.source || 'Website form';
    patch.hot_lead = false;
    patch.event_date = sub.eventDate || null;   // an old date would bury it again
    if (sub.eventType) patch.event_type = sub.eventType;
    if (sub.guests) patch.guests = sub.guests;
  } else if (!CONFIRMED.has(status)) {
    if (sub.eventDate) patch.event_date = sub.eventDate;
    if (sub.eventType) patch.event_type = sub.eventType;
    if (sub.guests) patch.guests = sub.guests;
  }
  if (sub.phone && !client?.phone) patch.phone = sub.phone;

  const line = [
    `${sub.source || 'Website form'} again ${today}`,
    sub.eventDate && `date ${sub.eventDate}`,
    sub.eventType && `event ${sub.eventType}`,
    sub.guests && `guests ${sub.guests}`,
  ].filter(Boolean).join(', ') + (sub.message ? `: ${sub.message}` : '');
  patch.notes = [client?.notes, line].filter(Boolean).join('\n\n').slice(0, 8000);

  return { patch, reopened: reopen };
}
