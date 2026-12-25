// A key only our own server code knows, derived from the Supabase secret (no new environment variable).
// select-package confirms a booking only when the Stripe webhook calls it with this key, so a web page can never
// book without the advance being paid (Shine 2026-12-25: "make some advance mandatory").
import crypto from 'node:crypto';
export function internalKey() {
  return crypto.createHash('sha256').update('select-package|' + String(process.env.SUPABASE_SECRET_KEY || '')).digest('hex');
}
export function isInternal(req) {
  const got = Buffer.from(String((req.headers || {})['x-internal-key'] || ''));
  const want = Buffer.from(internalKey());
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
