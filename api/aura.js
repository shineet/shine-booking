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
        // A Bark lead (2026-12-06, Shine: "When ever I [click Contact on Bark], Can the Aura desk create a lead in my booking
        // app and give me a notification to open the lead"). The second place this key writes: one new client row with
        // lead_source Bark, never a change to anything else. Bark's job number in the notes keeps it from being added twice;
        // a repeat only fills a phone or email that was missing.
        if (body.what === 'bark_lead') {
          const s = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) || null);
          const barkId = String(body.bark_id || '').replace(/\D/g, '').slice(0, 15);
          const name = s(body.name, 80);
          if (!barkId || !name) { res.status(400).json({ error: 'bark_id and name are required' }); return; }
          const tag = `Bark #${barkId}`;
          const found = await sb(`clients?notes=ilike.${encodeURIComponent(`*${tag}*`)}&limit=1&select=id,name,phone,email`);
          const phone = s(body.phone, 30), email = s(body.email, 120);
          if (found[0]) {
            const patch = {};
            if (phone && !found[0].phone) patch.phone = phone;
            if (email && !found[0].email) patch.email = email;
            if (Object.keys(patch).length) await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${found[0].id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify(patch) });
            res.status(200).json({ ok: true, existing: true, id: found[0].id, filled: Object.keys(patch) }); return;
          }
          const date = /^\d{4}-\d{2}-\d{2}$/.test(body.event_date || '') ? body.event_date : null;
          const notes = [tag, s(body.notes, 3000), s(body.link, 400) && `Bark: ${s(body.link, 400)}`].filter(Boolean).join('\n');
          const row = { name, phone, email, event_type: s(body.event_type, 60), event_date: date, start_time: s(body.start_time, 40),
            guests: s(body.guests, 40), venue: s(body.venue, 200), status: 'new', lead_source: 'Bark', last_activity: new Date().toISOString(), notes };
          const ins = (r) => fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify([r]) })
            .then(async (x) => { const j = await x.json().catch(() => null); return x.ok && Array.isArray(j) ? j[0] : (console.error('bark lead insert', x.status, JSON.stringify(j).slice(0, 300)), null); });
          // Never drop a lead: if a column is refused, keep the core and fold the rest into the notes (as intake.js does).
          let client = await ins(Object.fromEntries(Object.entries(row).filter(([, v]) => v != null)));
          if (!client) {
            const extra = [row.event_type && `Event: ${row.event_type}`, row.start_time && `Time: ${row.start_time}`, row.guests && `Guests: ${row.guests}`, row.venue && `Where: ${row.venue}`].filter(Boolean).join(' | ');
            client = await ins(Object.fromEntries(Object.entries({ name, phone, email, event_date: date, status: 'new', lead_source: 'Bark', last_activity: row.last_activity, notes: [notes, extra].filter(Boolean).join('\n') }).filter(([, v]) => v != null)));
          }
          if (!client) { res.status(502).json({ error: 'could not save the lead' }); return; }
          try { const { notifyNewLead } = await import('../lib/apns.js'); await notifyNewLead({ clientName: name, source: 'Bark', clientId: client.id }); } catch (e) { console.error('bark lead push', e.message); }
          res.status(200).json({ ok: true, id: client.id }); return;
        }
        // Why a push did not arrive (2026-12-06): is APNs set up, and which phones are registered. Read only, no tokens shown.
        // One test push to his phones, with Apple's answer per device (2026-12-06: the Bark lead push never arrived).
        if (body.what === 'push_test') {
          const { notify, lastPushResults } = await import('../lib/apns.js');
          await notify({ title: 'Test from Aura', body: 'Checking that booking app notifications reach you.' });
          res.status(200).json({ results: lastPushResults() }); return;
        }
        if (body.what === 'push_check') {
          const rows = await sb('device_tokens?select=environment,platform,last_seen');
          res.status(200).json({ configured: !!(process.env.APNS_KEY && process.env.APNS_KEY_ID && process.env.APNS_TEAM_ID && process.env.APNS_BUNDLE_ID), bundle: process.env.APNS_BUNDLE_ID || null,
            devices: (Array.isArray(rows) ? rows : []).map((r) => ({ env: r.environment, platform: r.platform, lastSeen: r.last_seen })) }); return;
        }
        res.status(400).json({ error: 'what: leads | shows | find (with q) | family_note | family_note_save | bark_lead | push_check' }); return;
      } catch (e) { res.status(500).json({ error: String(e.message || e) }); return; }
    }
