// One opt-out list for every sender (2026-12-28 audit, Phase 1).
//
// Before this, Outbound Aura kept her own list (outbound_suppression), the phone follow-ups read only
// clients.followup_optout, and the older senders (the inbound text and email replies, the Replies queue, the
// app's compose) read neither. Someone who told Aura to stop could still get an automatic answer from the
// old reply engine. Every customer send now asks this module first, and every opt-out is written to both places.
import { sbq } from './quotes.js';
import { suppressed as phoneSuppressed, suppress as suppressPhone } from './outbound-server.js';
import { suppressEmailFor } from './outbound-text.js';
import { emailKey, optOutIntent } from './outbound-msg.js';

export { optOutIntent };

const soft = (p, init) => sbq(p, init).catch((e) => { console.error('opt-out db', e.message); return null; });

async function emailSuppressed(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e.includes('@')) return false;
  const [s, c] = await Promise.all([
    soft(`outbound_suppression?phone10=eq.${encodeURIComponent(emailKey(e))}&select=phone10&limit=1`),
    soft(`clients?email=ilike.${encodeURIComponent(e)}&followup_optout=eq.true&select=id&limit=1`),
  ]);
  if (s === null) return true;   // unreadable list: do not send
  return (s && s.length > 0) || (c && c.length > 0);
}

/** May we message this person on this channel? channel: 'sms' | 'email'. Unreadable list = no. */
export async function optedOut({ phone, email, channel }) {
  if (channel === 'email') return emailSuppressed(email);
  return phoneSuppressed(phone);
}

/** Record an opt-out everywhere: the shared list, any open Aura assignment, and the phone follow-ups flag. */
export async function recordOptOut({ phone, email, words, source }) {
  const why = String(words || 'asked not to be contacted').slice(0, 120);
  if (phone) await suppressPhone(phone, why, source);   // also sets clients.followup_optout (outbound-server.js)
  if (email && String(email).includes('@')) {
    await suppressEmailFor(email, why, source);
    await soft(`clients?email=ilike.${encodeURIComponent(String(email).trim().toLowerCase())}`, { method: 'PATCH', body: JSON.stringify({ followup_optout: true }) });
  }
}
