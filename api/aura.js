// Aura (2026-11-30): read only (calls Aura answered too, 2026-12-29), except the family calendar note (2026-12-02, family_note_save). Shine's assistant on his Mac mini asks "any new magic leads today?", "when is my next
// show?". Its own key (AURA_READ_TOKEN). Writes only where marked: the family note, a Bark or GigSalad lead, and lead reply drafts
// (sent only on Shine's own "send it").
import crypto from 'node:crypto';
import { threadHeaders, lastInboundMessageId } from '../lib/email-thread.js';

// A US phone number as Twilio wants it (+1XXXXXXXXXX), or null when there is none to text.
function smsPhone(p) {
  const d = String(p || '').replace(/[^0-9]/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  if (String(p || '').trim().startsWith('+') && d.length >= 11 && d.length <= 15) return '+' + d;
  return null;
}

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
        // Calls Aura answered on the business line (2026-12-29, Shine: "find out who called and how aura answered"; the call
        // log only took the dashboard token, so Aura on the mini could not read it). Read only. By number, by id, or since a
        // day; the transcript in full only for one call.
        if (body.what === 'calls') {
          const digits = String(body.number || '').replace(/[^0-9]/g, '').slice(-10);
          const id = String(body.call_id || '').replace(/[^\w:.-]/g, '').slice(0, 90);
          const since = /^\d{4}-\d{2}-\d{2}$/.test(body.since || '') ? body.since : new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
          const cols = 'call_id,created_at,started_at,from_number,handled_by,outcome,duration_sec,lead_status,client_id,summary,callback,flags';
          const filter = id ? `call_id=eq.${encodeURIComponent(id)}` : digits.length === 10 ? `from_number=like.*${digits}` : `created_at=gte.${since}`;
          const rows = await sb(`aura_calls?${filter}&order=created_at.desc&limit=${Math.min(Number(body.limit) || 10, 30)}&select=${cols}${id || digits.length === 10 ? ',transcript' : ''}`);
          const ids = [...new Set(rows.map((r) => r.client_id).filter(Boolean))];
          const names = ids.length ? await sb(`clients?id=in.(${ids.map(encodeURIComponent).join(',')})&select=id,name,phone,email`) : [];
          const one = rows.length === 1;
          res.status(200).json({ calls: rows.map((r) => ({ ...r, transcript: r.transcript ? (one ? String(r.transcript).slice(0, 8000) : String(r.transcript).slice(0, 600) + (r.transcript.length > 600 ? '…' : '')) : null,
            client: names.find((c) => c.id === r.client_id) || null })) }); return;
        }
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
        // A GigSalad (or The Bash, Thumbtack, other) lead (2026-12-11, Shine: "build the capability to add a lead in booking
        // app from Gigsalad"). Same rules as Bark: one new client row, never a change to anything else. GigSalad gives no
        // job number in its mail, so the tag is the name, date and city it gives ("GigSalad: Carol, 2027-10-23, Goldthwaite,
        // TX"); a lead already in the app under the same first name and event date (typed in by hand) also counts as there.
        if (body.what === 'bark_lead' || body.what === 'marketplace_lead') {
          const s = (v, n = 200) => (v == null ? null : String(v).trim().slice(0, n) || null);
          const SOURCES = { bark: 'Bark', gigsalad: 'GigSalad', thebash: 'TheBash', thumbtack: 'Thumbtack', other: 'Other' };
          const source = body.what === 'bark_lead' ? 'Bark' : SOURCES[String(body.source || '').toLowerCase().replace(/[^a-z]/g, '')];
          const barkId = String(body.bark_id || '').replace(/\D/g, '').slice(0, 15);
          const name = s(body.name, 80);
          const date0 = /^\d{4}-\d{2}-\d{2}$/.test(body.event_date || '') && !isNaN(Date.parse(body.event_date)) ? body.event_date : null;
          if (!source || !name) { res.status(400).json({ error: 'name and source (GigSalad, TheBash, Thumbtack, Bark, Other) are required' }); return; }
          if (source === 'Bark' && !barkId) { res.status(400).json({ error: 'bark_id is required for a Bark lead' }); return; }
          const ref = s(body.ref, 120)?.replace(/[*,()]/g, ' ').replace(/\s+/g, ' ').trim();
          // Stored exactly as searched: no commas, brackets or stars (they mean something in a PostgREST filter).
          const tag = source === 'Bark' ? `Bark #${barkId}` : `${source}: ${ref || [name, date0, s(body.venue, 60)].filter(Boolean).join(' ')}`.replace(/[*,()]/g, ' ').replace(/\s+/g, ' ').trim();
          let found = await sb(`clients?notes=ilike.${encodeURIComponent(`*${tag}*`)}&limit=1&select=*`);
          if (!found[0] && source !== 'Bark' && date0) {
            const first = name.split(/\s+/)[0].replace(/[^\w'-]/g, '');
            if (first) found = await sb(`clients?event_date=eq.${date0}&name=ilike.${encodeURIComponent(`${first}*`)}&limit=1&select=*`);
          }
          const phone = s(body.phone, 30), email = s(body.email, 120);
          // One lead per person (2026-12-28 audit): a marketplace lead from someone already in the app (same phone or
          // email, e.g. they texted first or booked before) updates that record with the same rules as a returning
          // website lead, instead of becoming a second row. The tag goes into the notes so a re-sent lead matches.
          if (!found[0] && (phone || email)) {
            const ten = String(phone || '').replace(/\D/g, '').slice(-10);
            const byPhone = ten.length === 10 ? await sb(`clients?phone=ilike.${encodeURIComponent(`*${ten.slice(0, 3)}*${ten.slice(3, 6)}*${ten.slice(6)}`)}&order=created_at.desc&limit=1&select=*`) : [];
            const byEmail = !byPhone[0] && email && email.includes('@') ? await sb(`clients?email=ilike.${encodeURIComponent(email.toLowerCase())}&order=created_at.desc&limit=1&select=*`) : [];
            const same = byPhone[0] || byEmail[0];
            if (same) {
              const { repeatLeadPatch } = await import('../lib/repeat-lead.js');
              const date1 = /^\d{4}-\d{2}-\d{2}$/.test(body.event_date || '') ? body.event_date : null;
              const { patch, reopened } = repeatLeadPatch(same, { channel: 'email', source, eventDate: date1, eventType: s(body.event_type, 60), guests: s(body.guests, 40), phone, message: [tag, s(body.notes, 2000)].filter(Boolean).join(' | ') });
              if (email && !same.email) patch.email = email;
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${same.id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify(patch) });
              const merged = { ...same, ...patch };
              try { const { notifyNewLead } = await import('../lib/apns.js'); await notifyNewLead({ clientName: merged.name || name, source, clientId: same.id }); } catch (e) { console.error('marketplace lead push', e.message); }
              let aura = null;
              if (source === 'Bark' && reopened) { try { const { autoFromLead } = await import('../lib/outbound-text.js'); aura = await autoFromLead({ ...merged, city: s(body.city, 80) }, { barkId }); } catch (e) { console.error('bark lead aura', e.message); } }
              res.status(200).json({ ok: true, existing: true, matched: byPhone[0] ? 'phone' : 'email', reopened, id: same.id, ...(aura ? { aura } : {}) }); return;
            }
          }
          if (found[0]) {
            const patch = {};
            if (phone && !found[0].phone) patch.phone = phone;
            if (email && !found[0].email) patch.email = email;
            // 2026-12-30 (Susana): a lead added by hand first (the Aura app, before the Bark mail was read) kept only what was
            // typed. Fill every empty field from the marketplace's own details, add its questions and answers to the notes
            // once, and name the real source. Nothing already on the lead is overwritten.
            const f0 = found[0], date1 = /^\d{4}-\d{2}-\d{2}$/.test(body.event_date || '') ? body.event_date : null;
            for (const [k, v] of [['event_type', s(body.event_type, 60)], ['event_date', date1], ['start_time', s(body.start_time, 40)], ['guests', s(body.guests, 40)], ['venue', s(body.venue, 200)]]) if (v && !f0[k]) patch[k] = v;
            if ((!f0.lead_source || f0.lead_source === 'Other') && source !== 'Other') patch.lead_source = source;
            const more = s(body.notes, 3000);
            if (more && !String(f0.notes || '').includes(more.split('\n').slice(1, 3).join('\n') || more.slice(0, 80))) patch.notes = [f0.notes, `${tag}\n${more}`].filter(Boolean).join('\n').slice(0, 8000);
            if (Object.keys(patch).length) await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${found[0].id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify(patch) });
            // 2026-12-30: start:true (Shine asked Aura to start the conversation, e.g. a GigSalad lead once its phone and
            // email show) gives the lead Aura's first message, the same flow as a new Bark lead. autoFromLead skips anyone
            // Aura is already talking with.
            let aura = null;
            if (body.start === true && source !== 'Bark') { try { const { autoFromLead } = await import('../lib/outbound-text.js'); aura = await autoFromLead({ ...found[0], ...patch, city: s(body.city, 80) }, { origin: String(source).toLowerCase().replace(/[^a-z]/g, '') }); } catch (e) { console.error('marketplace lead aura', e.message); } }
            res.status(200).json({ ok: true, existing: true, id: found[0].id, filled: Object.keys(patch), ...(aura ? { aura } : {}) }); return;
          }
          const date = /^\d{4}-\d{2}-\d{2}$/.test(body.event_date || '') ? body.event_date : null;
          const notes = [tag, s(body.notes, 3000), s(body.link, 400) && `${source}: ${s(body.link, 400)}`].filter(Boolean).join('\n');
          const row = { name, phone, email, event_type: s(body.event_type, 60), event_date: date, start_time: s(body.start_time, 40),
            guests: s(body.guests, 40), venue: s(body.venue, 200), status: 'new', lead_source: source, last_activity: new Date().toISOString(), notes };
          const ins = (r) => fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify([r]) })
            .then(async (x) => { const j = await x.json().catch(() => null); return x.ok && Array.isArray(j) ? j[0] : (console.error('bark lead insert', x.status, JSON.stringify(j).slice(0, 300)), null); });
          // Never drop a lead: if a column is refused, keep the core and fold the rest into the notes (as intake.js does).
          let client = await ins(Object.fromEntries(Object.entries(row).filter(([, v]) => v != null)));
          if (!client) {
            const extra = [row.event_type && `Event: ${row.event_type}`, row.start_time && `Time: ${row.start_time}`, row.guests && `Guests: ${row.guests}`, row.venue && `Where: ${row.venue}`].filter(Boolean).join(' | ');
            client = await ins(Object.fromEntries(Object.entries({ name, phone, email, event_date: date, status: 'new', lead_source: source, last_activity: row.last_activity, notes: [notes, extra].filter(Boolean).join('\n') }).filter(([, v]) => v != null)));
          }
          if (!client) { res.status(502).json({ error: 'could not save the lead' }); return; }
          try { const { notifyNewLead } = await import('../lib/apns.js'); await notifyNewLead({ clientName: name, source, clientId: client.id }); } catch (e) { console.error('marketplace lead push', e.message); }
          // Outbound Aura (2026-12-29): a new Bark lead gets Aura's first reply. Never blocks or fails the save.
          let aura = null;
          if (source === 'Bark') { try { const { autoFromLead } = await import('../lib/outbound-text.js'); aura = await autoFromLead({ ...client, city: s(body.city, 80) }, { barkId }); } catch (e) { console.error('bark lead aura', e.message); } }
          else if (body.start === true) { try { const { autoFromLead } = await import('../lib/outbound-text.js'); aura = await autoFromLead({ ...client, city: s(body.city, 80) }, { origin: String(source).toLowerCase().replace(/[^a-z]/g, '') }); } catch (e) { console.error('marketplace lead aura', e.message); } }
          res.status(200).json({ ok: true, id: client.id, ...(aura ? { aura } : {}) }); return;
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
        // REPLYING TO A LEAD FROM AURA (2026-12-11, Shine: "Hey Aura, respond to xxxx with pricing options ... she should
        // always put shine@texasmentalist as the from id. And it should appear in the booking app"). Three steps, and
        // nothing reaches a client without the last one, which Aura calls only on Shine's "send it" for that draft:
        //   lead_context      everything needed to write the reply: the lead, the whole thread, drafts waiting, and what
        //                     past shows were booked for (so prices stay in line with what he charges)
        //   lead_reply_save   the draft, as a pending_review email in the Replies tab (or a revision of one)
        //   lead_reply_send   sends that draft from shine@texasmentalist.com, threaded on their last email with their CC
        //                     list, and marks it sent in the lead's conversation (the same send as the Replies tab)
        if (body.what === 'lead_context') {
          const id = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          if (!id) { res.status(400).json({ error: 'client_id (from find) is required' }); return; }
          const [clients, msgs, past] = await Promise.all([
            sb(`clients?id=eq.${id}&limit=1&select=*`),
            sb(`messages?client_id=eq.${id}&order=created_at.desc&limit=40&select=id,channel,direction,content,status,to_address,cc_address,email_subject,created_at`),
            sb(`bookings?fee=not.is.null&order=event_date.desc&limit=30&select=*`),
          ]);
          const client = clients[0];
          if (!client) { res.status(404).json({ error: 'No lead with that id' }); return; }
          const thread = (Array.isArray(msgs) ? msgs : []).reverse().map((m) => ({ ...m, content: String(m.content || '').slice(0, 2500) }));
          res.status(200).json({ client, thread,
            drafts_waiting: thread.filter((m) => m.status === 'pending_review'),
            can_email: !!(client.email && String(client.email).includes('@')),
            can_text: !!smsPhone(client.phone),
            past_booked_fees: (Array.isArray(past) ? past : []).map((b) => ({ date: b.event_date, type: b.event_type, title: b.event_title, guests: b.guests ?? b.guest_count ?? null,
              start: b.start_time, end: b.end_time, venue: b.venue || b.location || null, org: b.client_org_name || null, fee: b.fee, status: b.status })) }); return;
        }
        if (body.what === 'lead_reply_save') {
          const id = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const text = String(body.body || '').trim();
          if (!id || !text || text.length > 8000) { res.status(400).json({ error: 'client_id and body (under 8000 characters) are required' }); return; }
          if (/—/.test(text)) { res.status(400).json({ error: 'No em dashes: rewrite with commas or periods.' }); return; }
          const client = (await sb(`clients?id=eq.${id}&limit=1&select=id,name,email,phone`))[0];
          if (!client) { res.status(404).json({ error: 'No lead with that id' }); return; }
          // BY TEXT (2026-12-16, Shine: a GigSalad lead "only had a number" and Aura could not reach them). The draft goes
          // by text from the business Twilio number when he asks for a text, when the lead has no email, or when they
          // last wrote by text; otherwise by email as before. Same Replies-tab draft, same "send it" rule.
          const hasEmail = !!(client.email && String(client.email).includes('@'));
          const phone = smsPhone(client.phone);
          const asked = body.channel === 'sms' || body.channel === 'email' ? body.channel : null;
          let channel = asked;
          if (!channel) {
            const lastInAny = (await sb(`messages?client_id=eq.${id}&direction=eq.inbound&order=created_at.desc&limit=1&select=channel`))[0];
            const lastWasText = lastInAny && String(lastInAny.channel || '').toLowerCase() !== 'email';
            channel = hasEmail && !(lastWasText && phone) ? 'email' : 'sms';
          }
          if (channel === 'sms') {
            if (!phone) { res.status(400).json({ error: hasEmail ? 'This lead has no usable phone number; send it by email instead (channel email).' : 'This lead has no email address or usable phone number on file.' }); return; }
            if (text.length > 1500) { res.status(400).json({ error: 'Too long for a text: keep it under 1500 characters, or send it by email.' }); return; }
            const revise = String(body.message_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
            if (revise) {
              const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${revise}&client_id=eq.${id}&status=eq.pending_review`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify({ content: text, channel: 'sms', to_address: phone, cc_address: null, email_subject: null }) });
              const j = await r.json().catch(() => []);
              if (!r.ok || !j[0]) { res.status(409).json({ error: 'That draft is no longer waiting (sent or discarded). Save a new one.' }); return; }
              res.status(200).json({ ok: true, message_id: j[0].id, channel: 'sms', to: phone, from: 'business number' }); return;
            }
            const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'return=representation' },
              body: JSON.stringify([{ client_id: id, channel: 'sms', direction: 'outbound', status: 'pending_review', to_address: phone, content: text }]) });
            const j = await r.json().catch(() => null);
            if (!r.ok || !Array.isArray(j) || !j[0]) { res.status(502).json({ error: 'Could not save the draft ' + r.status }); return; }
            res.status(200).json({ ok: true, message_id: j[0].id, channel: 'sms', to: phone, from: 'business number' }); return;
          }
          if (!hasEmail) { res.status(400).json({ error: 'This lead has no email address on file; send it as a text instead (channel sms).' }); return; }
          // Their last email: its subject (so the reply reads "Re: ...") and everyone they copied.
          const lastIn = (await sb(`messages?client_id=eq.${id}&channel=eq.email&direction=eq.inbound&order=created_at.desc&limit=1&select=email_subject,cc_address`))[0] || {};
          const given = String(body.subject || '').trim().slice(0, 200);
          const theirs = String(lastIn.email_subject || '').trim();
          const subject = given || (theirs ? (/^re:/i.test(theirs) ? theirs : `Re: ${theirs}`) : 'My show packages & pricing');
          const row = { content: text, email_subject: subject };
          const revise = String(body.message_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          if (revise) {
            const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${revise}&client_id=eq.${id}&status=eq.pending_review`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify(row) });
            const j = await r.json().catch(() => []);
            if (!r.ok || !j[0]) { res.status(409).json({ error: 'That draft is no longer waiting (sent or discarded). Save a new one.' }); return; }
            res.status(200).json({ ok: true, message_id: j[0].id, channel: 'email', to: client.email, cc: j[0].cc_address || null, subject }); return;
          }
          const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'return=representation' },
            body: JSON.stringify([{ client_id: id, channel: 'email', direction: 'outbound', status: 'pending_review', to_address: client.email, cc_address: lastIn.cc_address || null, ...row }]) });
          const j = await r.json().catch(() => null);
          if (!r.ok || !Array.isArray(j) || !j[0]) { res.status(502).json({ error: 'Could not save the draft ' + r.status }); return; }
          res.status(200).json({ ok: true, message_id: j[0].id, channel: 'email', to: client.email, cc: lastIn.cc_address || null, subject }); return;
        }
        // An email Shine already sent OUTSIDE this app (2026-12-11: Aura replied to Clayton Kirkwood from his mentalist Gmail,
        // so the lead's conversation never showed it). Logged as sent, never sent again; the lead's last activity follows.
        // Hand a lead's conversation (back) to Aura (2026-12-30, Shine: "I want the other path where Aura starts conversing
        // with a lead and then replies ... fix this"). A text Shine had sent himself makes Aura step back; this tells her she
        // has read it, so she answers the customer's next message. Same effect as the app's Resume Aura, but it also works
        // before the customer replies. Sends nothing.
        // Refill an Aura conversation's event details (date, time, place, guests, what they asked for) from the lead
        // (2026-12-30, Susana's were blank). Price, minimum, packages and booking authority are never touched.
        if (body.what === 'outbound_refresh') {
          const cid = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const asg = cid && (await sb(`outbound_assignments?client_id=eq.${cid}&order=created_at.desc&limit=1&select=id`))[0];
          const lead = cid && (await sb(`clients?id=eq.${cid}&limit=1&select=*`))[0];
          if (!asg || !lead) { res.status(404).json({ error: 'No Aura conversation for that lead' }); return; }
          const S = await import('../lib/outbound-server.js'), T = await import('../lib/outbound-text.js');
          const a = await S.getAssignment(asg.id);
          const fresh = T.assignmentForLead({ ...lead, city: lead.city || String(lead.venue || '').split(',')[0].trim() }).assignment;
          const fill = {};
          for (const k of ['event_type', 'event_date', 'start_time', 'city', 'venue', 'guests', 'requested_performance', 'original_inquiry']) if (fresh[k] != null && fresh[k] !== '' && (a[k] == null || a[k] === '')) fill[k] = fresh[k];
          if (!Object.keys(fill).length) { res.status(200).json({ ok: true, filled: [] }); return; }
          const { id: _i, status: _s, state: _st, ...rest } = a;
          const r = await S.saveAssignment({ id: a.id, assignment: { ...rest, ...fill }, confirm: false }, 'aura (details from the lead)');
          res.status(r.error || r.needsConfirm ? 409 : 200).json(r.error || r.needsConfirm ? { error: r.error || 'That would change what Aura may offer; not changed.' } : { ok: true, filled: Object.keys(fill) }); return;
        }
        // Send Aura's first message on a lead's conversation that has not started (2026-12-30, Shine: "yes send Brian the
        // first text"). His request is the approval of this first message, so it goes without a draft; every other check
        // (consent, texting hours, the text rules) still applies.
        if (body.what === 'outbound_start') {
          const cid = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const asg = cid && (await sb(`outbound_assignments?client_id=eq.${cid}&order=created_at.desc&limit=1&select=id`))[0];
          if (!asg) { res.status(404).json({ error: 'No Aura conversation for that lead' }); return; }
          const S = await import('../lib/outbound-server.js'), T = await import('../lib/outbound-text.js');
          let a = await S.getAssignment(asg.id);
          if (a.status !== 'ready') { res.status(409).json({ error: `That conversation is ${a.status}, not waiting for a first message.` }); return; }
          // A first draft already made for this lead is replaced (Shine asked for it to go), and this lead's first message
          // no longer waits for approval. approval_mode is not a price-authority field.
          const old = await sb(`outbound_drafts?assignment_id=eq.${a.id}&status=eq.pending&trigger=eq.initial&select=id`);
          for (const d of old) await S.action({ id: a.id, action: 'reject-draft', draft_id: d.id }, {});
          if (a.approval_mode !== 'auto') { const { id: _i, status: _s, state: _st, ...rest } = a; const sv = await S.saveAssignment({ id: a.id, assignment: { ...rest, approval_mode: 'auto' }, confirm: false }, 'shine (asked Aura to send the first message)'); if (sv.error || sv.needsConfirm) { res.status(409).json({ error: sv.error || 'Could not change the approval setting.' }); return; } }
          await S.setState(await S.getAssignment(asg.id), { responding_to_request: true });
          a = await S.getAssignment(asg.id);
          const r = await T.runTurn(a, 'initial', {}, { responding: true });
          res.status(r.ok ? 200 : 409).json({ ok: !!r.ok, sent: !!r.sent, result: r.result, draft_id: r.draft_id || null }); return;
        }
        // Close a lead's Aura conversation: no more replies or follow-ups (the lead found someone else, or was never real).
        if (body.what === 'outbound_close') {
          const cid = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const asg = cid && (await sb(`outbound_assignments?client_id=eq.${cid}&order=created_at.desc&limit=1&select=id`))[0];
          if (!asg) { res.status(404).json({ error: 'No Aura conversation for that lead' }); return; }
          const S = await import('../lib/outbound-server.js');
          const r = await S.action({ id: asg.id, action: 'cancel', reason: String(body.reason || '').slice(0, 200) }, {});
          res.status(r?.error ? 409 : 200).json(r?.error ? { error: r.error } : { ok: true, status: (await S.getAssignment(asg.id)).status }); return;
        }
        if (body.what === 'outbound_resume') {
          const cid = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          if (!cid) { res.status(400).json({ error: 'client_id is required' }); return; }
          let asg = (await sb(`outbound_assignments?client_id=eq.${cid}&order=created_at.desc&limit=1&select=id`))[0];
          const S = await import('../lib/outbound-server.js');
          // Shine wrote again to a lead whose conversation had ended (declined, cancelled, expired): a fresh conversation, so
          // Aura answers their reply (2026-12-30, Brian). Opted-out and confirmed leads stay closed.
          if (asg && ['declined', 'cancelled', 'expired'].includes((await S.getAssignment(asg.id)).status)) asg = null;
          if (!asg) {
            // No Aura conversation yet (the first message went out as Shine's own reply): set one up from the lead, the same
            // way a new lead gets one, WITHOUT sending a first message; it is marked as already contacted below.
            const lead = (await sb(`clients?id=eq.${cid}&limit=1&select=*`))[0];
            if (!lead) { res.status(404).json({ error: 'No lead with that id' }); return; }
            if (!lead.phone && !lead.email) { res.status(400).json({ error: 'The lead has no phone or email for Aura to use.' }); return; }
            const { assignmentForLead } = await import('../lib/outbound-text.js');
            const src = `${lead.lead_source || ''} ${lead.notes || ''}`;
            const origin = /gig ?salad/i.test(src) ? 'gigsalad' : /\bbark\b/i.test(src) ? 'bark' : /website/i.test(lead.lead_source || '') ? 'website' : 'bark';
            const { assignment } = assignmentForLead({ ...lead, city: lead.city || String(lead.venue || '').split(',')[0].trim() }, { origin });
            const saved = await S.saveAssignment({ assignment }, 'aura (handed to Aura)');
            if (!saved.ok) { res.status(502).json({ error: saved.error || 'Could not set up the conversation.' }); return; }
            await S.patchAssignment(saved.id, { client_id: cid });
            await S.action({ id: saved.id, action: 'activate' }, {});
            asg = { id: saved.id };
          }
          const a = await S.getAssignment(asg.id);
          if (['cancelled', 'expired', 'opted_out', 'confirmed', 'declined'].includes(a.status)) { res.status(409).json({ error: `That conversation is ${a.status}.` }); return; }
          const out = await sb(`messages?client_id=eq.${cid}&direction=eq.outbound&status=eq.sent&order=created_at.desc&limit=1&select=created_at,channel`);
          const st = { ...a.state, resumed_at: new Date().toISOString() };
          if (out[0] && !st.last_out_at) { st.last_out_at = out[0].created_at; if (out[0].channel === 'sms') st.sms_count = Math.max(1, st.sms_count || 0); }
          const back = a.status === 'taken_over' || a.status === 'paused' ? (a.state.paused_from && !['taken_over', 'paused', 'calling', 'connected'].includes(a.state.paused_from) ? a.state.paused_from : 'contacted')
            : a.status === 'ready' && out[0] ? 'contacted' : a.status;
          await S.patchAssignment(a.id, { status: back, state: st });
          await S.event(a.id, 'resumed', 'shine', 'Shine handed the conversation to Aura. She has read what he wrote and answers their next message.');
          res.status(200).json({ ok: true, status: back, resumed_at: st.resumed_at }); return;
        }
        if (body.what === 'lead_log_sent') {
          const id = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const text = String(body.body || '').trim();
          if (!id || !text || text.length > 8000) { res.status(400).json({ error: 'client_id and body (under 8000 characters) are required' }); return; }
          const client = (await sb(`clients?id=eq.${id}&limit=1&select=id,email`))[0];
          if (!client) { res.status(404).json({ error: 'No lead with that id' }); return; }
          const at = !isNaN(Date.parse(body.sent_at || '')) && Date.parse(body.sent_at) <= Date.now() ? new Date(body.sent_at).toISOString() : new Date().toISOString();
          const subject = String(body.subject || '').trim().slice(0, 200) || null;
          // Logged once: the same text already in the thread is not added again.
          const same = (await sb(`messages?client_id=eq.${id}&direction=eq.outbound&status=eq.sent&select=id,content`)).find((m) => String(m.content || '').trim() === text);
          if (same) { res.status(200).json({ ok: true, message_id: same.id, already: true }); return; }
          const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, { method: 'POST', headers: { ...SB_HDR(), Prefer: 'return=representation' },
            body: JSON.stringify([{ client_id: id, channel: 'email', direction: 'outbound', status: 'sent', content: text, email_subject: subject,
              to_address: String(body.to || client.email || '').slice(0, 300) || null, cc_address: String(body.cc || '').slice(0, 300) || null, created_at: at }]) });
          const j = await r.json().catch(() => null);
          if (!r.ok || !Array.isArray(j) || !j[0]) { res.status(502).json({ error: 'Could not log it ' + r.status }); return; }
          const c = (await sb(`clients?id=eq.${id}&limit=1&select=last_activity`))[0] || {};
          if (!c.last_activity || Date.parse(c.last_activity) < Date.parse(at)) {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify({ last_activity: at, last_channel: 'email' }) });
          }
          res.status(200).json({ ok: true, message_id: j[0].id, logged_at: at }); return;
        }
        // A lead's event date put right (2026-12-11: Clayton Kirkwood's was saved a year early). Only event_date is written.
        if (body.what === 'lead_event_date') {
          const id = String(body.client_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          const date = String(body.event_date || '');
          if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) { res.status(400).json({ error: 'client_id and event_date (YYYY-MM-DD) are required' }); return; }
          const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${id}`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify({ event_date: date }) });
          const j = await r.json().catch(() => []);
          if (!r.ok || !j[0]) { res.status(404).json({ error: 'No lead with that id' }); return; }
          res.status(200).json({ ok: true, event_date: j[0].event_date }); return;
        }
        // A booking marked cancelled (2026-12-11, Shine: "I cancelled the show tomorrow in Dallas. So please don't send the
        // automated sms tomorrow morning"). Only bookings.status is written, and only to cancelled: the reminder, summary
        // and follow-up jobs already skip cancelled bookings. Nothing is sent to the client.
        if (body.what === 'booking_cancel') {
          const id = String(body.booking_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          if (!id) { res.status(400).json({ error: 'booking_id is required' }); return; }
          const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${id}`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify({ status: 'cancelled' }) });
          const j = await r.json().catch(() => []);
          if (!r.ok || !Array.isArray(j) || !j[0]) { res.status(r.ok ? 404 : 502).json({ error: r.ok ? 'No booking with that id' : 'Could not update ' + r.status }); return; }
          res.status(200).json({ ok: true, id: j[0].id, client_name: j[0].client_name, event_date: j[0].event_date, status: j[0].status }); return;
        }
        if (body.what === 'lead_reply_send') {
          const mid = String(body.message_id || '').replace(/[^0-9a-f-]/gi, '').slice(0, 40);
          if (!mid) { res.status(400).json({ error: 'message_id is required' }); return; }
          const m = (await sb(`messages?id=eq.${mid}&limit=1&select=*`))[0];
          if (!m) { res.status(404).json({ error: 'No such draft' }); return; }
          if (m.status !== 'pending_review') { res.status(409).json({ error: `Not sent: that message is already ${m.status}.` }); return; }
          if (!m.to_address || (m.channel !== 'email' && m.channel !== 'sms')) { res.status(400).json({ error: 'That draft has no email address or phone number to send to.' }); return; }
          if (m.channel === 'sms') {
            const to = smsPhone(m.to_address);
            if (!to) { res.status(400).json({ error: 'That text draft has no usable phone number.' }); return; }
            const claimS = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${mid}&status=eq.pending_review`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify({ status: 'sent', created_at: new Date().toISOString() }) });
            const claimedS = await claimS.json().catch(() => []);
            if (!claimS.ok || !claimedS[0]) { res.status(409).json({ error: 'Not sent: it is being sent or was just sent elsewhere.' }); return; }
            const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
            const tw = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, { method: 'POST',
              headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: to, Body: String(m.content || '').slice(0, 1550) }).toString() });
            const tj = await tw.json().catch(() => ({}));
            if (!tw.ok || tj.error_code || !tj.sid) {
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${mid}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify({ status: 'pending_review' }) });
              res.status(502).json({ error: 'The text did not go out: ' + String(tj.message || tw.status).slice(0, 160) + '. The draft is still waiting.' }); return;
            }
            const nowS = new Date().toISOString();
            const cS = (await sb(`clients?id=eq.${m.client_id}&limit=1&select=status`))[0] || {};
            const patchS = { last_activity: nowS, last_channel: 'sms' };
            if (/pricing\.html\?/.test(m.content) && (!cS.status || cS.status === 'new' || cS.status === 'contacted')) patchS.status = 'pricing_sent';
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${m.client_id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify(patchS) });
            res.status(200).json({ ok: true, channel: 'sms', sent_to: to, from: 'business number', twilio_sid: tj.sid }); return;
          }
          // Claim it first (marked sent, put back if the send fails), so a second "send it" (or the Replies tab at the same moment) cannot send it twice.
          const claim = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${mid}&status=eq.pending_review`, { method: 'PATCH', headers: { ...SB_HDR(), Prefer: 'return=representation' }, body: JSON.stringify({ status: 'sent', created_at: new Date().toISOString() }) });
          const claimed = await claim.json().catch(() => []);
          if (!claim.ok || !claimed[0]) { res.status(409).json({ error: 'Not sent: it is being sent or was just sent elsewhere.' }); return; }
          const cc = m.cc_address ? String(m.cc_address).split(',').map((x) => x.trim()).filter(Boolean) : [];
          const send = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
            body: JSON.stringify({ from: 'Shine, The Mentalist <shine@texasmentalist.com>', to: m.to_address, ...(cc.length ? { cc } : {}),
              subject: m.email_subject || 'Following up', text: m.content, headers: threadHeaders(await lastInboundMessageId(m.client_id)) }) });
          const sj = await send.json().catch(() => ({}));
          if (!send.ok || !sj.id) {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${mid}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify({ status: 'pending_review' }) });
            res.status(502).json({ error: 'The email did not go out: ' + String(sj.message || send.status).slice(0, 160) + '. The draft is still waiting.' }); return;
          }
          // Sent now: the thread shows it at the moment it went (and the mail-service echo sees it as already logged).
          const now = new Date().toISOString();
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${mid}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify({ created_at: now }) });
          const c = (await sb(`clients?id=eq.${m.client_id}&limit=1&select=status`))[0] || {};
          const patch = { last_activity: now, last_channel: 'email' };
          if (/pricing\.html\?/.test(m.content) && (!c.status || c.status === 'new' || c.status === 'contacted')) patch.status = 'pricing_sent';
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${m.client_id}`, { method: 'PATCH', headers: SB_HDR(), body: JSON.stringify(patch) });
          res.status(200).json({ ok: true, channel: 'email', sent_to: m.to_address, cc, subject: m.email_subject, resend_id: sj.id }); return;
        }
        res.status(400).json({ error: 'what: leads | shows | find (with q) | family_note | family_note_save | bark_lead | marketplace_lead | push_check | lead_context | lead_reply_save | lead_reply_send | lead_log_sent | lead_event_date | booking_cancel' }); return;
      } catch (e) { res.status(500).json({ error: String(e.message || e) }); return; }
    }
