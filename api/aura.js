// Aura (2026-11-30): read only, except the family calendar note (2026-12-02, family_note_save). Shine's assistant on his Mac mini asks "any new magic leads today?", "when is my next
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
        // The family calendar (2026-12-02, Shine: "the family calendar ... where I also update my magic gigs can be seen by
        // me and Nadia and kids. I want to have read and write access in Aura for all"). The one place this key may WRITE:
        // the family_note row (the same text family.html edits). Writes say which version they read (updated_at), so an
        // edit made meanwhile on family.html is never overwritten.
        if (body.what === 'family_note') {
          const rows = await sb('family_note?id=eq.1&select=content,updated_at');
          res.status(200).json({ content: rows[0]?.content || '', updated_at: rows[0]?.updated_at || null }); return;
        }
        if (body.what === 'family_note_save') {
          const content = String(body.content ?? '');
          if (!content.trim() || content.length > 100000) { res.status(400).json({ error: 'content' }); return; }
          const rows = await sb('family_note?id=eq.1&select=content,updated_at');
          const now = rows[0]?.updated_at || null;
          if ((body.expect_updated_at || null) !== now) { res.status(409).json({ error: 'The calendar changed since it was read. Read it again, then make the change.', updated_at: now }); return; }
          // Never let a write silently drop most of the calendar.
          const before = String(rows[0]?.content || '');
          if (before.length > 400 && content.length < before.length * 0.6 && !body.allow_shrink) { res.status(400).json({ error: 'That would remove a lot of the calendar. Only change the lines asked for.' }); return; }
          const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/family_note`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'resolution=merge-duplicates,return=representation' },
            body: JSON.stringify({ id: 1, content, updated_at: new Date().toISOString() }) });
          if (!r.ok) { res.status(502).json({ error: 'save failed ' + r.status }); return; }
          const j = await r.json();
          res.status(200).json({ ok: true, updated_at: j[0]?.updated_at || null }); return;
        }
        res.status(400).json({ error: 'what: leads | shows | find (with q) | family_note | family_note_save' }); return;
      } catch (e) { res.status(500).json({ error: String(e.message || e) }); return; }
    }
