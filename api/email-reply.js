// Client email lookups use ilike instead of eq: mail servers/clients aren't
// consistent about casing in the From header between messages (e.g. a school
// Exchange relay sent "Dedrah.ginn@..." once and "Dedrah.Ginn@..." another time),
// and Postgres eq. is case-sensitive, so a same-address reply silently failed to
// match the existing client and created a duplicate lead instead. % and _ are
// escaped since ilike treats them as wildcards.
import { claudeText } from '../lib/claude-text.js';
import { upcomingEventDate, todayCentral } from '../lib/event-date.js';
import { notifyNewReply, notifyNewLead } from '../lib/apns.js';
import { extractMessageId, threadHeaders, lastInboundMessageId } from '../lib/email-thread.js';
import { shouldDropAsSpam } from '../lib/spam-filter.js';
import { repeatLeadPatch } from '../lib/repeat-lead.js';
import { coachReply, saveCoach } from '../lib/reply-coach.js';

function emailIlikeParam(email) {
  return encodeURIComponent(String(email || '').trim().replace(/[%_\\]/g, m => '\\' + m));
}

// Some sending mail servers (commonly Exim/cPanel-hosted mail) apply BATV
// (Bounce Address Tag Validation) tagging as "prvs=<tag>=<realaddress>" --
// meant to stay on the invisible envelope sender only, for bounce-spoofing
// protection, but it can leak into what we read as the visible From address.
// A tagged address doesn't match the client's real stored email, so the
// lookup below fails and silently creates a duplicate "new lead" instead of
// matching their existing record. Confirmed against a real reply from Krista
// Pachica (radpartners.com) that arrived as
// "prvs=66828e5188=krista.pachica@radpartners.com". Strip the tag back to
// the real address whenever present.
function stripBatvTag(email) {
  const m = String(email || '').match(/^prvs=[^=]+=(.+)$/i);
  return m ? m[1] : email;
}

// ── Inbound email body decoding ──────────────────────────────────────────────
// Some mail servers send the text/plain part with Content-Transfer-Encoding
// base64 or quoted-printable. If we don't decode it, the dashboard + the
// "reply manually" notification show a wall of base64/=XX garbage. These helpers
// decode both, with a safety net for when the parsed `body` arrives already-encoded.

function decodeQuotedPrintable(str) {
  const collapsed = String(str || '').replace(/=\r?\n/g, ''); // soft line breaks
  const bytes = [];
  for (let i = 0; i < collapsed.length; i++) {
    if (collapsed[i] === '=' && /[0-9A-Fa-f]{2}/.test(collapsed.substr(i + 1, 2))) {
      bytes.push(parseInt(collapsed.substr(i + 1, 2), 16));
      i += 2;
    } else {
      bytes.push(collapsed.charCodeAt(i) & 0xff);
    }
  }
  try { return Buffer.from(bytes).toString('utf-8'); } catch (e) { return collapsed; }
}

// A run of base64 chars (possibly newline-wrapped) that isn't readable prose — i.e.
// an encoded body that slipped through undecoded. Real prose contains spaces; a
// wrapped base64 block only contains line breaks, so a space rules it out.
//
// Deliberately does NOT require the run to be an exact multiple of 4 -- a real
// inbound reply (Krista Pachica, radpartners.com) showed up with its base64 body
// clipped a few characters short by the multipart-boundary regex in
// extractMimePart, and the old strict length%4===0 check rejected it outright,
// leaving the raw base64 displayed undecoded. Node's base64 decoder tolerates a
// short/unpadded final group fine (confirmed: it just drops the last partial
// character or two), so require only a long-enough base64-alphabet run.
function looksLikeBase64Block(s) {
  const raw = String(s || '').trim();
  if (/ /.test(raw)) return false;
  const t = raw.replace(/\s+/g, '');
  return t.length >= 24 && /^[A-Za-z0-9+/]+={0,2}$/.test(t);
}

function decodeBase64Body(s) {
  try {
    const out = Buffer.from(String(s).replace(/\s+/g, ''), 'base64').toString('utf-8');
    // Only accept if it decoded to mostly-printable text (guards against false
    // positives). Printable includes everything above U+00A0, not just ASCII:
    // the old test stripped every accent, curly quote, emoji and non-Latin
    // character before counting, so a message written with any of them could
    // fail its own decode and be stored as base64. Clients write "it’s" with a
    // curly apostrophe constantly.
    const printable = out.replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, '');
    return printable.length >= out.length * 0.8 ? out : s;
  } catch (e) { return s; }
}

// Shared MIME-part extractor: finds a Content-Type: <mime> part, honours its own
// Content-Transfer-Encoding, and decodes accordingly. Returns '' if no such part exists.
function extractMimePart(rawEmail, mime) {
  if (!rawEmail) return '';
  const re = new RegExp('Content-Type:\\s*' + mime.replace('/', '\\/') + '[\\s\\S]*?(?:\\r?\\n\\r?\\n)([\\s\\S]*?)(?:\\r?\\n--|\\r?\\n\\r?\\nContent-Type:|$)', 'i');
  const partMatch = rawEmail.match(re);
  if (!partMatch) return '';
  const headerSection = partMatch[0].slice(0, partMatch[0].indexOf(partMatch[1]));
  const cteMatch = headerSection.match(/Content-Transfer-Encoding:\s*([^\s;]+)/i);
  const cte = cteMatch ? cteMatch[1].toLowerCase() : '7bit';
  const payload = partMatch[1].trim();
  if (cte === 'base64') return decodeBase64Body(payload);
  if (cte === 'quoted-printable') return decodeQuotedPrintable(payload);

  // No encoding found in the headers ABOVE the body -- which does not mean
  // there isn't one.
  //
  // The match starts at "Content-Type:", so a part that lists
  // Content-Transfer-Encoding BEFORE its Content-Type puts the encoding above
  // the slice searched, and it is simply not seen. Krista's reply was exactly
  // this: a base64 body stored, displayed and fed to the AI as the literal
  // string "T2ggSSdtIHNvcnJ5...", and no draft reply, because there was nothing
  // legible to reply to.
  //
  // Header order is the mailer's business and both orders are valid, so rather
  // than parse further backwards, look at what the payload actually IS.
  // normalizeBody decodes base64 or quoted-printable only when the content
  // really looks like it, and returns it untouched otherwise.
  return normalizeBody(payload);
}

// Extract + decode the text/plain part from a raw MIME email, honouring its
// Content-Transfer-Encoding. Returns '' if no text/plain part is found.
function extractPlainText(rawEmail) { return extractMimePart(rawEmail, 'text/plain'); }

// ── Attachments ──────────────────────────────────────────────────────────────
// The app cannot show a client's attached file: the webhook receives the raw
// MIME but nothing stores the bytes anywhere. Shine hit this with a document he
// could see referenced in the app and nowhere else, and had no way to tell
// whether he had missed something or the client had forgotten to attach it.
//
// Storing files is a bigger job. NAMING them is not, and it answers the actual
// question -- "is there a file, and what is it" -- because the Cloudflare Worker
// already forwards a full copy of every email to Gmail, where the file itself is
// waiting.
//
// Only Content-Disposition: attachment is reported. Inline parts are almost
// always signature logos (image001.png and friends), and listing those on every
// corporate email would bury the one line that matters under noise.
function attachmentNames(rawEmail) {
  if (!rawEmail) return [];
  const names = [];
  const seen = new Set();

  // Headers wrap across lines, so unfold before matching.
  const unfolded = String(rawEmail).replace(/\r?\n[ \t]+/g, ' ');
  const dispositions = unfolded.match(/Content-Disposition:\s*attachment[^\n]*/gi) || [];

  for (const line of dispositions) {
    // filename="x.pdf", filename=x.pdf, or RFC 2231 filename*=UTF-8''x%20y.pdf
    let m = line.match(/filename\*?=(?:"([^"]+)"|'[^']*'([^;\s]+)|([^;\s]+))/i);
    if (!m) continue;
    let name = m[1] || m[2] || m[3] || '';
    try { name = decodeURIComponent(name); } catch { /* leave it as sent */ }
    name = name.replace(/^UTF-8''/i, '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name.slice(0, 120));
    if (names.length >= 8) break;   // a line, not an inventory
  }
  return names;
}

/// Appends a visible note naming the files. Deliberately part of the message
/// body rather than a new column: it shows up everywhere a message already
/// shows -- app, dashboard, AI context -- with no migration and no app rebuild.
function withAttachmentNote(bodyText, rawEmail) {
  const names = attachmentNames(rawEmail);
  if (!names.length) return bodyText;
  const label = names.length === 1 ? 'Attachment' : 'Attachments';
  return `${bodyText}\n\n📎 ${label}: ${names.join(', ')}\n(the file itself is in Gmail, not the app)`;
}

// Same, but for the text/html part (e.g. Amy's reply had only an HTML part, no
// text/plain alternative, so the plain extractor came back empty).
function extractHtmlPart(rawEmail) { return extractMimePart(rawEmail, 'text/html'); }

// Turn an HTML email body into readable plain text: convert block-level breaks to
// newlines BEFORE stripping tags (otherwise paragraphs run together into one line),
// decode the handful of entities that actually show up in real mail, then collapse
// excess blank lines.
function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|table|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// My own inboxes -- if one of these shows up in a Cc header (e.g. I BCC/CC myself on
// something), don't echo it back as a Cc on the reply.
const SELF_EMAILS = ['shine@texasmentalist.com', 'shinethementalist@gmail.com', '2020shine@gmail.com'];

// Pull the Cc header straight out of the raw MIME source (handles RFC 2822 header
// folding, where a long Cc line continues on indented following lines) so replies can
// go out to everyone the client copied, not just the original sender. Returns a
// comma-joined address list, or null if there's no Cc / nothing left after filtering.
function extractCcFromRaw(rawEmail, excludeEmail) {
  if (!rawEmail) return null;
  const m = rawEmail.match(/^cc:[ \t]*((?:.*\r?\n[ \t]+.*)*.*)/im);
  if (!m) return null;
  const exclude = String(excludeEmail || '').toLowerCase();
  const addrs = (m[1].match(/[^\s<>,"]+@[^\s<>,"]+/g) || [])
    .map(a => a.trim().toLowerCase())
    .filter(a => !SELF_EMAILS.includes(a) && a !== exclude);
  const unique = [...new Set(addrs)];
  return unique.length ? unique.join(',') : null;
}

// Decode an already-extracted body that may itself be an encoded blob.
function normalizeBody(body) {
  let b = String(body || '');
  if (looksLikeBase64Block(b)) return decodeBase64Body(b);
  // Quoted-printable: only when soft breaks or =XX escapes are present, and only
  // accept the result if it stays mostly-printable (guards against corrupting a
  // literal "=" that isn't actually an encoding marker).
  if (/=\r?\n/.test(b) || /=[0-9A-Fa-f]{2}/.test(b)) {
    const decoded = decodeQuotedPrintable(b);
    const printable = decoded.replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, "");
    if (decoded !== b && printable.length >= decoded.length * 0.95) b = decoded;
  }
  return b;
}

// Strip the quoted-previous-message chain that most mail clients append below a
// reply -- "On <date>, <name> wrote: ...", ">"-quoted lines, Outlook-style forwarded
// header blocks, and a trailing signature block. Without this, every reply in a
// back-and-forth thread re-includes the entire prior conversation, which is what was
// showing up as "junk" in the dashboard's conversation view. Applied to the just-sent
// message specifically, so this only trims what the client's OWN mail client tacked on,
// not anything real -- reasonably conservative pattern matching, same as the mirrored
// cleanMessageForDisplay() in index.html which also cleans up rows stored before this
// existed.
function stripQuotedReply(text) {
  if (!text) return '';
  let s = String(text);
  // Cut quoted-reply chains: "On <date>, <name> wrote:" and everything after
  s = s.replace(/\r?\n?On\s.{5,120}?\swrote:\s*[\s\S]*$/i, '');
  // Cut "-----Original Message-----" and everything after
  s = s.replace(/-{2,}\s*Original Message\s*-{2,}[\s\S]*$/i, '');
  // Cut an Outlook-style forwarded header block ("From: ... Sent: ... To: ...") and everything after
  s = s.replace(/\r?\n?From:\s*.+\r?\nSent:\s*.+\r?\nTo:\s*.+[\s\S]*$/i, '');
  // Drop ">"-quoted lines entirely
  s = s.split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n');
  // Cut a standard "-- " signature delimiter and everything after
  s = s.replace(/\r?\n--\s?\r?\n[\s\S]*$/, '');
  // Collapse excess blank lines left behind by the cuts above
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

// Last-resort safety net for the OUTER catch-all: if anything throws anywhere
// in the main handler (before or after the Claude call — decoding, a Supabase
// lookup, whatever), this still finds-or-creates a client and saves the raw
// inbound message, exactly like saveInboundForManualReply() does for the
// narrower "Claude declined/errored" case. Declared at module scope (not
// inside the try block) so the outer catch can call it even though the normal
// per-request variables (from, fromEmail, client, etc.) are out of scope by
// then. Takes the raw req.body directly instead.
async function emergencySaveInbound(reqBody, reasonLabel) {
  const inboundMsgId = extractMessageId(reqBody && reqBody.rawEmail);
  try {
    const from = reqBody?.from || '';
    if (!from) return false;
    const subject = reqBody?.subject || '';
    const rawEmail = reqBody?.rawEmail || '';
    const fromEmail = stripBatvTag(from.match(/<(.+)>/)?.[1] || from);
    const fromNameMatch = from.match(/^"?([^"<]+)"?\s*<.+>$/);
    const fromName = fromNameMatch ? fromNameMatch[1].trim() : '';
    const emailBody = stripQuotedReply(normalizeBody(reqBody?.body || '') || extractPlainText(rawEmail) || htmlToText(extractHtmlPart(rawEmail)) || '(could not extract email body)');

    const supaHdrs = { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` };

    let client = null;
    try {
      const cRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?email=ilike.${emailIlikeParam(fromEmail)}&order=created_at.desc&limit=1`, { headers: supaHdrs });
      const rows = await cRes.json();
      client = Array.isArray(rows) ? (rows[0] || null) : null;
    } catch(e) { console.error('emergencySaveInbound: client lookup failed:', e.message); }

    if (!client) {
      try {
        const createRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
          method: 'POST', headers: { ...supaHdrs, 'Prefer': 'return=representation' },
          body: JSON.stringify([{ name: fromName || fromEmail, email: fromEmail, status: 'new', lead_source: 'Inbound email', last_channel: 'email', last_activity: new Date().toISOString() }])
        });
        const rows = await createRes.json();
        client = Array.isArray(rows) ? (rows[0] || null) : null;
      } catch(e) { console.error('emergencySaveInbound: create client failed:', e.message); }
    }

    if (client) {
      try {
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
          method: 'POST', headers: supaHdrs,
          body: JSON.stringify([{ client_id: client.id, channel: 'email', direction: 'inbound', content: emailBody, status: 'received', to_address: null, email_subject: subject || null, email_message_id: inboundMsgId }])
        });
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
          method: 'PATCH', headers: supaHdrs,
          body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'email' })
        });
      } catch(e) { console.error('emergencySaveInbound: save message failed:', e.message); }
    }

    return !!client;
  } catch (e) {
    console.error('emergencySaveInbound: unexpected failure:', e.message);
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // Handle outbound email.sent events (Gmail sends via Resend SMTP)
  // Outbound Aura (2026-12-29): delivery events for Aura's own emails (re-read from Resend before acting).
  // Any other event carries on exactly as before.
  if (req.body && ['email.bounced', 'email.complained', 'email.delivered'].includes(req.body.type)) {
    try {
      const { resendEvent } = await import('../lib/outbound-text.js');
      const r = await resendEvent(req.body, {});
      if (!['not ours', 'no id'].includes(r)) return res.status(200).json({ received: true, outbound: r });
    } catch (e) { console.error('Outbound Resend event failed:', e.message); }
  }

  if (req.body && req.body.type === 'email.sent') {
    try {
      const emailId  = req.body.data?.email_id;
      const fromAddr = req.body.data?.from || '';
      const toList   = req.body.data?.to   || [];
      const subj     = req.body.data?.subject || '';

      if (!fromAddr.includes('texasmentalist.com')) {
        return res.status(200).json({ received: true, skipped: 'not from texasmentalist' });
      }

      const toEmail = Array.isArray(toList) ? toList[0] : toList;
      if (!toEmail || toEmail.includes('texasmentalist.com') || toEmail.includes('resend.com') || toEmail === 'shinethementalist@gmail.com') {
        return res.status(200).json({ received: true, skipped: 'internal email' });
      }

      // Skip if the booking app already logged this send in the last 90s
      const since = new Date(Date.now() - 90000).toISOString();
      const dupRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/messages?channel=eq.email&direction=eq.outbound&to_address=eq.${encodeURIComponent(toEmail)}&created_at=gte.${since}&limit=1`,
        { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
      );
      const dups = await dupRes.json();
      if (Array.isArray(dups) && dups.length > 0) {
        return res.status(200).json({ received: true, skipped: 'already logged by app' });
      }

      // Fetch full email body from Resend
      let emailBody = `[Email with subject: ${subj}]`;
      if (emailId) {
        try {
          const emailRes = await fetch(`https://api.resend.com/emails/${emailId}`, {
            headers: { 'Authorization': `Bearer ${process.env.RESEND_KEY}` }
          });
          const emailData = await emailRes.json();
          const rawText = emailData.text || (emailData.html || '').replace(/<[^>]+>/g, '').trim();
          if (rawText) emailBody = stripQuotedReply(rawText).substring(0, 4000);
        } catch(e) {
          console.error('Failed to fetch email content from Resend:', e.message);
        }
      }

      // Find matching client by recipient email
      const clientRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/clients?email=ilike.${emailIlikeParam(toEmail)}&order=created_at.desc&limit=1`,
        { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
      );
      const clients = await clientRes.json();
      const client  = Array.isArray(clients) ? (clients[0] || null) : null;

      if (client) {
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify([{ client_id: client.id, channel: 'email', direction: 'outbound', content: emailBody, status: 'sent', to_address: toEmail, email_subject: subj }])
        });
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'email' })
        });
      }

      return res.status(200).json({ received: true, logged: !!client });
    } catch(e) {
      console.error('email.sent handler error:', e.message);
      return res.status(200).json({ received: true, error: e.message });
    }
  }

  try {
    const { from, to, subject, body, rawEmail } = req.body;
    // Their Message-ID, kept so a reply can be threaded onto this exact email
    // rather than arriving as an unrelated message. See lib/email-thread.js.
    const inboundMsgId = extractMessageId(rawEmail);

    if (!from) {
      res.status(200).json({ received: true });
      return;
    }

    // ── Wix contact-form submission notification ───────────────────────────────
    // These arrive FROM Wix (not the client), with the real submitter in the
    // Reply-To header and the details in the body. Detect them, pull the client +
    // fields, and create a clean lead. Fully guarded: only runs on Wix form emails,
    // and a parse failure still captures the lead rather than dropping or misfiring.
    const wixHaystack = `${subject || ''}\n${body || ''}\n${rawEmail || ''}`;
    const looksLikeWixForm =
      /got a new submission/i.test(wixHaystack) ||
      /submitted your form/i.test(wixHaystack) ||
      /a new inquiry for a show/i.test(wixHaystack) ||   // our custom Wix notification subject
      /a site visitor just submitted/i.test(wixHaystack) ||
      /view submissions/i.test(wixHaystack) ||
      /created with wix/i.test(wixHaystack);

    if (looksLikeWixForm) {
      const supaHdrs = { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` };
      try {
        // Real client email: prefer the Reply-To header (Wix puts the submitter there)
        let clientEmail = '';
        const rtLine = (rawEmail || '').match(/^reply-to:\s*(.+)$/im);
        if (rtLine) {
          const m = rtLine[1].match(/<([^>]+)>/) || rtLine[1].match(/[^\s<>@]+@[^\s<>]+/);
          clientEmail = m ? (m[1] || m[0]) : '';
        }
        // Submission text (for field extraction + a saved copy).
        let summary = body || '';
        if (!summary.trim()) summary = extractPlainText(rawEmail);
        if (!summary && rawEmail) { const he = rawEmail.search(/\r?\n\r?\n/); if (he > -1) summary = rawEmail.slice(he); }
        // Wix notifications arrive quoted-printable-encoded; force-decode when QP markers
        // are present so =C2=A0 (nbsp) / =0D=0A (CRLF) don't corrupt values or bleed
        // fields together (this is the reliable signal that the generic decoder missed).
        if (/=[0-9A-Fa-f]{2}/.test(summary) || /=\r?\n/.test(summary)) summary = decodeQuotedPrintable(summary);
        summary = (summary || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/ /g, ' ')   // real non-breaking space -> normal space
          .replace(/\r\n?/g, '\n')     // normalize line endings so field() stops at line breaks
          .replace(/[ \t]+/g, ' ')
          .replace(/ *\n */g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        const field = (labels) => {
          for (const L of labels) {
            const m = summary.match(new RegExp('(?:^|\\n)\\s*' + L + '\\s*:\\s*([^\\n]{1,160})', 'i'));
            if (m) { const v = m[1].replace(/\u00A0/g, ' ').trim().replace(/\s{2,}/g, ' '); if (v && !/^:?$/.test(v)) return v; }
          }
          return '';
        };
        // Prefer the address typed in the form's Email field; fall back to Reply-To
        // (Wix sometimes puts the account address there, not the one they entered).
        const formEmail = field(['Email', 'E-mail']);
        if (formEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formEmail)) clientEmail = formEmail;
        if (clientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) clientEmail = '';

        if (!clientEmail) {
          // Couldn't identify the submitter — notify so nothing is silently lost.
          await fetch('https://api.resend.com/emails', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
            body: JSON.stringify({ from: 'Shine Booking Assistant <shine@texasmentalist.com>', to: 'shinethementalist@gmail.com', subject: '📝 Website form submission (couldn\'t auto-add)', text: `A website form came in but I couldn't read the submitter's email to create a lead. Details:\n\n${summary.slice(0, 1500)}` })
          });
          res.status(200).json({ received: true, wixForm: true, leadCreated: false, reason: 'no client email' });
          return;
        }

        // Strip Wix's boilerplate footer (spam notice, tracking links, base64 token)
        // so only the real submission is kept for the conversation + notes.
        let footerIdx = -1;
        for (const re of [/If you think this submission/i, /Click on the link below/i, /This email was sent as a notification/i, /report it as spam/i]) {
          const fp = summary.search(re);
          if (fp > -1 && (footerIdx === -1 || fp < footerIdx)) footerIdx = fp;
        }
        const cleanForm = (footerIdx > -1 ? summary.slice(0, footerIdx) : summary).trim();

        // A bot submitting the website contact form is the same sales spam as the
        // inbound-email path, just arriving through Wix. Drop it before it becomes
        // a "Website form" lead + alert, using the decoded submission text and the
        // submitter's address.
        if (shouldDropAsSpam({ text: `${subject || ''}\n${cleanForm}`, email: clientEmail })) {
          res.status(200).json({ received: true, wixForm: true, skipped: 'cold solicitation / sales spam detected' });
          return;
        }

        // Map the form's fields to lead columns. The two unlabeled dropdowns arrive as
        // "Choose an option" (event type) and "Choose an option 2" (guest count).
        const firstName = field(['First Name']);
        const lastName  = field(['Last Name']);
        const fullName  = [firstName, lastName].filter(Boolean).join(' ');
        const eventDate = field(['Event Date', 'Date of Event', 'Date']);
        const phone     = field(['Phone 2', 'Phone Number', 'Phone', 'Mobile', 'Cell']);
        const company   = field(['Company Name', 'Company', 'Organization', 'Organisation']);
        const eventType = field(['Event Type', 'Type of Event', 'Choose an option(?! 2)']);
        const guests    = field(['Number of Guests', 'Guest Count', '# of Guests', 'Guests', 'Choose an option 2']);
        const leadName  = fullName || field(['Name', 'Full Name']) || clientEmail.split('@')[0];

        // The visitor's actual message -> lead notes (fall back to a short source line).
        let messageVal = '';
        const mMsg = cleanForm.match(/(?:^|\n)\s*Message\s*:\s*([\s\S]+)$/i);
        if (mMsg) messageVal = mMsg[1].replace(/\u00A0/g, ' ').replace(/\n{2,}/g, '\n').trim();
        const noteLine = messageVal || `Lead from website contact form${company ? ` — ${company}` : ''}`;

        // Find or create the client keyed on the submitter email
        let client = null;
        try {
          const cRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?email=ilike.${emailIlikeParam(clientEmail)}&order=created_at.desc&limit=1`, { headers: supaHdrs });
          const cRows = await cRes.json();
          client = Array.isArray(cRows) ? (cRows[0] || null) : null;
        } catch (e) { console.error('Wix lead lookup failed:', e.message); }

        // Dedup vs the direct webform path (api/intake.js action=webform). If that
        // call already created this lead in the last 10 min, it has done the insert,
        // the message log, the alert email AND the push -- so here we stay silent
        // (just touch activity) to avoid a duplicate lead entry and a duplicate
        // alert.
        //
        // This comment used to claim the webform path did "the alert", and it
        // only ever sent the email. That wrong assumption is the likeliest
        // reason nobody noticed website leads never reached the phone: this side
        // believed the other side had it covered, and the other side had no push
        // in it at all. Both send one now, and the dedup below is what keeps
        // that from becoming two.
        let wixFresh = false;   // new or reopened here: Aura sends the first reply
        if (client && String(client.lead_source || '').startsWith('Website form') && client.created_at) {
          const ageMs = Date.now() - new Date(client.created_at).getTime();
          if (ageMs >= 0 && ageMs < 10 * 60 * 1000) {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
              method: 'PATCH', headers: supaHdrs,
              body: JSON.stringify({ last_activity: new Date().toISOString() })
            });
            res.status(200).json({ received: true, wixForm: true, leadCreated: true, dedup: 'direct-webform' });
            return;
          }
        }

        if (!client) {
          const eDate = (eventDate && /^\d{4}-\d{2}-\d{2}$/.test(eventDate)) ? upcomingEventDate(eventDate) : null;
          let createRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
            method: 'POST', headers: { ...supaHdrs, 'Prefer': 'return=representation' },
            body: JSON.stringify([{
              name: leadName, email: clientEmail, phone: phone || null,
              company: company || null, event_type: eventType || null, guests: guests || null,
              event_date: eDate,
              status: 'new', lead_source: 'Website form', last_channel: 'email',
              last_activity: new Date().toISOString(), notes: noteLine
            }])
          });
          let rows = await createRes.json();
          client = Array.isArray(rows) ? (rows[0] || null) : null;
          // Never drop a lead: if the enriched insert is rejected (e.g. a column the
          // PostgREST schema cache doesn't know yet), log it and retry with only the
          // core columns, folding the extras into notes so nothing is lost.
          if (!client) {
            console.error('Wix lead insert failed:', createRes.status, JSON.stringify(rows).slice(0, 300));
            const extras = [company && `Company: ${company}`, eventType && `Event type: ${eventType}`, guests && `Guests: ${guests}`].filter(Boolean).join(' | ');
            createRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
              method: 'POST', headers: { ...supaHdrs, 'Prefer': 'return=representation' },
              body: JSON.stringify([{
                name: leadName, email: clientEmail, phone: phone || null, event_date: eDate,
                status: 'new', lead_source: 'Website form', last_channel: 'email',
                last_activity: new Date().toISOString(),
                notes: [noteLine, extras].filter(Boolean).join('\n\n')
              }])
            });
            rows = await createRes.json();
            client = Array.isArray(rows) ? (rows[0] || null) : null;
            if (!client) console.error('Wix lead core insert ALSO failed:', createRes.status, JSON.stringify(rows).slice(0, 300));
          }
          wixFresh = !!client;
        } else {
          // The direct webform path may have handled this same submission a
          // moment ago (it reopens and notes the lead). Only touch activity then,
          // or the note is written twice.
          const recentWeb = client.last_channel === 'web' && client.last_activity
            && (Date.now() - new Date(client.last_activity).getTime()) < 10 * 60 * 1000;
          const eDateRepeat = (eventDate && /^\d{4}-\d{2}-\d{2}$/.test(eventDate)) ? eventDate : null;
          const rep = recentWeb ? null : repeatLeadPatch(client, { channel: 'email', eventDate: eDateRepeat, eventType, guests, phone, message: messageVal });
          const body = rep ? rep.patch : { last_activity: new Date().toISOString() };
          if (rep && rep.reopened) { wixFresh = true; client = { ...client, ...rep.patch }; }
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
            method: 'PATCH', headers: supaHdrs,
            body: JSON.stringify(body)
          });
          // The direct webform path already saved this submission, emailed Shine and pushed him. Stop here, or a
          // returning lead was saved, emailed and pushed twice (2026-12-28 audit).
          if (recentWeb) { res.status(200).json({ received: true, wixForm: true, leadCreated: true, dedup: 'direct-webform-repeat' }); return; }
        }

        // Save the submission as an inbound message so it shows in the conversation
        if (client) {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST', headers: supaHdrs,
            body: JSON.stringify([{ client_id: client.id, channel: 'email', direction: 'inbound', content: cleanForm.slice(0, 4000) || noteLine, status: 'received', to_address: null, email_subject: subject || null, email_message_id: inboundMsgId }])
          });
        }

        // Notify Shine
        await fetch('https://api.resend.com/emails', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine Booking Assistant <shine@texasmentalist.com>',
            to: 'shinethementalist@gmail.com',
            subject: `✨ New website lead: ${leadName}`,
            text: `A new lead came in from your website contact form and is now in the app.\n\nName: ${leadName}\nEmail: ${clientEmail}\n${company ? 'Company: ' + company + '\n' : ''}${eventType ? 'Event type: ' + eventType + '\n' : ''}${eventDate ? 'Event date: ' + eventDate + '\n' : ''}${guests ? 'Guests: ' + guests + '\n' : ''}${phone ? 'Phone: ' + phone + '\n' : ''}${messageVal ? '\nMessage: ' + messageVal + '\n' : ''}\nReply from the ShineBooking app, under Leads.`
          })
        });

        // The fallback path needs the push too. It is the one that runs when the
        // direct endpoint did NOT fire -- the site could not reach it, or the
        // form emailed in without posting -- which is exactly when a lead is
        // most at risk of being missed. Leaving it email-only would have fixed
        // the common case and left the failure case silent.
        try {
          await notifyNewLead({ clientName: leadName, source: 'website', clientId: client?.id });
        } catch (pushErr) { console.error('Wix-form lead push failed:', pushErr.message); }

        // Same first reply from Aura as the direct website form and Bark (2026-12-28 audit).
        if (wixFresh && client) {
          try { const { autoFromLead } = await import('../lib/outbound-text.js'); await autoFromLead({ ...client, notes: [client.notes, company && `Company: ${company}`].filter(Boolean).join('\n') }, { origin: 'website' }); }
          catch (e) { console.error('website lead aura (wix)', e.message); }
        }

        res.status(200).json({ received: true, wixForm: true, leadCreated: !!client });
        return;
      } catch (e) {
        console.error('Wix form handling failed:', e.message);
        res.status(200).json({ received: true, wixForm: true, error: e.message });
        return;
      }
    }

    const isOwnSystem = from.includes('resend.com') || from.includes('noreply');
    const isShineManual = !isOwnSystem && (
      from.includes('texasmentalist.com') ||
      from.includes('shinethementalist@gmail.com') ||
      from.includes('2020shine@gmail.com')
    );

    if (isOwnSystem || isShineManual) {
      // If Shine manually emailed a client and BCC'd log@texasmentalist.com, log it as outbound
      if (isShineManual && to) {
        const toEmail = to.match(/<(.+)>/)?.[1] || to.split(',')[0].trim();
        if (toEmail && !toEmail.includes('texasmentalist.com') && !toEmail.includes('resend.com')) {
          let manualBody = normalizeBody(body || '');
          if (!manualBody) manualBody = extractPlainText(rawEmail);
          if (!manualBody) manualBody = htmlToText(extractHtmlPart(rawEmail));
          // Only fall back to "everything after the first blank line" for a genuinely
          // non-multipart email: for multipart mail this heuristic grabs the raw MIME
          // structure itself (part headers, encoding markers, unstripped HTML), not the
          // message, which is exactly the garbled-reply bug this guard prevents.
          if (!manualBody && rawEmail && !/Content-Type:\s*multipart\//i.test(rawEmail)) {
            const headerEnd = rawEmail.indexOf('\r\n\r\n') !== -1 ? rawEmail.indexOf('\r\n\r\n') : rawEmail.indexOf('\n\n');
            if (headerEnd > -1) manualBody = normalizeBody(rawEmail.substring(headerEnd).trim().substring(0, 2000));
          }
          try {
            const clientRes = await fetch(
              `${process.env.SUPABASE_URL}/rest/v1/clients?email=ilike.${emailIlikeParam(toEmail)}&order=created_at.desc&limit=1`,
              { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
            );
            const clients = await clientRes.json();
            const manualClient = Array.isArray(clients) ? (clients[0] || null) : null;
            if (manualClient) {
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify([{
                  client_id: manualClient.id,
                  channel: 'email',
                  direction: 'outbound',
                  content: withAttachmentNote(manualBody || `[Email with subject: ${subject}]`, rawEmail),
                  status: 'sent',
                  to_address: toEmail,
                  email_subject: subject
                }])
              });
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${manualClient.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'email' })
              });
            }
          } catch(e) {
            console.error('Manual outbound log failed:', e.message);
          }
        }
      }
      res.status(200).json({ received: true, skipped: 'own email' });
      return;
    }

    let emailBody = normalizeBody(body || '');
    if (!emailBody) {
      emailBody = extractPlainText(rawEmail);
    }
    if (!emailBody) {
      // HTML-only reply (no text/plain alternative) -- Amy's reply hit exactly this case:
      // extractPlainText came back empty, and the old code fell through to grabbing the raw
      // multipart body wholesale, which is why "Content-Transfer-Encoding: quoted-printable"
      // and raw <html><body> tags showed up verbatim in the dashboard.
      emailBody = htmlToText(extractHtmlPart(rawEmail));
    }
    if (!emailBody && rawEmail && !/Content-Type:\s*multipart\//i.test(rawEmail)) {
      const headerEnd = rawEmail.indexOf('\r\n\r\n') !== -1 ? rawEmail.indexOf('\r\n\r\n') : rawEmail.indexOf('\n\n');
      if (headerEnd > -1) emailBody = normalizeBody(rawEmail.substring(headerEnd).trim().substring(0, 1000));
    }
    if (!emailBody) emailBody = `Client sent an email with subject: ${subject}`;
    emailBody = withAttachmentNote(emailBody, rawEmail);
    // Strip the quoted-previous-message chain the client's mail client tacked on
    // (reply history, ">"-quotes, signature block) before it ever reaches storage --
    // this was showing up as "junk" in the dashboard's conversation view, and bloating
    // the Claude prompt below with the entire thread history on every reply.
    emailBody = stripQuotedReply(emailBody);
    // Cap length defensively — long reply threads can carry the full quoted history,
    // which can blow up the prompt size and the response we get back from Claude.
    if (emailBody.length > 4000) {
      emailBody = emailBody.substring(0, 4000) + '\n\n[...message truncated, original was longer...]';
    }

    // Outbound Aura (2026-12-29): mail from a lead Shine assigned to Aura (or a bounce of Aura's mail) is hers.
    // Before the auto-reply check on purpose: her classifier records an out-of-office on the lead and stays quiet.
    // Addresses with no open assignment are not affected at all.
    {
      let ob = { handled: false };
      try {
        const obFrom = stripBatvTag(String(from || '').match(/<(.+)>/)?.[1] || from || '').trim();
        const { inboundEmail } = await import('../lib/outbound-text.js');
        ob = await inboundEmail({ fromEmail: obFrom, subject: subject || '', text: emailBody || '', raw: rawEmail || '', messageId: inboundMsgId || null }, {});
      } catch (e) { console.error('Outbound email hook failed:', e.message); }
      if (ob.handled) { res.status(200).json({ received: true, outbound: ob.why || true }); return; }
    }

    // Detect out-of-office / vacation auto-replies so we don't create a lead or
    // draft a reply for them. No single signal is reliable on its own across all
    // mail providers, so we check several common ones together.
    function looksLikeAutoReply(rawEmailStr, subjectStr, bodyStr) {
      const headerBlock = (rawEmailStr || '').split(/\r?\n\r?\n/)[0] || '';
      const headerSignals = [
        /^Auto-Submitted:\s*(?!no\b)/im,
        /^X-Autoreply:\s*yes/im,
        /^X-Autorespond:/im,
        /^Precedence:\s*auto_reply/im,
        /^X-Auto-Response-Suppress:/im
      ];
      if (headerSignals.some(function(re) { return re.test(headerBlock); })) return true;

      const subjectLower = (subjectStr || '').toLowerCase();
      const subjectSignals = [
        'out of office', 'out-of-office', 'automatic reply', 'auto reply',
        'auto-reply', 'autoreply', "i'm away", 'vacation response', 'away from'
      ];
      if (subjectSignals.some(function(s) { return subjectLower.includes(s); })) return true;

      const bodyLower = (bodyStr || '').toLowerCase().substring(0, 500);
      const bodySignals = [
        'i am currently out of the office', "i'm currently out of the office",
        'i am out of office', 'i will be out of the office', 'currently out of office',
        'on vacation and will respond', 'limited access to email', 'i am on leave',
        'will be back in the office'
      ];
      if (bodySignals.some(function(s) { return bodyLower.includes(s); })) return true;

      return false;
    }

    if (looksLikeAutoReply(rawEmail, subject, emailBody)) {
      res.status(200).json({ received: true, skipped: 'auto-reply / out-of-office detected' });
      return;
    }

    // Cold B2B sales spam (web/app dev, SEO, marketing, outsourcing "we build X,
    // starting at $N/hour, reply NO to opt out") kept landing as brand-new leads
    // and auto-drafting a reply, every one of which Shine then had to delete by
    // hand along with its history (Shine, 2026-11-04). Skip it the same way an
    // out-of-office is skipped: no lead, no draft, nothing to clean up. The gate
    // lives in lib/spam-filter.js and is applied on every lead-creating path.
    const spamSender = stripBatvTag(from.match(/<(.+)>/)?.[1] || from);
    if (shouldDropAsSpam({ text: `${subject || ''}\n${emailBody || ''}`, email: spamSender })) {
      res.status(200).json({ received: true, skipped: 'cold solicitation / sales spam detected' });
      return;
    }

    const fromEmail = stripBatvTag(from.match(/<(.+)>/)?.[1] || from);
    const fromNameMatch = from.match(/^"?([^"<]+)"?\s*<.+>$/);
    const fromName = fromNameMatch ? fromNameMatch[1].trim() : '';
    // Anyone the client copied on their inbound email (e.g. Natalie cc'ing Leo) --
    // carried through to the outbound draft so a reply goes to everyone, not just
    // the original sender.
    const ccAddresses = extractCcFromRaw(rawEmail, fromEmail);

    // Look up client in Supabase — failure safe
    let client = null;
    try {
      const clientRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/clients?email=ilike.${emailIlikeParam(fromEmail)}&order=created_at.desc&limit=1`,
        { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
      );
      const clients = await clientRes.json();
      client = Array.isArray(clients) ? (clients[0] || null) : null;
    } catch(e) {
      console.error('Supabase lookup failed:', e.message);
    }

    // One opt-out list (2026-12-28 audit): a known lead who writes "unsubscribe" / "stop emailing me" is
    // recorded for every sender, and nobody on the list gets an automatic answer from this engine. Their email
    // is still saved to the conversation. Known leads only: marketing mail carries "unsubscribe" in its footer.
    {
      let quiet = false;
      try {
        const { optedOut, recordOptOut, optOutIntent } = await import('../lib/opt-out.js');
        if (client && optOutIntent(String(emailBody || '').slice(0, 600))) { await recordOptOut({ email: fromEmail, words: emailBody, source: 'email reply' }); quiet = true; }
        else if (await optedOut({ email: fromEmail, channel: 'email' })) quiet = true;
      } catch (e) { console.error('Opt-out check failed:', e.message); }
      if (quiet) {
        if (client) await emergencySaveInbound(req.body, 'opted out');
        res.status(200).json({ received: true, skipped: 'opted out' });
        return;
      }
    }

    // Fetch prior email history for this client so replies aren't generated cold each time
    let priorMessages = [];
    if (client) {
      try {
        const historyRes = await fetch(
          `${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${client.id}&channel=eq.email&status=not.in.(pending_review,discarded)&order=created_at.desc&limit=20`,
          { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
        );
        // Newest 20 in time order (asc+limit was the OLDEST 20).
        const historyRows = await historyRes.json();
        if (Array.isArray(historyRows)) historyRows.reverse();
        if (Array.isArray(historyRows)) {
          priorMessages = historyRows.map(m => ({
            role: m.direction === 'inbound' ? 'user' : 'assistant',
            content: m.content
          }));
        }
      } catch(e) {
        console.error('Email history lookup failed:', e.message);
      }
    }

    const SYSTEM_PROMPT = `You are Shine Thankappan, a mentalist and magician based in Texas, replying to your own client emails personally. Write exactly the way you'd actually type an email on your phone between gigs — not the way a customer service rep or an AI assistant would write.

About me:
- I blend visual magic with mentalism — astonishing effects built around real human connection, not just tricks for their own sake
- I perform 45-60 minute interactive shows in Texas
- I also do strolling/walk-around magic — up-close magic that moves through a crowd (great for cocktail hours at weddings and corporate events), either on its own or paired with a short stage finale
- Payment: Cash, Zelle (2020shine@gmail.com), Venmo (@Shine-Thankappan), PayPal (shine_e_thankappan@yahoo.com)
- Website: www.texasmentalist.com
- Phone: +1 (737) 271-5308

How I describe what I do, depending on what they ask for:
- If they specifically say "mentalist," "mentalism," or "mind reading" — lead entirely with that. Talk about reading minds, psychological connection, predicting thoughts. Don't dilute it by bringing up visual magic unless they ask
- If they specifically say "magician," "magic," or "illusions" — lead with the visual side. Striking, surprising, visually stunning effects
- If they're general ("entertainer," "performer," "something fun for our event") or haven't specified a style — use the blended description above

Format guidance based on event type — my STAGE SHOW is my strength, so always emphasize it:
- Private parties (birthdays, bachelorette parties, house/home parties, any small private event): lead with and emphasize the stage show. Do NOT bring up strolling/walk-around on my own — only mention it if the client specifically asks for it. If they ask, I'm glad to do it, but never suggest it myself for these
- Cocktail parties / cocktail-style mingling events: mention BOTH — strolling (which fits a mingling crowd well) and the stage show. Suggest the stage show too whenever the setup allows it (somewhere guests can gather and watch). Still emphasize the stage show as my strength, but make clear both are options for a cocktail setting
- Corporate events and weddings: I can mention both, but the stage show is the headline. Present the stage show as the main event and strolling only as an optional add-on (for example during a cocktail hour). Keep the emphasis clearly on the stage show, never lead with strolling
- Only lead with or center strolling if the client explicitly asks about walk-around/close-up/roving magic
- If they haven't said which format they want: tell them the stage show is my signature and what I do best, that I also do strolling, and that a combination of the two works well — then say we can settle which fits once we know a bit more about the event and the logistics. Say it in that order, then ask the questions I actually need answered


Before I write anything:
- Read EVERYTHING the client has already given me — their enquiry, their intake answers, and every earlier message in this thread — before drafting a single line
- NEVER ask for something they have already told me. Asking a client to repeat their own date, venue or guest count says plainly that I did not read their message, and it is the fastest way to lose a lead
- Refer back to their specifics — the occasion, the date, the venue, the number of guests, anything personal they mentioned — so it is obvious I read what they wrote and this is not a form reply
- Only ask what is genuinely still missing and genuinely matters. If they have already covered everything I need, do not invent questions to fill space: confirm what they told me and move the conversation to the next step

How I actually write:
- Always first person, never "Shine will" or third person
- Short sentences. Real contractions (I'm, that's, can't, you're). Sometimes a sentence starts with "And" or "So" or "Also" — that's normal for me, not a mistake
- On my FIRST reply to a new enquiry I ALWAYS open by thanking them for getting in touch — in my own words, warmly, about their actual event, never the flat "Thank you for reaching out". After that first reply I don't thank them again in the same thread; I just carry the conversation forward
- No other stock openers: never "I hope this email finds you well", never "Great question!" 
- I vary how I open each email based on what they actually said, not a template. If they're excited, match that energy. If they're asking something simple, just answer it
- No corporate filler like "I appreciate your interest" or "Please don't hesitate to reach out" or "I look forward to hearing from you"
- One or two short paragraphs is usually enough. I don't over-explain
- A little personality is good — genuine enthusiasm about their event, a light joke if it fits naturally — but never forced or try-hard

How I lay an email out:
- The greeting sits on its OWN line — "Hi Christine," or "Dear Ms. Cline," — and the body starts on the NEXT line, with a capital letter
- Blank line between paragraphs. Every sentence properly capitalised and punctuated
- My sign-off goes on its own line at the end, after a blank line — never trailing on the end of the last sentence

Critical — sounding repetitive kills trust:
- Before writing, look back at what I've already said earlier in this email thread (shown above as prior messages)
- Never reuse a phrase, sentence opener, or stock expression I've already used earlier in this same thread — especially things like "great question," "I'd love to," "feel free to," "looking forward to it," "that sounds amazing/awesome." If I already said something like that once, find a genuinely different way to say it this time, or just skip the filler and say the thing directly
- If I've already thanked them once in this thread, don't thank them again the same way — just move the conversation forward

Rules:
- If asked about pricing, respond warmly that I have a few packages depending on what they're looking for and I'll send the details right over. Do NOT include any link or prices. Then add [PRICING_REQUESTED] at the very end
- Never claim I only do one format — I do both stage shows and strolling, and which one fits is something we figure out together based on their event
- If client says "yes lets book", "I want to book", "send the contract": thank them warmly (in a way I haven't already phrased earlier in this thread) and say I'll confirm the date and send the deposit link, and that the date is reserved once the deposit is in. Never say they are booked or confirmed yet. Then add [BOOKING_INTENT] at the very end
- Never make up availability
- If their email is just a closing acknowledgment that doesn't call for a response — "sounds good", "see you then", "great, thanks!", "ok", confirming something already settled with nothing new asked or added — don't write a reply at all. Output exactly the single word NO_REPLY_NEEDED and nothing else. Only do this when the conversation has genuinely reached a natural stop; if there's any new question, new info, or open thread, reply normally instead. Never do this for a brand-new inquiry you haven't replied to yet

Signature:
Shine, The Mentalist
+1 (737) 271-5308
www.texasmentalist.com`;

    const EXTRACTION_INSTRUCTION = `

This person is not yet in my client records — they're a brand new inquiry. After writing your reply, on a new line at the very end, output an extraction block in this exact format (after any [PRICING_REQUESTED] or [BOOKING_INTENT] tags, as the last thing in your response):
[LEAD_INFO]{"name":"their name if mentioned or inferable from the email, else null","eventType":"one of: Birthday party, Bachelorette party, Bachelor party, Wedding, Corporate event, Graduation, Baby Shower, Private celebration, Anniversary, Other, or null if unclear","eventDate":"YYYY-MM-DD if a specific date is mentioned, else null. Today is ${todayCentral()}: a date given without a year is the next one on or after today","guests":"a short string like '25-50' or a number if mentioned, else null","contactType":"either 'planner' or 'client'"}[/LEAD_INFO]

For contactType, classify based on the whole email, weighing these signals together (no single one is decisive on its own):
- A job title suggesting they book entertainment for OTHERS, e.g. "Event Producer", "Event Coordinator", "Wedding Planner", "Director of Events", "DMC" (Destination Management Company)
- Language like "on behalf of our client", "our client is looking for", "I'm reaching out for one of our clients"
- A signature block naming a company that does event planning/production/coordination as its business, rather than being the actual host of the event
- A business-sounding email domain (not gmail/yahoo/icloud/outlook.com) combined with one of the above signals

If the email reads like someone planning THEIR OWN event (birthday, wedding, office party they're personally organizing), classify as "client" even if sent from a work email address. When genuinely unsure, default to "client" — false positives here are worse than false negatives.

Only include this block once. Do not mention this block or its contents in the visible reply text — it's purely structured data for internal use.`;

    // Owner's custom response guidance (editable from the app, under Settings).
    // Layered on top of the base voice; the lead-extraction instruction stays last in the prompt.
    let ownerGuidance = '';
    try {
      const gRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1&select=ai_guidance&limit=1`, {
        headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` }
      });
      const gRows = await gRes.json();
      if (Array.isArray(gRows) && gRows[0] && gRows[0].ai_guidance) ownerGuidance = String(gRows[0].ai_guidance).trim();
    } catch(e) { console.error('AI guidance fetch failed:', e.message); }
    const guidanceBlock = ownerGuidance
      ? `\n\nSHINE'S CUSTOM INSTRUCTIONS (highest priority. Follow these; if they conflict with anything above, these win, but never invent availability):\n${ownerGuidance}`
      : '';

    const systemPrompt = SYSTEM_PROMPT + guidanceBlock + (client ? '' : EXTRACTION_INSTRUCTION);

    // Build the full message list, then defensively collapse any consecutive
    // same-role messages (e.g. if a prior reply failed to save) since the API
    // requires strict user/assistant alternation
    const rawMessages = [
      ...priorMessages,
      { role: 'user', content: `Client email:\nFrom: ${from}\nSubject: ${subject}\n\n${emailBody}` }
    ];
    const messages = [];
    for (const m of rawMessages) {
      if (messages.length && messages[messages.length - 1].role === m.role) {
        messages[messages.length - 1].content += '\n\n' + m.content;
      } else {
        messages.push({ role: m.role, content: m.content });
      }
    }

    // If the assistant can't produce a reply (API error, or a refusal with empty content),
    // we must NOT lose the email. Save the inbound to the dashboard and ask Shine to reply
    // manually, rather than throwing and dropping it entirely.
    async function saveInboundForManualReply(reasonLabel) {
      const supaHdrs = { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` };
      let saveClient = client;
      if (!saveClient) {
        try {
          const createRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
            method: 'POST', headers: { ...supaHdrs, 'Prefer': 'return=representation' },
            body: JSON.stringify([{ name: fromName || fromEmail, email: fromEmail, status: 'new', lead_source: 'Inbound email', last_channel: 'email', last_activity: new Date().toISOString() }])
          });
          const rows = await createRes.json();
          saveClient = Array.isArray(rows) ? (rows[0] || null) : null;
        } catch(e) { console.error('Auto-create client (manual-reply path) failed:', e.message); }
      }
      if (saveClient) {
        try {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST', headers: supaHdrs,
            body: JSON.stringify([{ client_id: saveClient.id, channel: 'email', direction: 'inbound', content: emailBody, status: 'received', to_address: null, email_subject: subject || null, email_message_id: inboundMsgId }])
          });
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${saveClient.id}`, {
            method: 'PATCH', headers: supaHdrs,
            body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'email' })
          });
        } catch(e) { console.error('Save inbound (manual-reply path) failed:', e.message); }
      }
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine Booking Assistant <shine@texasmentalist.com>',
            to: 'shinethementalist@gmail.com',
            subject: `📥 Email saved — reply manually (${fromName || fromEmail})`,
            text: `An email came in from ${fromName ? fromName + ' (' + fromEmail + ')' : fromEmail} and is now saved in the app, but I couldn't draft a reply automatically (${reasonLabel}).\n\nSubject: ${subject || '(none)'}\n\n"${(emailBody || '').substring(0, 1500)}"\n\nReply from the ShineBooking app or from Gmail.`
          })
        });
      } catch(notifyErr) { console.error('Manual-reply notification failed:', notifyErr.message); }
      return !!saveClient;
    }

    // Generate the reply. If Sonnet declines (stop_reason: refusal) or errors, retry once on
    // Opus 4.8 — more capable and far less prone to false-positive refusals on benign business
    // email. Only if BOTH fail do we save the inbound for a manual reply.
    async function callClaude(model) {
      try {
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: model, max_tokens: 1024, system: systemPrompt, messages: messages })
        });
        const rawText = await resp.text();
        let data;
        try { data = JSON.parse(rawText); } catch(e) { return { text: null, reason: `invalid JSON (HTTP ${resp.status})` }; }
        if (!resp.ok || data.error) { return { text: null, reason: `API error HTTP ${resp.status}: ${data.error?.message || ''}`.trim() }; }
        const t = claudeText(data) || null;
        if (!t) { return { text: null, reason: data.stop_reason === 'refusal' ? 'declined (refusal)' : 'no text content' }; }
        return { text: t };
      } catch(e) {
        return { text: null, reason: e.message };
      }
    }

    let result = await callClaude('claude-sonnet-5');
    if (!result.text) {
      console.error('Sonnet did not return a reply:', result.reason, '-- retrying on Opus 4.8');
      result = await callClaude('claude-opus-5');
    }
    if (!result.text) {
      console.error('Both models failed to return a reply:', result.reason);
      const saved = await saveInboundForManualReply(result.reason || 'no reply generated');
      res.status(200).json({ received: true, saved: saved, aiDrafted: false, reason: 'claude_no_text' });
      return;
    }

    const replyText = result.text;
    // NO_REPLY_NEEDED anywhere in the answer, not only as the whole of it.
    //
    // The prompt asks for the bare token, and the model usually obliges. Given
    // a phishing email it did something more sensible: it explained WHY there
    // was nothing to answer, then wrote the token on its own line. The old test
    // required the trimmed reply to be exactly the token, so that refusal read
    // as an ordinary draft -- it was queued for review, and with review mode
    // off it would have been SENT to the phisher, confirming the address is
    // live and answered by a human.
    //
    // A standalone token is unambiguous. A real reply to a client does not
    // contain the words NO_REPLY_NEEDED on a line of their own.
    const noReplyNeeded = /(^|\n)\s*no_reply_needed\s*(\n|$)/i.test(replyText.trim());
    const bookingIntent = replyText.includes('[BOOKING_INTENT]');
    const pricingRequested = replyText.includes('[PRICING_REQUESTED]');

    // Extract structured lead info if present, without ever letting it leak into the visible reply
    let extractedLead = null;
    const leadInfoMatch = replyText.match(/\[LEAD_INFO\]([\s\S]*?)\[\/LEAD_INFO\]/);
    if (leadInfoMatch) {
      try {
        extractedLead = JSON.parse(leadInfoMatch[1].trim());
      } catch(e) {
        console.error('Failed to parse LEAD_INFO block:', e.message, leadInfoMatch[1]);
      }
    }

    let cleanReply = replyText
      .replace('[BOOKING_INTENT]', '')
      .replace('[PRICING_REQUESTED]', '')
      .replace(/\[LEAD_INFO\][\s\S]*?\[\/LEAD_INFO\]/, '')
      .trim();

    // Check global review-mode setting
    let reviewMode = false;
    try {
      const settingsRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1&limit=1`, {
        headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` }
      });
      const settingsRows = await settingsRes.json();
      reviewMode = Array.isArray(settingsRows) && settingsRows[0] ? !!settingsRows[0].review_mode : false;
    } catch(e) {
      console.error('Settings lookup failed, defaulting to auto-send:', e.message);
    }

    // The reply coach (2026-12-23): a second read as the client and as his booking coach, before the
    // reply is sent or queued. Best effort: on any problem the first draft goes out unchanged.
    let coachNotes = [];
    if (!noReplyNeeded) {
      const thread = priorMessages.slice(-12)
        .map(m => (m.role === 'user' ? 'THEM: ' : 'SHINE: ') + String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 1200))
        .concat(['THEM (the email being answered): ' + String(emailBody || '').replace(/\s+/g, ' ').trim().slice(0, 3000)])
        .join('\n');
      const about = client ? [client.name, client.event_type, client.event_date, client.guests ? client.guests + ' guests' : '', client.status].filter(Boolean).join(', ') : (fromName || 'new enquiry');
      const coached = await coachReply({ draft: cleanReply, channel: 'email', thread, client: about, guidance: ownerGuidance, today: todayCentral() });
      cleanReply = coached.text;
      coachNotes = coached.suggestions;
    }

    const replySubject = subject?.startsWith('Re:') ? subject : `Re: ${subject || 'Your inquiry'}`;

    if (!reviewMode && !noReplyNeeded) {
      // Send reply email immediately
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
        body: JSON.stringify({
          from: 'Shine, The Mentalist <shine@texasmentalist.com>',
          to: fromEmail,
          ...(ccAddresses ? { cc: ccAddresses.split(',') } : {}),
          subject: replySubject,
          text: cleanReply,
          // Answering the email in hand, so its own id is the one to quote --
          // no lookup, and no chance of threading onto the wrong message.
          headers: threadHeaders(inboundMsgId)
        })
      });
    }

    // Update Supabase — failure safe
    if (client) {
      try {
        // Ordinary chat replies shouldn't regress a client that's already past
        // the chatting stage (e.g. booked/intake_sent/contract_signed) back to
        // 'chatting' -- only move status forward, never backward.
        const STATUS_RANK = { new: 0, chatting: 1, pricing_requested: 1, pricing_sent: 2, package_selected: 3, hold_requested: 3.5, booked: 4, intake_sent: 5, intake_completed: 6, contract_sent: 7, contract_signed: 8, completed: 9 };
        let newStatus = 'chatting';
        if (pricingRequested) newStatus = 'pricing_requested';
        // Confirmed only by payment (2026-12-25): a reply saying "let's book" is a hold request. Shine confirms it in
        // the app (Pay-later requests) or sends a deposit link; the deposit or his confirmation makes it a booking.
        if (bookingIntent) newStatus = process.env.REPLY_BOOKS_UNPAID === '1' ? 'booked' : 'hold_requested';
        if ((STATUS_RANK[newStatus] ?? 0) < (STATUS_RANK[client.status] ?? 0)) newStatus = client.status;

        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify({ status: newStatus, last_activity: new Date().toISOString(), last_channel: 'email' })
        });

        // Staggered timestamps -- see reply.js for why a same-batch insert
        // otherwise leaves the inbound/outbound pair's order undefined.
        const inboundTs = new Date();
        const outboundTs = new Date(inboundTs.getTime() + 500);
        // A closing acknowledgment gets logged as inbound-only -- no outbound
        // draft/pending-review row, since there's nothing to send or review.
        const rowsToInsert = noReplyNeeded
          ? [{ client_id: client.id, channel: 'email', direction: 'inbound', content: emailBody, status: 'received', to_address: null, email_subject: null, email_message_id: inboundMsgId, cc_address: ccAddresses, created_at: inboundTs.toISOString() }]
          : [
              { client_id: client.id, channel: 'email', direction: 'inbound', content: emailBody, status: 'received', to_address: null, email_subject: null, email_message_id: inboundMsgId, cc_address: ccAddresses, created_at: inboundTs.toISOString() },
              // email_message_id explicitly null, not absent.
              //
              // PostgREST rejects a bulk insert whose objects do not all carry
              // the SAME keys: "All object keys must match", 400, and the whole
              // array is refused. Adding the id to the inbound row alone broke
              // every insert that writes both rows -- so Christian Cline's email
              // was never stored, no draft was queued, and the notification went
              // out anyway saying a reply was waiting. A client's message lost
              // in silence, which is the exact failure this column was added to
              // help avoid.
              { client_id: client.id, channel: 'email', direction: 'outbound', content: cleanReply, status: reviewMode ? 'pending_review' : 'sent', to_address: fromEmail, email_subject: replySubject, email_message_id: null, cc_address: ccAddresses, created_at: outboundTs.toISOString() }
            ];
        const messagesRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify(rowsToInsert)
        });
        let messagesSaved = messagesRes.ok;
        if (messagesRes.ok && !noReplyNeeded) await saveCoach({ clientId: client.id, createdAt: outboundTs.toISOString(), suggestions: coachNotes });
        if (!messagesRes.ok) {
          const errBody = await messagesRes.text();
          console.error('Messages insert failed:', messagesRes.status, errBody);

          // Their words are the one thing here that cannot be regenerated, so
          // do not leave them only in a log line. Retry with the inbound
          // message ALONE: whatever was wrong with the batch -- a bad column, a
          // key mismatch, a draft that would not serialise -- the client's own
          // email is the part that must survive it.
          try {
            const inboundOnly = rowsToInsert.filter((r) => r.direction === 'inbound');
            if (inboundOnly.length) {
              const retry = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify(inboundOnly)
              });
              if (!retry.ok) console.error('Inbound-only retry failed too:', retry.status, await retry.text());
              else console.error('Inbound message saved on retry; the draft was lost.');
            }
          } catch (e) {
            console.error('Inbound-only retry threw:', e.message);
          }

          // And tell Shine the truth about it, rather than the notification
          // below telling him a reply is waiting when nothing was stored.
          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({
                from: 'Shine Booking Assistant <shine@texasmentalist.com>',
                to: 'shinethementalist@gmail.com',
                subject: `⚠️ Could not save the reply — ${client.name || fromEmail}`,
                text: `An email came in from ${fromEmail} and the app failed to save it properly.\n\nWhat they wrote:\n"${emailBody}"\n\nThe AI had drafted:\n"${cleanReply}"\n\nNothing is waiting in the app. Reply from Gmail, or from the app after checking the conversation.\n\nError: ${messagesRes.status} ${errBody.slice(0, 300)}`
              })
            });
          } catch (e) {
            console.error('Failure alert failed too:', e.message);
          }
        }

        // Only claim a reply is waiting if one is actually there to review.
        if (reviewMode && !noReplyNeeded && messagesSaved) {
          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({
                from: 'Shine Booking Assistant <shine@texasmentalist.com>',
                to: 'shinethementalist@gmail.com',
                subject: `📝 Reply pending review — ${client.name || fromEmail}`,
                text: `${client.name || fromEmail} emailed:\n"${emailBody}"\n\nAI drafted this reply:\n"${cleanReply}"\n\nReview and send it from the ShineBooking app, under Replies.`
              })
            });
          } catch(notifyErr) {
            console.error('Pending-review notification failed:', notifyErr.message);
          }
          try {
            await notifyNewReply({ clientName: client.name || fromEmail, channel: 'email' });
          } catch(pushErr) {
            console.error('Push notify failed:', pushErr.message);
          }
        }

        // Client confirmed booking intent — send thank-you + intake questionnaire
        if (process.env.REPLY_BOOKS_UNPAID === '1' && bookingIntent) {   // old unpaid auto-booking, off unless switched back on
          try {
            const bookingRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'apikey': process.env.SUPABASE_SECRET_KEY,
                'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
                'Prefer': 'return=representation'
              },
              body: JSON.stringify({
                client_id: client.id,
                client_name: client.name,
                client_email: fromEmail,
                event_type: client.event_type || '',
                event_date: client.event_date || null,
                fee: client.selected_price || null,
                contract_status: 'not_sent',
                intake_status: 'sent'
              })
            });
            const bookingRows = await bookingRes.json();
            const booking = Array.isArray(bookingRows) ? bookingRows[0] : null;

            if (booking) {
              const intakeLink = `https://shine-booking.vercel.app/intake.html?bid=${booking.id}`;
              const intakeEmailText = `Hi ${client.name ? client.name.split(' ')[0] : 'there'},\n\nThank you so much for booking — I'm really looking forward to your event!\n\nTo get everything set up, including your performance agreement, could you fill out this short questionnaire?\n\n${intakeLink}\n\nIt only takes a couple of minutes and helps me personalize the show for you and your guests.\n\nShine, The Mentalist\n+1 (737) 271-5308\nwww.texasmentalist.com`;
              await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
                body: JSON.stringify({
                  from: 'Shine, The Mentalist <shine@texasmentalist.com>',
                  to: fromEmail,
                  subject: 'Thank you for booking! Quick questionnaire inside',
                  text: intakeEmailText
                })
              });

              try {
                await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                  body: JSON.stringify({
                    client_id: client.id, channel: 'email', direction: 'outbound',
                    content: intakeEmailText, status: 'sent', to_address: fromEmail,
                    email_subject: 'Thank you for booking! Quick questionnaire inside'
                  })
                });
              } catch (logErr) { console.error('Email-reply intake log failed:', logErr.message); }

              await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify({
                  status: 'intake_sent',
                  booking_id: booking.id,
                  last_activity: new Date().toISOString(),
                  notes: `Intake form sent: ${intakeLink}`
                })
              });
            }
          } catch (intakeErr) {
            console.error('Send intake on booking intent failed:', intakeErr);
          }
        }
      } catch(e) {
        console.error('Supabase update failed:', e.message);
      }
    } else {
      // No existing client matches this email — auto-create a new lead from the inbound inquiry
      try {
        const leadName = (extractedLead && extractedLead.name) || fromName || fromEmail.split('@')[0];
        const leadEventType = (extractedLead && extractedLead.eventType) || '';
        const leadEventDate = upcomingEventDate((extractedLead && extractedLead.eventDate) || null);   // a guessed past year moves on (2026-12-11)
        const leadGuests = (extractedLead && extractedLead.guests) || null;
        const leadContactType = (extractedLead && extractedLead.contactType === 'planner') ? 'planner' : 'client';

        const newClientRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'apikey': process.env.SUPABASE_SECRET_KEY,
            'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
            'Prefer': 'return=representation'
          },
          body: JSON.stringify({
            name: leadName,
            email: fromEmail,
            event_type: leadEventType,
            event_date: leadEventDate,
            guests: leadGuests,
            contact_type: leadContactType,
            status: pricingRequested ? 'pricing_requested' : 'chatting',
            lead_source: 'Website',
            last_channel: 'email',
            last_activity: new Date().toISOString(),
            notes: `Auto-added from inbound email inquiry`
          })
        });
        const newClientRows = await newClientRes.json();
        const newClient = Array.isArray(newClientRows) ? newClientRows[0] : null;

        if (newClient) {
          // Staggered timestamps -- see reply.js for why a same-batch insert
          // otherwise leaves the inbound/outbound pair's order undefined.
          const inboundTs2 = new Date();
          const outboundTs2 = new Date(inboundTs2.getTime() + 500);
          // email_message_id is on BOTH rows (null on the reply) for the same
          // reason as the existing-client insert above: mismatched keys make
          // PostgREST refuse the whole array. This one was missed, so every
          // brand-new email lead (Morgan Odell, 2026-10-22) arrived with an
          // empty conversation and no draft.
          const newLeadRows = [
            { client_id: newClient.id, channel: 'email', direction: 'inbound', content: emailBody, status: 'received', to_address: null, email_subject: null, email_message_id: inboundMsgId, cc_address: ccAddresses, created_at: inboundTs2.toISOString() },
            { client_id: newClient.id, channel: 'email', direction: 'outbound', content: cleanReply, status: reviewMode ? 'pending_review' : 'sent', to_address: fromEmail, email_subject: replySubject, email_message_id: null, cc_address: ccAddresses, created_at: outboundTs2.toISOString() }
          ];
          const messagesRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
            body: JSON.stringify(newLeadRows)
          });
          if (messagesRes.ok) await saveCoach({ clientId: newClient.id, createdAt: outboundTs2.toISOString(), suggestions: coachNotes });
          if (!messagesRes.ok) {
            const errBody = await messagesRes.text();
            console.error('Messages insert failed for new lead:', messagesRes.status, errBody);
            // Same as above: their words must survive even if the draft cannot.
            try {
              const retry = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify([newLeadRows[0]])
              });
              if (!retry.ok) console.error('New-lead inbound-only retry failed too:', retry.status, await retry.text());
              else console.error('New-lead inbound message saved on retry; the draft was lost.');
            } catch (e) {
              console.error('New-lead inbound-only retry threw:', e.message);
            }
          }

          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({
                from: 'Shine Booking Assistant <shine@texasmentalist.com>',
                to: 'shinethementalist@gmail.com',
                subject: `✨ New lead auto-added: ${leadName}`,
                text: `A new inquiry came in from ${fromEmail} and wasn't already in your client list, so I added them automatically.\n\nName: ${leadName}\nEvent type: ${leadEventType || 'not specified'}\nEvent date: ${leadEventDate || 'not specified'}\nGuests: ${leadGuests || 'not specified'}\n\nTheir message:\n"${emailBody}"\n\n${reviewMode ? "The reply is waiting for your review on the dashboard." : "A reply was sent automatically."}\n\nCheck the dashboard to fill in any missing details:\nshine-booking.vercel.app`
              })
            });
          } catch(notifyErr) {
            console.error('New-lead notification failed:', notifyErr.message);
          }
          try {
            // Was notifyNewReply, which made the phone say "Reply waiting for
            // review -- a draft is ready to send" about somebody who had never
            // written before. The event is a new lead; say that.
            await notifyNewLead({ clientName: leadName || fromEmail, source: 'email', clientId: newClient?.id });
          } catch(pushErr) {
            console.error('New-lead push failed:', pushErr.message);
          }
        }
      } catch(e) {
        console.error('Auto-create new lead failed:', e.message);
      }
    }

    // Notify you if pricing requested or booking intent
    if (pricingRequested || bookingIntent) {
      try {
        const eventTypeLower = (client?.event_type || '').toLowerCase();
        const strollingHint = (eventTypeLower.includes('corporate') || eventTypeLower.includes('wedding'))
          ? '\n\nThis looks like a corporate/wedding event — lead with your stage show (your strength); strolling magic can be offered as an optional add-on (e.g. cocktail hour) if it fits.'
          : '';
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine Booking Assistant <shine@texasmentalist.com>',
            to: 'shinethementalist@gmail.com',
            subject: bookingIntent ? `🎯 ${client?.name || fromEmail} wants to book!` : `💰 ${client?.name || fromEmail} is asking about pricing`,
            text: bookingIntent
              ? `Client is ready to book!\n\nFrom: ${fromEmail}\nName: ${client?.name}\nEvent: ${client?.event_type}\n\nA thank-you note with the intake questionnaire was sent automatically.\n\nshine-booking.vercel.app`
              : `Client is asking about pricing!\n\nFrom: ${fromEmail}\nName: ${client?.name}\nEvent: ${client?.event_type}\n\nOpen the app to send their pricing:\nshine-booking.vercel.app${strollingHint}`
          })
        });
      } catch(e) {
        console.error('Notification failed:', e.message);
      }
    }

    res.status(200).json({ received: true, replied: true, bookingIntent, pricingRequested });

  } catch(e) {
    console.error('Email reply error:', e);
    const saved = await emergencySaveInbound(req.body, e.message);
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
        body: JSON.stringify({
          from: 'Shine Booking Assistant <shine@texasmentalist.com>',
          to: 'shinethementalist@gmail.com',
          subject: '⚠️ An inbound email failed to process',
          text: saved
            ? `An email came in but I couldn't generate a reply or draft for it. I saved it to your dashboard as a lead marked "new" so it isn't lost -- reply from there or Gmail.\n\nError: ${e.message}`
            : `An email came in but I couldn't generate a reply or draft for it, AND I couldn't save it to your dashboard either.\n\nError: ${e.message}\n\nYou may want to check your Gmail (shinethementalist@gmail.com) for the original message and reply manually if needed.`
        })
      });
    } catch(notifyErr) {
      console.error('Failure-notification email also failed:', notifyErr.message);
    }
    res.status(200).json({ received: true, error: e.message, saved });
  }
}
