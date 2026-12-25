// api/invoice.js
// CommonJS — works without "type":"module" in package.json
// POST { action: 'generate', ...invoiceData } → { pdf: base64, filename }
// POST { action: 'send', invoiceData, toEmail, toName, customMessage? } → { success }

const { Resend }     = require('resend');
const PDFDocument    = require('pdfkit');
const fs             = require('fs');
const path           = require('path');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { action } = req.body;

  if (action === 'generate') {
    try {
      const buf      = await buildInvoicePDF(req.body);
      const filename = safeFilename(req.body);
      return res.status(200).json({ pdf: buf.toString('base64'), filename });
    } catch (err) {
      console.error('invoice generate error:', err);
      return res.status(500).json({ error: err.message });
    }

  } else if (action === 'send') {
    const { invoiceData, toEmail, toName, greeting, customMessage } = req.body;
    if (!invoiceData || !toEmail)
      return res.status(400).json({ error: 'Missing invoiceData or toEmail' });
    // `greeting`, when given, is the ENTIRE greeting line verbatim (e.g. "Dear Ms.
    // Ginn,") so callers that want more control than "Hi {name}," -- a different
    // salutation word, a title, etc -- can override the whole line, not just the
    // name slotted into a fixed "Hi ___," template. Falls back to the old
    // toName-only behavior for callers that don't pass it.
    const greetingLine = (greeting && String(greeting).trim()) ? String(greeting).trim() : `Hi ${toName || 'there'},`;
    try {
      const resend     = new Resend(process.env.RESEND_KEY);
      const buf        = await buildInvoicePDF(invoiceData);
      const filename   = safeFilename(invoiceData);
      const dep        = invoiceData.depositPercent || 50;
      const fullPay    = dep >= 100;
      const depAmt     = Math.round((invoiceData.total || 0) * dep / 100).toLocaleString();
      const body       = customMessage ||
        (fullPay
          ? `Thank you so much for ${invoiceData.eventName || 'your event'} — I'm really looking forward to it!\n\nPlease find your invoice attached. The amount due is $${depAmt}.`
          : `Thank you so much for booking ${invoiceData.eventName || 'your event'} — I'm really looking forward to it!\n\nPlease find your invoice attached. A ${dep}% deposit ($${depAmt}) is required to secure your date.`);

      // Prefer a stable, never-expiring link (invoice-view.html) over a raw Stripe
      // Checkout URL — the old approach baked a one-time link straight into the email
      // that Stripe expires after ~24h and that lived nowhere else, so if the client
      // lost the email there was nothing to resend without generating a brand new one.
      // invoice-view.html carries the full invoice payload in its URL and creates a
      // fresh Stripe session itself at click time, so the link never goes stale.
      // Falls back to the old direct-Stripe-link behavior for ad-hoc invoices with no
      // bookingId (nothing for invoice-view.html to look up payment status against).
      let payBtnHtml = '', payLineText = '';
      try {
        const sc = process.env.CARD_FEE_APPROVED === '1' ? (Number(invoiceData.cardSurchargePercent) || 0) : 0;   // card fee off until approved
        const baseDep = Math.round((invoiceData.total || 0) * dep / 100);
        const depDollars = sc ? Math.round(baseDep + baseDep * sc / 100) : baseDep;
        const scLabel = sc ? ` + ${sc}% card fee` : '';
        let payUrl = null;
        if (invoiceData.bookingId) {
          payUrl = `https://shine-booking.vercel.app/invoice-view.html?bid=${encodeURIComponent(invoiceData.bookingId)}&d=${encodeURIComponent(JSON.stringify(invoiceData))}`;
        } else {
          payUrl = await createStripeDepositLink(depDollars, `Deposit (${dep}%)${scLabel} — ${invoiceData.eventName || 'event'}`, toEmail, invoiceData.bookingId);
        }
        if (payUrl) {
          const amtNote = sc ? ` (includes a ${sc}% card processing fee)` : '';
          const label = invoiceData.bookingId ? '📄 View Invoice &amp; Pay Online' : `💳 Pay ${dep}% Deposit Online ($${depDollars.toLocaleString()})`;
          const altNote = invoiceData.paymentMode === 'corporate'
            ? 'Prefer to pay by check instead? Details are in the attached invoice.'
            : 'Prefer check, Venmo, PayPal, or Zelle? Those details are in the attached invoice.';
          payBtnHtml = `<p style="margin:20px 0 4px">If you'd like to pay online, just click below:</p><div style="text-align:center;margin:12px 0 28px"><a href="${payUrl}" style="background:#1a7f5a;color:#fff;padding:14px 32px;border-radius:6px;text-decoration:none;font-size:16px;font-weight:bold;display:inline-block">${label}</a>${sc ? `<div style="font-size:11px;color:#6b7280;margin-top:6px">Includes a ${sc}% card processing fee</div>` : ''}<div style="font-size:15px;color:#374151;font-weight:600;margin-top:10px">${altNote}</div></div>`;
          payLineText = `\n\nIf you'd like to pay online, just click below:\n${payUrl}${amtNote}\n\n${altNote}`;
        }
      } catch (e) { console.error('invoice pay-link embed skipped:', e.message); }

      await resend.emails.send({
        from:    'Shine, The Mentalist <shine@texasmentalist.com>',
        to:      [toEmail],
        bcc:     ['shinethementalist@gmail.com'],
        subject: `Invoice – ${invoiceData.eventName || 'Your Event'} | Shine, The Mentalist`,
        text:    `${greetingLine}\n\n${body}${payLineText}\n\n– Shine\ntexasmentalist.com`,
        html:    `<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#1a1a2e">
          <div style="border-bottom:3px solid #B8960C;padding-bottom:16px;margin-bottom:24px">
            <h2 style="margin:0;font-size:22px">Shine, The Mentalist</h2>
            <a href="https://texasmentalist.com" style="color:#B8960C;font-size:13px;text-decoration:none">texasmentalist.com</a>
          </div>
          <p>${greetingLine}</p>
          ${body.split('\n').map(l => l ? `<p style="margin:6px 0">${l}</p>` : '<br>').join('')}
          ${payBtnHtml}
          <div style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280">
            Shine, The Mentalist &nbsp;|&nbsp; texasmentalist.com &nbsp;|&nbsp; shine@texasmentalist.com
          </div></div>`,
        attachments: [{ filename, content: buf.toString('base64') }],
      });
      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('invoice send error:', err);
      return res.status(500).json({ error: err.message });
    }

  } else if (action === 'send-note') {
    // Plain message send with no PDF attachment -- used by the Gig Dashboard's
    // "Send Thank You" flow when the client has already paid in full (nothing to
    // invoice) or when sending by SMS (which can never carry a PDF attachment).
    // Reuses the same "stable, never-expiring" invoice-view.html link as the
    // 'send' action above when includeLink + invoiceData.bookingId are given, so a
    // thank-you note can still point to the live remaining-balance payment page
    // without generating or attaching a static PDF.
    const { channel, toEmail, toPhone, toName, greeting, message, invoiceData, includeLink } = req.body;
    if (!message) return res.status(400).json({ error: 'Missing message' });
    // See the 'send' action above -- `greeting`, when given, overrides the whole
    // greeting line, not just the name.
    const greetingLine = (greeting && String(greeting).trim()) ? String(greeting).trim() : `Hi ${toName || 'there'},`;

    let payUrl = null;
    if (includeLink && invoiceData && invoiceData.bookingId) {
      payUrl = `https://shine-booking.vercel.app/invoice-view.html?bid=${encodeURIComponent(invoiceData.bookingId)}&d=${encodeURIComponent(JSON.stringify(invoiceData))}`;
    }

    try {
      if (channel === 'sms') {
        if (!toPhone) return res.status(400).json({ error: 'Missing toPhone' });
        if (!process.env.TWILIO_SID) return res.status(500).json({ error: 'SMS is not configured' });
        const body = message + (payUrl ? `\n\n${payUrl}` : '');
        const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
        const twRes = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
          method: 'POST',
          headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: toPhone, Body: body }).toString()
        });
        if (!twRes.ok) { const t = await twRes.text(); throw new Error('Twilio send failed: ' + t); }
        return res.status(200).json({ success: true });
      }

      if (!toEmail) return res.status(400).json({ error: 'Missing toEmail' });
      const resend = new Resend(process.env.RESEND_KEY);
      const payBtnHtml = payUrl
        ? `<div style="text-align:center;margin:20px 0"><a href="${payUrl}" style="background:#1a7f5a;color:#fff;padding:14px 32px;border-radius:6px;text-decoration:none;font-size:16px;font-weight:bold;display:inline-block">📄 View Invoice &amp; Pay Online</a></div>`
        : '';
      await resend.emails.send({
        from:    'Shine, The Mentalist <shine@texasmentalist.com>',
        to:      [toEmail],
        bcc:     ['shinethementalist@gmail.com'],
        subject: `Thank you${invoiceData?.eventName ? ' – ' + invoiceData.eventName : ''}!`,
        text:    `${greetingLine}\n\n${message}${payUrl ? `\n\n${payUrl}` : ''}\n\n– Shine\ntexasmentalist.com`,
        html:    `<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#1a1a2e">
          <div style="border-bottom:3px solid #B8960C;padding-bottom:16px;margin-bottom:24px">
            <h2 style="margin:0;font-size:22px">Shine, The Mentalist</h2>
            <a href="https://texasmentalist.com" style="color:#B8960C;font-size:13px;text-decoration:none">texasmentalist.com</a>
          </div>
          <p>${greetingLine}</p>
          ${message.split('\n').map(l => l ? `<p style="margin:6px 0">${l}</p>` : '<br>').join('')}
          ${payBtnHtml}
          <div style="margin-top:32px;padding-top:16px;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280">
            Shine, The Mentalist &nbsp;|&nbsp; texasmentalist.com &nbsp;|&nbsp; shine@texasmentalist.com
          </div></div>`,
      });
      return res.status(200).json({ success: true });
    } catch (err) {
      console.error('invoice send-note error:', err);
      return res.status(500).json({ error: err.message });
    }

  } else if (action === 'send-link') {
    // The invoice link, short and by text or email -- the default way to send
    // an invoice from the app.
    //
    // The older stable link carries the whole invoice in its URL. Fine in an
    // email button, wrong in a text: a wall of characters, and past Twilio's
    // 1600-character limit (a few line items) the text is refused outright.
    // So the invoice is saved onto the booking (bookings.invoice_data) and the
    // link carries only the booking id; invoice-view.html reads it back.
    //
    // Gated on the dashboard token, unlike the actions above: this one WRITES
    // what a client will be asked to pay.
    //
    // POST { action:'send-link', token, invoiceData, bookingId, clientId?,
    //        send:'sms'|'email'|'none', clientEmail?, greeting?, message? }
    //   -> { success, url }   ('none' saves and returns the link, for Copy)
    const { token, invoiceData, bookingId, clientId, send, clientEmail, message } = req.body;
    const { tokenValid } = await import('../lib/dashboard-token.js');
    if (!tokenValid(token)) return res.status(401).json({ error: 'Not authorised.' });
    if (!invoiceData || !bookingId) return res.status(400).json({ error: 'Missing invoiceData or bookingId' });

    const SB = process.env.SUPABASE_URL;
    const SBH = { apikey: process.env.SUPABASE_SECRET_KEY, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
                  'Content-Type': 'application/json' };
    try {
      // Saved first, and checked: a link sent for an invoice that did not save
      // would show the client the old one, or the defaults.
      const up = await fetch(`${SB}/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}`, {
        method: 'PATCH', headers: { ...SBH, Prefer: 'return=representation' },
        body: JSON.stringify({ invoice_data: invoiceData }),
      });
      if (!up.ok) throw new Error('Saving the invoice failed: ' + (await up.text()).slice(0, 150));
      const saved = await up.json();
      if (!Array.isArray(saved) || !saved.length) throw new Error('No booking with that id.');

      const url = `https://shine-booking.vercel.app/invoice-view.html?bid=${encodeURIComponent(bookingId)}`;
      if (send !== 'sms' && send !== 'email') return res.status(200).json({ success: true, url });

      let email = clientEmail || '', phone = '', name = '';
      if (clientId) {
        const cr = await fetch(`${SB}/rest/v1/clients?id=eq.${encodeURIComponent(clientId)}&select=email,phone,name&limit=1`, { headers: SBH });
        const rows = await cr.json();
        if (Array.isArray(rows) && rows[0]) {
          email = email || rows[0].email || '';
          phone = rows[0].phone || '';
          name  = rows[0].name  || '';
        }
      }
      const firstName = (invoiceData.contactName || name || 'there').split(' ')[0];
      const eventName = invoiceData.eventName || 'your event';
      const note = (message && String(message).trim()) ? String(message).trim() + '\n\n' : '';

      if (send === 'sms') {
        if (!phone) return res.status(400).json({ error: 'No phone number on file for this client.' });
        const d = String(phone).replace(/[^0-9]/g, '');
        const to = d.length === 10 ? '+1' + d : (d.length === 11 && d[0] === '1' ? '+' + d : phone);
        const body = `Hi ${firstName}, here's your invoice for ${eventName}: ${url}\n\n${note}You can pay there by card, Venmo, PayPal or Zelle. Thank you! - Shine, The Mentalist`;
        const auth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
        const tw = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: to, Body: body }).toString(),
        });
        if (!tw.ok) throw new Error('SMS failed: ' + (await tw.text()).slice(0, 150));
        phone = to;
      } else {
        if (!email) return res.status(400).json({ error: 'No email on file for this client.' });
        const resend = new Resend(process.env.RESEND_KEY);
        const noteHtml = note ? note.trim().split('\n').map(l => l ? `<p style="margin:6px 0">${l}</p>` : '<br>').join('') : '';
        await resend.emails.send({
          from: 'Shine, The Mentalist <shine@texasmentalist.com>',
          to: [email],
          bcc: ['shinethementalist@gmail.com'],
          subject: `Invoice - ${eventName}`,
          text: `Hi ${firstName},\n\nHere's your invoice for ${eventName}:\n${url}\n\n${note}You can pay there by card, Venmo, PayPal or Zelle.\n\nThank you!\nShine, The Mentalist\n(737) 271-5308`,
          html: `<div style="font-family:Georgia,serif;max-width:600px;margin:0 auto;color:#1a1a2e"><p>Hi ${firstName},</p><p>Here's your invoice for <strong>${eventName}</strong>.</p>${noteHtml}<div style="text-align:center;margin:24px 0"><a href="${url}" style="background:#1a7f5a;color:#fff;padding:14px 32px;border-radius:6px;text-decoration:none;font-size:16px;font-weight:bold;display:inline-block">📄 View Invoice &amp; Pay</a></div><p>You can pay there by card, Venmo, PayPal or Zelle.</p><p>Thank you!<br>Shine, The Mentalist<br>(737) 271-5308</p></div>`,
        });
      }

      // Into the client's thread like every other outbound message.
      if (clientId) {
        try {
          await fetch(`${SB}/rest/v1/messages`, {
            method: 'POST', headers: SBH,
            body: JSON.stringify({ client_id: clientId, channel: send, direction: 'outbound',
              content: 'Invoice link sent: ' + url, status: 'sent', to_address: send === 'email' ? email : phone }),
          });
        } catch (e) { console.error('log invoice-link message failed:', e.message); }
      }
      return res.status(200).json({ success: true, url, sent: send });
    } catch (err) {
      console.error('invoice send-link error:', err);
      return res.status(500).json({ error: err.message });
    }

  } else {
    return res.status(400).json({ error: 'Invalid action. Use "generate", "send", "send-note" or "send-link".' });
  }
};

function safeFilename(data) {
  return 'Invoice_ShineTheMentalist_' +
    (data.clientCompany || data.clientName || 'Client').replace(/\s+/g, '_') + '.pdf';
}

// Create a Stripe Checkout deposit link. Returns the URL, or null if Stripe isn't
// configured, the amount is invalid, or anything goes wrong (caller must tolerate null).
async function createStripeDepositLink(amountDollars, label, email, bookingId) {
  if (!process.env.STRIPE_SECRET_KEY || !(amountDollars > 0)) return null;
  const cents = Math.round(amountDollars * 100);
  if (cents < 50) return null; // Stripe minimum
  const base = 'https://shine-booking.vercel.app';
  const p = new URLSearchParams();
  p.append('mode', 'payment');
  p.append('success_url', base + '/payment-success.html');
  p.append('cancel_url', base + '/payment-success.html?canceled=1');
  if (email) p.append('customer_email', email);
  p.append('line_items[0][quantity]', '1');
  p.append('line_items[0][price_data][currency]', 'usd');
  p.append('line_items[0][price_data][unit_amount]', String(cents));
  p.append('line_items[0][price_data][product_data][name]', label || 'Event deposit');
  if (bookingId) {
    p.append('metadata[bookingId]', bookingId);
    p.append('metadata[type]', 'deposit');
    p.append('payment_intent_data[metadata][bookingId]', bookingId);
    p.append('payment_intent_data[metadata][type]', 'deposit');
  }
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + process.env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: p.toString()
  });
  const d = await r.json();
  if (!r.ok || d.error) { console.error('Stripe deposit link failed:', d.error && d.error.message); return null; }
  return d.url;
}

function formatGuests(g) {
  if (!g) return '';
  var s = String(g).trim();
  // If it's a plain number or starts with a digit, prefix "Approximately"
  if (/^[0-9]/.test(s) && !/approx/i.test(s)) return 'Approximately ' + s + ' people';
  // If it already says "approximately" just ensure "people" at end
  if (/approx/i.test(s) && !/people/i.test(s)) return s + ' people';
  return s;
}

function formatTimeRange(startTime, duration) {
  if (!startTime) return '';
  var start12 = fmt12h(startTime);
  if (!duration) return start12;
  // Parse start time to minutes
  var m = String(startTime).match(/([0-9]{1,2}):([0-9]{2})/);
  if (!m) return start12;
  var startMins = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  // Parse duration — supports "3 hours", "2.5 hours", "90 minutes", "1 hour 30 minutes"
  var durationMins = 0;
  var dStr = String(duration).toLowerCase();
  var hoursMatch = dStr.match(/([0-9.]+)\s*h/);
  var minsMatch  = dStr.match(/([0-9.]+)\s*m/);
  if (hoursMatch) durationMins += Math.round(parseFloat(hoursMatch[1]) * 60);
  if (minsMatch)  durationMins += parseInt(minsMatch[1], 10);
  if (durationMins === 0) return start12;
  var endMins = startMins + durationMins;
  var endH = Math.floor(endMins / 60) % 24;
  var endM = String(endMins % 60).padStart(2, '0');
  var endAmpm = endH >= 12 ? 'PM' : 'AM';
  endH = endH % 12 || 12;
  return start12 + ' – ' + endH + ':' + endM + ' ' + endAmpm;
}

function fmt12h(t) {
  if (!t) return '';
  const m = String(t).match(/([0-9]{1,2}):([0-9]{2})/);
  if (!m) return String(t);
  let h = parseInt(m[1], 10), min = m[2], ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + min + ' ' + ampm;
}

function buildInvoicePDF(data) {
  return new Promise(function(resolve, reject) {
    // Load logo
    var logoBuffer = null;
    try {
      var logoPath = path.join(process.cwd(), 'icons', 'logo.png');
      if (fs.existsSync(logoPath)) logoBuffer = fs.readFileSync(logoPath);
    } catch(e) {}

    var doc    = new PDFDocument({ margin: 50, size: 'LETTER' });
    var chunks = [];
    doc.on('data', function(c) { chunks.push(c); });
    doc.on('end',  function()  { resolve(Buffer.concat(chunks)); });
    doc.on('error', reject);

    var GOLD  = '#B8960C';
    var DARK  = '#1a1a2e';
    var GRAY  = '#6b7280';
    var LG    = '#f3f4f6';
    var WHITE = '#ffffff';

    // ── HEADER ────────────────────────────────────────────────────────────────
    if (logoBuffer) {
      doc.image(logoBuffer, 50, 36, { width: 62, height: 62 });
    }
    doc.font('Helvetica-Bold').fontSize(22).fillColor(DARK).text('Shine, The Mentalist', 122, 44);
    doc.font('Helvetica').fontSize(10).fillColor(GOLD).text('texasmentalist.com', 122, 71);
    doc.font('Helvetica-Bold').fontSize(28).fillColor(GOLD).text('INVOICE', 380, 44, { align:'right', width:182 });
    doc.moveTo(50,100).lineTo(562,100).lineWidth(2).strokeColor(GOLD).stroke();
    doc.moveTo(50,103).lineTo(562,103).lineWidth(0.5).strokeColor(DARK).stroke();

    // ── BILL TO / INVOICE META ────────────────────────────────────────────────
    var y = 122;
    doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('BILL TO', 50, y);
    doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('INVOICE DETAILS', 350, y, { align:'right', width:212 });
    y += 13;
    doc.font('Helvetica-Bold').fontSize(11).fillColor(DARK).text(data.clientCompany || data.clientName || '', 50, y);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(DARK).text('Invoice #: ' + (data.invoiceNumber || ''), 350, y, { align:'right', width:212 });
    y += 15;
    if (data.contactName) doc.font('Helvetica').fontSize(10).fillColor(DARK).text(data.contactName, 50, y);
    doc.font('Helvetica').fontSize(10).fillColor(DARK).text('Invoice Date: ' + (data.invoiceDate || ''), 350, y, { align:'right', width:212 });
    y += 14;
    if (data.clientCity) doc.font('Helvetica').fontSize(10).fillColor(DARK).text(data.clientCity, 50, y);
    doc.font('Helvetica-Bold').fontSize(10).fillColor(DARK).text('Due Date: ' + (data.dueDate || ''), 350, y, { align:'right', width:212 });
    y += 14;
    if (data.clientPhone) doc.font('Helvetica').fontSize(10).fillColor(DARK).text(data.clientPhone, 50, y);

    // ── EVENT DETAILS ─────────────────────────────────────────────────────────
    y += 28;
    doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('EVENT DETAILS', 50, y);
    y += 10;
    var eventRows = [
      ['Event',  data.eventName],
      ['Date',   data.eventDate],
      ['Time',   formatTimeRange(data.eventTime, data.duration)],
      ['Venue',  data.venue],
      ['Guests', formatGuests(data.guests)],
    ].filter(function(r) { return r[1]; });

    eventRows.forEach(function(row, i) {
      var ry = y + i * 22;
      doc.rect(50,ry,512,22).fillColor(i%2===0?LG:WHITE).fill();
      doc.rect(50,ry,512,22).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
      doc.font('Helvetica-Bold').fontSize(10).fillColor(DARK).text(row[0], 58, ry+6);
      doc.font('Helvetica').fontSize(10).fillColor(DARK).text(row[1], 200, ry+6);
    });

    // ── SERVICES TABLE ────────────────────────────────────────────────────────
    y += eventRows.length * 22 + 20;
    doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('SERVICES', 50, y);
    y += 10;
    doc.rect(50,y,512,22).fillColor(DARK).fill();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(WHITE)
       .text('Description',58,y+6).text('Details',210,y+6)
       .text('Amount',468,y+6,{align:'right',width:86});
    y += 22;
    (data.lineItems || []).forEach(function(item) {
      var dh = doc.heightOfString(item.description||'',{width:140,fontSize:10});
      var th = doc.heightOfString(item.details||'',{width:240,fontSize:10});
      var rh = Math.max(dh,th)+16;
      doc.rect(50,y,512,rh).fillColor(WHITE).fill();
      doc.rect(50,y,512,rh).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
      doc.font('Helvetica-Bold').fontSize(10).fillColor(DARK).text(item.description||'',58,y+8,{width:140});
      doc.font('Helvetica').fontSize(10).fillColor(DARK).text(item.details||'',210,y+8,{width:240});
      var itemAmt = Number(item.amount||0);
      doc.font('Helvetica').fontSize(10).fillColor(DARK)
         .text((itemAmt<0?'-$':'$')+Math.abs(itemAmt).toLocaleString(),468,y+8,{align:'right',width:86});
      y += rh;
    });

    // Total
    doc.rect(50,y,512,28).strokeColor(GOLD).lineWidth(1.5).stroke();
    doc.font('Helvetica-Bold').fontSize(13).fillColor(DARK).text('TOTAL',350,y+8);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(GOLD)
       .text('$'+Number(data.total||0).toLocaleString(),468,y+8,{align:'right',width:86});
    y += 28;

    var dep    = data.depositPercent || 50;
    var depAmt = Math.round((data.total||0)*dep/100).toLocaleString();
    var fullPay = dep >= 100;
    doc.font('Helvetica').fontSize(8.5).fillColor(GRAY)
       .text(fullPay
              ? '* Full payment ($'+Number(data.total||0).toLocaleString()+') is due on or before the event date'+(data.eventDate ? ' ('+data.eventDate+')' : '')+'.'
              : '* A '+dep+'% deposit ($'+depAmt+') is required to secure the date. Remaining balance due on or before '+(data.eventDate||'.')+'.',
             50, y+8, {width:512});
    y += 28;
    doc.moveTo(50,y+8).lineTo(562,y+8).lineWidth(1).strokeColor(GOLD).stroke();
    doc.moveTo(50,y+11).lineTo(562,y+11).lineWidth(0.3).strokeColor(DARK).stroke();

    // ── PAGE 2: 3-COLUMN PAYMENT INFO ────────────────────────────────────────
    doc.addPage();
    var col1=50, col2=230, col3=400, colW=160;

    doc.font('Helvetica-Bold').fontSize(11).fillColor(DARK)
       .text('Payment Methods',col1,60)
       .text('Payment Terms',  col2,60)
       .text('Questions?',     col3,60);

    [col1,col2,col3].forEach(function(x) {
      doc.moveTo(x,76).lineTo(x+colW,76).lineWidth(1).strokeColor(GOLD).stroke();
    });

    // Col 1 — Payment Methods. Lead with the check details an AP department needs
    // (exactly what to write on the cheque), then the digital options -- unless
    // paymentMode is 'corporate', in which case personal P2P apps (Zelle/Venmo/
    // PayPal) are dropped entirely: check + a card/online link is what corporate
    // AP departments expect and can actually process.
    var isCorporatePay = data.paymentMode === 'corporate';
    var REMIT_ADDRESS = '230 Carrack Dr\nRound Rock, TX 78681';  // remit-to mailing address printed as "Mail check to:"
    var remit = data.remitAddress || REMIT_ADDRESS;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text('Pay by check', col1, 88);
    doc.font('Helvetica').fontSize(9).fillColor(DARK).text('Pay to the order of:', col1, 101);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text('Shine Thankappan', col1, 112);
    doc.font('Helvetica').fontSize(9).fillColor(DARK).text('Memo: Invoice ' + (data.invoiceNumber || ''), col1, 125);
    var yc = 138;
    if (remit) {
      doc.font('Helvetica').fontSize(9).fillColor(DARK).text('Mail check to:', col1, yc); yc += 11;
      String(remit).split('\n').forEach(function (ln) { doc.font('Helvetica').fontSize(9).fillColor(DARK).text(ln, col1, yc); yc += 11; });
    }
    yc += 4;

    var depAmtRaw = Math.round((data.total || 0) * dep / 100);
    var payDue = fullPay ? Math.round(data.total || 0) : depAmtRaw;

    if (!isCorporatePay) {
      doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('Also: Zelle 2020shine@gmail.com  |  Cash', col1, yc, { width: colW });
      yc += 12;

      // Venmo/PayPal as clickable links (they're manual, no-fee-to-Shine transfers,
      // so they link to the plain deposit amount, not the Stripe-surcharge-inflated
      // one below). Zelle/Cash have no equivalent deep-link format, so stay as text.
      var venmoUrl  = 'https://venmo.com/Shine-Thankappan?txn=pay&amount=' + payDue + '&note=' + encodeURIComponent('Deposit — ' + (data.eventName || 'event'));
      var paypalUrl = 'https://paypal.me/ShineT/' + payDue;
      var venmoText = 'Venmo (tap to pay)';
      var venmoH = doc.heightOfString(venmoText, { width: colW, fontSize: 8 });
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#1a7f5a').text(venmoText, col1, yc, { width: colW });
      doc.link(col1, yc, colW, venmoH, venmoUrl);
      yc += venmoH + 2;
      var paypalText = 'PayPal (tap to pay)';
      var paypalH = doc.heightOfString(paypalText, { width: colW, fontSize: 8 });
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#1a7f5a').text(paypalText, col1, yc, { width: colW });
      doc.link(col1, yc, colW, paypalH, paypalUrl);
      yc += paypalH + 2;
    }

    // Clickable "pay by card online" link — only when this PDF is tied to a real
    // booking (invoice-view.html needs a bookingId to look up live payment status).
    // Previously this option only existed in the emailed HTML button, never in the
    // PDF itself, so a client who only had the attachment had no card option at all.
    if (data.bookingId) {
      yc += 4;
      var payUrl = 'https://shine-booking.vercel.app/invoice-view.html?bid=' + encodeURIComponent(data.bookingId) + '&d=' + encodeURIComponent(JSON.stringify(data));
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#1a7f5a').text('Pay by card online (view invoice)', col1, yc, { width: colW });
      doc.link(col1, yc, colW, 11, payUrl);
    } else if (isCorporatePay) {
      doc.font('Helvetica').fontSize(8).fillColor(GRAY).text('Online payment: a secure payment link will be provided separately.', col1, yc, { width: colW });
    }

    // Col 2 — Payment Terms (full payment vs deposit + balance)
    doc.font('Helvetica').fontSize(9).fillColor(DARK);
    if (fullPay) {
      doc.text('Full payment due on or before the event date.', col2, 88, { width: colW })
         .text('Cancellation policy per agreement.',            col2, 124, { width: colW });
    } else {
      doc.text(dep + '% deposit due upon booking.',     col2, 88)
         .text('Balance due on day of performance.',    col2, 104)
         .text('Cancellation policy per agreement.',    col2, 120);
    }

    // Col 3 — Questions
    doc.font('Helvetica').fontSize(9).fillColor(DARK)
       .text('texasmentalist.com',  col3,88)
       .text('shine@texasmentalist.com', col3,104)
       .text('+1 (737) 271-5308',   col3,120);

    doc.font('Helvetica').fontSize(10).fillColor(GRAY)
       .text('Thank you for choosing Shine, The Mentalist. Looking forward to an unforgettable evening!',
             50,250,{align:'center',width:512});
    doc.moveTo(50,274).lineTo(562,274).lineWidth(1).strokeColor(GOLD).stroke();

    doc.end();
  });
}
