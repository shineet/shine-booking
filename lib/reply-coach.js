// The reply coach (2026-12-23, Shine: "I don't want a dumb agent ... extend it to reply to any lead").
//
// Every lead reply the app writes gets a second read before it is saved or sent: once as the client, once as a
// booking coach for a performer whose corporate floor is $2,500. It may sharpen the reply, and it leaves two or three lines to
// Shine ("My suggestions") on what it changed and anything he should know before it goes. It never adds facts:
// no prices, no availability, no promises that are not already in the draft or the thread.
//
// Everything here is best effort. The first draft is already good enough to send; if the coach is slow, refuses,
// or returns anything odd, the caller gets the first draft back untouched and no suggestions. A lead reply must
// never fail because the second read did.
//
// learnFromEdit: when Shine edits a draft before sending, the difference can show a lasting preference ("never
// offer strolling to a birthday", "always ask for the venue address"). One short rule is added to his own
// instructions in Settings, under "Learned from your edits", where he can see, change or delete it.

import { claudeText } from './claude-text.js';

const MODEL = 'claude-opus-5-5';
const LEARNED = 'Learned from your edits:';

async function ask(system, user, { maxTokens = 2000, timeoutMs = 25000 } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
    });
    if (!r.ok) { console.error('reply-coach:', r.status, (await r.text()).slice(0, 200)); return ''; }
    const data = await r.json();
    if (data.stop_reason === 'refusal' || data.stop_reason === 'max_tokens') return '';
    return claudeText(data);
  } catch (e) {
    console.error('reply-coach:', e.name === 'AbortError' ? 'timed out' : e.message);
    return '';
  } finally { clearTimeout(timer); }
}

/// The last JSON object in a model reply, or null.
export function lastJson(text) {
  const s = String(text || '').replace(/```(?:json)?/g, '');
  for (let i = s.lastIndexOf('{'); i >= 0; i = s.lastIndexOf('{', i - 1)) {
    for (let j = s.lastIndexOf('}'); j > i; j = s.lastIndexOf('}', j - 1)) {
      try { const o = JSON.parse(s.slice(i, j + 1)); if (o && typeof o === 'object') return o; } catch {}
    }
  }
  return null;
}

const noDash = (s) => String(s || '').replace(/\s*[—–]\s*/g, ', ');

/// Checks a coached reply before it may replace the first draft. Pure, so it can be tested.
export function acceptCoached(original, coached, channel) {
  const c = String(coached || '').trim();
  if (c.length < 20) return false;
  if (channel === 'sms' && c.length > 1550) return false;
  // It must not grow a lot (the coach sharpens; it does not pad) or lose most of the reply.
  if (c.length > original.length * 1.6 + 200 || c.length < original.length * 0.35) return false;
  // No new money: any dollar figure must already be in the original.
  const money = (t) => new Set((t.match(/\$\s?\d[\d,]*/g) || []).map((m) => m.replace(/\s/g, '')));
  const was = money(original);
  for (const m of money(c)) if (!was.has(m)) return false;
  // Never the internal tags or the lead-info block.
  if (/\[(PRICING_REQUESTED|BOOKING_INTENT|LEAD_INFO)\]/.test(c)) return false;
  return true;
}

/// draft: the reply text as it would be sent. thread: earlier messages, oldest first, as plain text.
/// Returns { text, suggestions } where text is the draft itself when the coach adds nothing safe.
export async function coachReply({ draft, channel = 'email', thread = '', client = '', guidance = '', today = '', timeoutMs = 25000 }) {
  const original = String(draft || '').trim();
  if (!original || !process.env.ANTHROPIC_KEY) return { text: original, suggestions: [] };
  const system = `You coach Shine Thankappan, a mentalist and magician in Austin, Texas, on replies to booking enquiries. His corporate floor is $2,500 (private parties start lower; never state, change or guess a price yourself); his stage show is his strength and headline (strolling is an add-on, offered only where it fits a mingling crowd or when asked). His goal with every lead: move to a quote and a booking without sounding salesy, and never lose a good lead to a slow, vague or generic reply.

You get a reply already written in his voice. Read it twice: once as this client, once as his booking coach.
- Does it answer everything the client asked? Does it ask for anything they already gave?
- Is the next step clear and easy (a call, the questionnaire, the packages), and does it end on it?
- Does the format fit the event (stage show first; strolling only where it fits)?
- Does it protect his price (no discounting language, no "cheap", no apologising for cost)?
- Is the tone right for this person (a planner wants it crisp, a parent planning a birthday wants warmth)?
- Anything risky: a promise of availability, a price, a detail not in the thread?
Then return the best version. Keep his voice, his layout (greeting line, blank lines, sign-off and signature exactly as they are) and every fact. Never add a price, a date, availability, a package name or a promise that is not already in the reply or the thread. If the reply is already right, return it unchanged and say so.${channel === 'sms' ? ' It is a text message: keep it short, under 1,500 characters, no email layout.' : ''}${guidance ? `\n\nShine's own standing instructions (follow them):\n${guidance}` : ''}
No em dashes anywhere.

Answer with ONLY a JSON object: {"reply": "<the reply as it should go out>", "suggestions": ["<2 or 3 short lines to Shine: what you changed and why, or what he should know or ask before sending. Empty list if nothing>"]}`;
  const user = `${today ? `Today: ${today}\n` : ''}${client ? `About this lead: ${client}\n` : ''}${thread ? `\nThe conversation so far, oldest first:\n${thread}\n` : ''}\nThe reply drafted for Shine (${channel}):\n"""\n${original}\n"""`;
  const j = lastJson(await ask(system, user, { timeoutMs }));
  if (!j) return { text: original, suggestions: [] };
  const suggestions = (Array.isArray(j.suggestions) ? j.suggestions : []).map((s) => noDash(s).trim()).filter(Boolean).slice(0, 3);
  const coached = noDash(j.reply);
  // A refused rewrite takes its notes with it: they describe changes that are not in the reply.
  if (!acceptCoached(original, coached, channel)) { console.error('reply-coach: rewrite refused, first draft kept'); return { text: original, suggestions: [] }; }
  return { text: coached.trim(), suggestions };
}

/// One general rule from how Shine changed a draft, or '' when the change only fits this reply.
export async function learnFromEdit({ draft, sent, guidance = '' }) {
  const a = String(draft || '').trim(), b = String(sent || '').trim();
  if (!a || !b || a === b || !process.env.ANTHROPIC_KEY) return '';
  const system = `Shine edited a reply to a booking lead before sending it. Decide whether his edit shows a LASTING preference that should apply to every future reply (how he positions his show, words he uses or never uses, what he always asks for, how he handles price or format, tone, length, sign-off). If so, state it as ONE short general rule in the second person ("Always ...", "Never ..."). If the edit only fits this one reply (a fact, a date, a name, a one-off detail), answer with an empty rule. Do not repeat a rule he already has. No em dashes.
Answer with ONLY a JSON object: {"rule": "<one rule or empty>"}`;
  const user = `${guidance ? `His standing instructions now:\n${guidance}\n\n` : ''}Draft:\n"""\n${a}\n"""\n\nWhat he sent:\n"""\n${b}\n"""`;
  const j = lastJson(await ask(system, user, { maxTokens: 800, timeoutMs: 20000 }));
  const rule = noDash(j?.rule || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return rule.length >= 8 ? rule : '';
}

/// His guidance text with the rule added under "Learned from your edits:" (created if missing). Pure.
export function withLearnedRule(guidance, rule) {
  const g = String(guidance || '').trimEnd();
  if (!rule || g.toLowerCase().includes(rule.toLowerCase())) return g;
  if (!g.includes(LEARNED)) return `${g}${g ? '\n\n' : ''}${LEARNED}\n- ${rule}`;
  return `${g}\n- ${rule}`;
}

/// Saves the coach's notes on the draft row it made, after that row is in. A separate, best-effort write, so a
/// problem here can never cost the draft or the client's message (a bulk insert with mismatched keys is refused
/// whole; see email-reply.js).
export async function saveCoach({ clientId, createdAt, suggestions }) {
  if (!clientId || !createdAt || !suggestions || !suggestions.length) return;
  try {
    const url = `${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${encodeURIComponent(clientId)}&direction=eq.outbound&created_at=eq.${encodeURIComponent(createdAt)}`;
    const r = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
      body: JSON.stringify({ coach: { suggestions, at: new Date().toISOString() } }),
    });
    if (!r.ok) console.error('reply-coach: save failed', r.status, (await r.text()).slice(0, 200));
  } catch (e) { console.error('reply-coach: save failed', e.message); }
}

/// Adds a rule learned from an edit to his instructions in Settings. Best effort; never throws.
export async function learnAndSave({ draft, sent }) {
  try {
    const h = { 'Content-Type': 'application/json', apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}` };
    const g = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1&select=ai_guidance&limit=1`, { headers: h });
    const rows = await g.json();
    const guidance = (Array.isArray(rows) && rows[0] && rows[0].ai_guidance) || '';
    const rule = await learnFromEdit({ draft, sent, guidance });
    if (!rule) return '';
    const next = withLearnedRule(guidance, rule);
    if (next === String(guidance).trimEnd()) return '';
    const p = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1`, { method: 'PATCH', headers: h, body: JSON.stringify({ ai_guidance: next }) });
    if (!p.ok) { console.error('reply-coach: learn save failed', p.status); return ''; }
    console.log('reply-coach: learned', rule);
    return rule;
  } catch (e) { console.error('reply-coach: learn failed', e.message); return ''; }
}
