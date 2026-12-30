// Aura's website chat box (texasmentalist.com). The logic is in lib/webchat.js; this file is the door:
// who may call it (Shine's site only, CORS), how much (per-IP and per-chat limits), and the signed state.
//   POST {}                      -> { reply: greeting, state }
//   POST { state, text }         -> { reply, links: [{label,url}], state }
import { turn, newState, sign, verify, loadSettings, GREETING, MAX_CHARS, MAX_USER_TURNS } from '../lib/webchat.js';

export const config = { maxDuration: 60 };

const ORIGINS = [/^https:\/\/(www\.)?texasmentalist\.com$/, /^https:\/\/texasmentalist-web[\w-]*\.vercel\.app$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const allowed = (o) => !!o && ORIGINS.some((r) => r.test(o));

// Per warm instance: enough to stop a script hammering the model, never felt by a person typing.
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 10 * 60e3, max = 40;
  const list = (hits.get(ip) || []).filter((t) => now - t < win);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (allowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.status(allowed(origin) ? 204 : 403).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!allowed(origin)) return res.status(403).json({ error: 'Not allowed' });
  if (process.env.WEBCHAT_OFF === '1') return res.status(200).json({ reply: 'Chat is resting right now. You can reach Shine at (737) 271-5308 (call or text).', off: true });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (limited(ip)) return res.status(429).json({ reply: 'You are sending messages very quickly. Please wait a minute, or reach Shine at (737) 271-5308.' });

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  try {
    if (!body.state) { const st = newState(); return res.status(200).json({ reply: GREETING, state: sign(st) }); }
    const st = verify(body.state);
    if (!st) { const fresh = newState(); return res.status(200).json({ reply: `Let's start fresh. ${GREETING}`, state: sign(fresh), reset: true }); }
    const text = String(body.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
    if (!text) return res.status(400).json({ error: 'empty' });
    if ((st.n || 0) >= MAX_USER_TURNS) return res.status(200).json({ reply: 'This chat has gotten long. For anything else, Shine is at (737) 271-5308 (call or text), or use the contact form.', state: sign(st), done: true });
    const settings = await loadSettings();
    const out = await turn(st, text, { settings });
    console.log('webchat turn', st.id, st.n, out.links.length ? 'link' : '-', (st.f || []).length);
    // Cache use for this message (token counts only), kept out of the signed state; shown when the request asks for debug.
    const cache = out.state.cu; delete out.state.cu;
    return res.status(200).json({ reply: out.reply, links: out.links, state: sign(out.state), ...(body.debug === true && cache ? { cache } : {}) });
  } catch (e) {
    console.error('webchat error', e.message);
    return res.status(200).json({ reply: 'Sorry, something went wrong on my side. You can reach Shine at (737) 271-5308 (call or text).', error: true });
  }
}
