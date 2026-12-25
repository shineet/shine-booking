// Pricing links from Shine's app (2026-12-25 stabilization). The pricing page shows prices from its address
// (?type=private&only=signature&price=1800&dep=50...), so before this anyone could edit the address and pay less.
//
// Now: the app asks the server to SIGN a link it builds (dashboard token required). The server signs the exact
// parameters with a key only it holds. At checkout the page sends the address back; the server checks the signature
// and works the amount out itself with the same rules the page uses to draw the cards. A signed link books on
// payment. An unsigned link (every link sent before this change) can still be paid, so no client is turned away,
// but its booking waits for Shine to confirm (see lib/payments.js, "needs review").
import crypto from 'node:crypto';

const KEY = () => crypto.createHash('sha256').update('pricing-link|' + String(process.env.SUPABASE_SECRET_KEY || '')).digest();

/** Every parameter except sig, sorted, so the order of the address never matters. */
export function canonical(query) {
  const p = new URLSearchParams(String(query || '').replace(/^\?/, ''));
  return [...p.entries()].filter(([k]) => k !== 'sig').sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}
const mac = (query) => crypto.createHmac('sha256', KEY()).update(canonical(query)).digest('hex').slice(0, 32);

/** The query with its signature, for the app to send. */
export function signQuery(query) {
  const c = canonical(query);
  return `${c}&sig=${mac(c)}`;
}
export function verifyQuery(query) {
  const p = new URLSearchParams(String(query || '').replace(/^\?/, ''));
  const got = Buffer.from(String(p.get('sig') || ''));
  const want = Buffer.from(mac(query));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };

/**
 * The price of one choice on a pricing link, by the same rules pricing.html uses to draw it. Returns
 * { price, depPct, sc, baseDep, amount } (whole dollars) or null when the link does not offer that choice.
 * choice: { category: 'private'|'corporate', tier, strollingMinutes }
 */
// Card fees are OFF until Shine approves them (2026-12-25): eligibility (credit-only, card-network registration,
// disclosure) has not been verified. Set CARD_FEE_APPROVED=1 in Vercel, and CARD_FEE_ON in the pages, to turn back on.
export function cardFeeApproved() { return process.env.CARD_FEE_APPROVED === '1'; }

export function offerPrice(query, { category, tier, strollingMinutes } = {}) {
  const p = new URLSearchParams(String(query || '').replace(/^\?/, ''));
  const type = p.get('type') || 'both';
  const corp = category === 'corporate';
  if (!['private', 'corporate'].includes(category)) return null;
  if (type !== 'both' && type !== category && !(p.get('quote') === '1' && corp)) return null;
  const depPct = int(p.get('dep')) || 50;
  const sc = cardFeeApproved() ? Math.max(0, Math.min(10, int(p.get('sc')) || 0)) : 0;
  const travel = Math.max(0, int(p.get('tf')) || 0);
  let price = null;

  if (p.get('quote') === '1') {
    const m = /^quote([123])$/.exec(String(tier || ''));
    if (!m) return null;
    const base = int(p.get(`q${m[1]}p`));
    if (!base || base <= 0 || !p.get(`q${m[1]}t`)) return null;
    price = base + travel;
  } else if ((p.get('format') || 'stage') === 'strolling') {
    if (!['strolling-only', 'strolling-finale'].includes(tier)) return null;
    if (tier === 'strolling-finale' && p.get('nf') === '1') return null;
    const minutes = int(strollingMinutes) || int(p.get('dur')) || 60;
    if (minutes < 60 || minutes > 600 || minutes % 30) return null;
    const rate = int(p.get('sr')) || (corp ? 1000 : 400);
    const finale = int(p.get('sf')) || (corp ? 300 : 200);
    price = Math.round(rate * minutes / 60) + (tier === 'strolling-finale' ? finale : 0) + travel;
  } else {
    if (!['deluxe', 'signature', 'premium'].includes(tier)) return null;
    const only = (p.get('only') || '').toLowerCase();
    if (only && only !== tier) return null;
    const map = corp ? { deluxe: int(p.get('d1')) || 1000, signature: int(p.get('d2')) || 1200, premium: int(p.get('d3')) || 1500 }
      : { deluxe: int(p.get('d1')) || 400, signature: int(p.get('d2')) || 500, premium: int(p.get('d3')) || 600 };
    price = (only && int(p.get('price'))) || map[tier];
  }
  if (!price || price <= 0) return null;
  const baseDep = Math.round(price * depPct / 100);
  const amount = sc ? baseDep + Math.round(baseDep * sc / 100) : baseDep;
  return { price, depPct, sc, baseDep, amount };
}
