// Aura, read only (2026-11-30). Shine's assistant on his Mac mini asks "any new magic leads today?", "when is my next
// show?". Its own key (AURA_READ_TOKEN); only GETs to Supabase, never a write.
import crypto from 'node:crypto';

const SB_HDR = () => ({
  'apikey': process.env.SUPABASE_SECRET_KEY,
  'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
  'Content-Type': 'application/json',
});

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).end(); return; }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};

      const key = String(req.headers['x-aura-token'] || '');
      const want = process.env.AURA_READ_TOKEN || '';
      if (!want || key.length !== want.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want))) {
        res.status(401).json({ error: 'unauthorized' }); return;
      }
      const sb = (q) => fetch(`${process.env.SUPABASE_URL}/rest/v1/${q}`, { headers: SB_HDR() }).then(async (r) => (r.ok ? r.json() : []));
      // Long text fields trimmed so a reply stays small.
      const trim = (rows) => (Array.isArray(rows) ? rows : []).map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) =>
        [k, typeof v === 'string' && v.length > 600 ? v.slice(0, 600) + '…' : v])));
      const today = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);   // Central time, near enough
      const q = String(body.q || '').replace(/[^\w @.\-']/g, '').slice(0, 60);
      try {
        if (body.what === 'leads') {
          const since = /^\d{4}-\d{2}-\d{2}$/.test(body.since || '') ? body.since : today;
          const [clients, bookings] = await Promise.all([
            sb(`clients?created_at=gte.${since}&order=created_at.desc&limit=40&select=*`),
            sb(`bookings?created_at=gte.${since}&order=created_at.desc&limit=40&select=*`),
          ]);
          res.status(200).json({ since, clients: trim(clients), bookings: trim(bookings) }); return;
        }
        if (body.what === 'shows') {
          const rows = await sb(`bookings?event_date=gte.${today}&order=event_date.asc&limit=${Math.min(Number(body.limit) || 8, 30)}&select=*`);
          res.status(200).json({ today, bookings: trim(rows) }); return;
        }
        if (body.what === 'find' && q) {
          const like = encodeURIComponent(`*${q}*`);
          const [clients, bookings] = await Promise.all([
            sb(`clients?or=(name.ilike.${like},email.ilike.${like},phone.ilike.${like})&limit=10&select=*`),
            sb(`bookings?or=(client_name.ilike.${like},client_email.ilike.${like},event_type.ilike.${like})&order=event_date.desc&limit=15&select=*`),
          ]);
          res.status(200).json({ clients: trim(clients), bookings: trim(bookings) }); return;
        }
        res.status(400).json({ error: 'what: leads | shows | find (with q)' }); return;
      } catch (e) { res.status(500).json({ error: String(e.message || e) }); return; }
    }
