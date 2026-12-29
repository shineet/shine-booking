import { tokenValid } from '../lib/dashboard-token.js';
import { isInternal } from '../lib/internal-key.js';
import { claudeText } from '../lib/claude-text.js';
import { threadHeaders, lastInboundMessageId } from '../lib/email-thread.js';

/// Who the client copied on their last email to us, or null.
async function lastInboundCc(clientId) {
  if (!clientId) return null;
  try {
    const r = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/messages` +
      `?client_id=eq.${clientId}&channel=eq.email&direction=eq.inbound` +
      `&cc_address=not.is.null&select=cc_address&order=created_at.desc&limit=1`,
      { headers: { apikey: process.env.SUPABASE_SECRET_KEY,
                   Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}` } });
    const rows = await r.json();
    const cc = Array.isArray(rows) && rows[0] ? rows[0].cc_address : null;
    return cc && String(cc).trim() ? String(cc).trim() : null;
  } catch (e) {
    // Copying people in is a courtesy; failing to send is not.
    console.error('lastInboundCc failed:', e.message);
    return null;
  }
}

function normalizePhone(phone) {
  if (!phone) return phone;
  // Strip everything except digits and leading +
  var digits = phone.replace(/[^\d]/g, '');
  // If 10 digits, add +1
  if (digits.length === 10) return '+1' + digits;
  // If 11 digits starting with 1, add +
  if (digits.length === 11 && digits[0] === '1') return '+' + digits;
  // Already has +, return cleaned
  if (phone.trim().startsWith('+')) return '+' + digits;
  return phone;
}

// How the first-contact message should acknowledge where the lead came from.
// Platform leads (Bark, GigSalad, etc.) posted a public request, so we say how
// we got their details. Website/direct/referral leads came to us, so we thank
// them for reaching out and never claim we "found" them somewhere.
function firstContactSourceLine(leadSource) {
  const raw = (leadSource || '').trim();
  const s = raw.toLowerCase();
  const direct = ['', 'website', 'website form', 'website inquiry', 'direct', 'referral'];
  if (direct.includes(s)) {
    const how = s === 'referral' ? 'through a referral' : 'directly through my website';
    return `- This lead reached out to me ${how}. Open by warmly thanking them for contacting me directly. Do NOT say I "found" or "got their details from" any platform.`;
  }
  if (s === 'direct mail') {
    return `- Keep the opening a warm, direct hello. Do NOT claim I found their request on a platform, and do NOT thank them for contacting me (they did not reach out to me).`;
  }
  return `- I came across this lead's request on ${raw}. Early in the email, naturally mention that I saw their request on ${raw} (that is how I got their details), then continue warmly.`;
}

// First-contact EMAIL prompt. Shared by the default (web) send path and the
// native 'first-contact' generation below, so both channels stay identical.
function buildEmailPrompt(clientName, eventType, leadSource) {
  return `Write a warm, professional first contact email for this lead:
Name: ${clientName}
Event: ${eventType}
Lead source: ${leadSource || 'unknown'}

Rules:
- Write as Shine, The Mentalist in first person — never say "Shine will" or refer to yourself in third person
- Friendly and personal, use their first name
${firstContactSourceLine(leadSource)}
- 2-3 short paragraphs
- Mention you do 45-60 min interactive mentalism and magic shows
- Tell them you'd love to be part of their ${eventType}
- Ask ONE natural question about their venue or what kind of atmosphere they're going for
- Do NOT ask about date, number of guests, or pricing
- Signature must be exactly:
  Shine, The Mentalist
  +1 (737) 271-5308
  www.texasmentalist.com
- First line must be: Subject: [subject line]
- Then blank line
- Then email body`;
}

// First-contact SMS system prompt. Canonical copy lives here so the native app
// does not carry the brand voice in Swift; the web index.html still has its own
// copy for now and should be pointed at this mode when it is retired.
const FIRST_CONTACT_SMS_SYSTEM = `You are writing a first-contact SMS on behalf of Shine, The Mentalist (www.texasmentalist.com) — a professional mentalism and magic show performer in Texas.

Write in Shine's voice — warm, intriguing, not salesy. The client got reached out to by multiple performers — the goal is to spark curiosity and get a reply, not to close the deal.

Follow this structure:
1. "Hi [First name]!"
2. Acknowledge how the lead came in, based on the "Lead source" line in the details:
   - If it is a platform where they posted a request (Bark, GigSalad, TheBash, Thumbtack, Instagram, WhatsApp, or any named app/site): "This is Shine — got your details from [that platform]."
   - If it is my own website, a direct inquiry, or a referral: do NOT say "got your details from" anything. Instead warmly thank them for reaching out directly, e.g. "This is Shine — thanks so much for reaching out to me directly!"
3. The intrigue hook — one or two sentences that describe what Shine does in a way that creates genuine curiosity. Sell the whole experience, never one trick: incredible mind reading, visual magic and moments that seem impossible, with the guests part of it and plenty of laughter. Base it on: "My shows bring together incredible mind reading, visual magic and moments that seem absolutely impossible, and your guests become part of it, not just an audience." Adapt naturally to the event type. Keep it vivid and specific — avoid generic phrases like "fun show" or "great entertainment".
4. "Do you have a few minutes to chat today or tomorrow?"
5. Signature, on its own line at the very end, website after the name so they can check it out: "- Shine, The Mentalist | +1 (737) 271-5308 | www.texasmentalist.com"

Rules:
- Use only the client's first name in the greeting
- Use the "Lead source" from the details to decide step 2. A website/direct/referral lead is someone who came to me, so thank them for reaching out; never tell them I "got their details from" my own website.
- Do NOT include a review link in the first message
- Do NOT mention pricing
- Keep it concise and punchy — readable in one glance on a phone screen
- Return ONLY the SMS text, nothing else. No quotes, no commentary.`;

async function anthropicMessage(payload) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error.message);
  return claudeText(data);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dashboard-token');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  // Every mode sends texts or emails from Shine's number and mailbox, or spends his Anthropic key, so only the
  // signed-in app (x-dashboard-token, which BookingAPI attaches to every request) or our own server may call it.
  // 2026-12-28 audit: this endpoint used to accept anyone.
  if (!tokenValid(req.headers['x-dashboard-token'] || req.body?.token) && !isInternal(req)) {
    res.status(401).json({ error: 'Unauthorized' }); return;
  }

  const mode = req.query.mode || 'default';

  // ── First-contact generation (native app) ─────────────────────────────────
  // Builds BOTH the SMS and the email server-side from the lead's fields, so
  // the native app never carries the prompt. Returns the drafts for review; the
  // actual send goes through the default mode below with smsOverride/emailOverride.
  if (req.body.action === 'first-contact') {
    try {
      const { clientName, eventType, venue, otherEntertainment, leadSource, eventDate, guests, notes } = req.body;
      if (!clientName || !eventType) { res.status(400).json({ error: 'clientName and eventType are required' }); return; }

      const smsUser = `New lead:
Name: ${clientName}
Event: ${eventType || 'not specified'}
Date: ${eventDate || 'not specified'}
Guests: ${guests || 'not specified'}
Venue: ${venue || 'not specified'}
Other entertainment: ${otherEntertainment || 'not specified'}
Lead source: ${leadSource || 'unknown'}
Notes: ${notes || 'none'}`;

      const [smsMessage, emailFull] = await Promise.all([
        anthropicMessage({ model: 'claude-sonnet-5', max_tokens: 200,
          system: FIRST_CONTACT_SMS_SYSTEM, messages: [{ role: 'user', content: smsUser }] }),
        anthropicMessage({ model: 'claude-sonnet-5', max_tokens: 500,
          messages: [{ role: 'user', content: buildEmailPrompt(clientName, eventType, leadSource) }] }),
      ]);

      const emailLines = emailFull.split('\n');
      const emailSubject = emailLines[0].replace('Subject:', '').trim();
      const emailBody = emailLines.slice(2).join('\n').trim();

      res.status(200).json({ smsMessage: smsMessage.trim(), emailSubject, emailBody });
    } catch (e) {
      console.error('first-contact error:', e);
      res.status(500).json({ error: e.message });
    }
    return;
  }

  // ── Compose mode (free-form send) ─────────────────────────────────────────
  if (req.body.action === 'compose') {
    try {
      const { clientId, channel, toPhone, toEmail, subject } = req.body;
      let body = req.body.body;
      // Declared out here, not inside the email branch: the message row below
      // is written for BOTH channels and reads it, and a const scoped to the
      // branch throws a ReferenceError on every SMS send.
      let ccList = null;
      // One opt-out list (2026-12-28 audit): never text or email someone who asked not to be contacted.
      {
        const { optedOut } = await import('../lib/opt-out.js');
        if ((channel === 'sms' || channel === 'email') && await optedOut({ phone: toPhone, email: toEmail, channel })) {
          res.status(409).json({ error: `Not sent: they asked not to be contacted by ${channel === 'email' ? 'email' : 'text'}.` }); return;
        }
      }
      if (channel === 'sms' && toPhone) {
        // Twilio hard-rejects any SMS body over 1600 chars -- truncate defensively
        // rather than let the send below fail on something Shine typed/edited.
        if (body && body.length > 1550) body = body.slice(0, 1550).trim() + '…';
        const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
          method: 'POST',
          headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: normalizePhone(toPhone), Body: body }).toString()
        });
        const d = await r.json();
        if (d.status === 'failed' || d.error_code) throw new Error(d.message || 'SMS failed');
      } else if (channel === 'email' && toEmail) {
        ccList = await lastInboundCc(clientId);
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine, The Mentalist <shine@texasmentalist.com>',
            to: toEmail,
            // Whoever the client copied stays copied.
            //
            // A reply approved from the Replies queue already carried the CC
            // list forward; a message composed in the app did not, and dropped
            // it silently. On a corporate booking that is the wrong way round:
            // Christian Cline copied three people from his committee precisely
            // so they would see the exchange, and answering him alone quietly
            // cuts them out of their own event.
            //
            // Taken from the client's last inbound email rather than passed in,
            // so it is right whether the reply is written today or next week.
            ...(ccList ? { cc: ccList.split(',').map((x) => x.trim()).filter(Boolean) } : {}),
            subject: subject || 'Message from Shine, The Mentalist',
            text: body,
            // Composed in the app, often days after their last email, so this
            // reads the id off the conversation. Empty for a first contact,
            // which spreads harmlessly.
            headers: threadHeaders(await lastInboundMessageId(clientId))
          })
        });
        const resendData = await resendRes.json();
        if (!resendData.id) throw new Error(resendData.message || 'Email failed to send');
      }
      if (clientId) {
        const now = new Date().toISOString();
        const clientPatch = { last_activity: now };
        // A manual send is still real contact -- move the lead off "new" so the
        // dashboard stops offering "Generate & send first message" for someone
        // who's already been messaged (that button only checks status === 'new').
        try {
          const clientRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}&select=status&limit=1`, {
            headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` }
          });
          const clientRows = await clientRes.json();
          if (Array.isArray(clientRows) && clientRows[0] && clientRows[0].status === 'new') {
            clientPatch.status = 'chatting';
          }
        } catch (e) { console.error('Compose status-check failed:', e.message); }
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify(clientPatch)
        });
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify({
            client_id: clientId,
            channel,
            direction: 'outbound',
            content: body,
            status: 'sent',
            to_address: channel === 'email' ? toEmail : normalizePhone(toPhone),
            email_subject: channel === 'email' ? (subject || null) : null,
            // Kept on the row so the conversation shows who else saw it, and so
            // the NEXT reply inherits the same list rather than narrowing the
            // thread one message at a time.
            cc_address: channel === 'email' ? (ccList || null) : null,
            created_at: now
          })
        });
      }
      return res.status(200).json({ success: true });
    } catch(e) {
      return res.status(500).json({ error: e.message });
    }
  }

  if (mode === 'pricing') {
    try {
      const { clientId, clientName, phone, email, lastChannel, pricingLink, customSubject, customBody } = req.body;
      // Optional hand-edited wording from the app's review step. Absent = the default text, unchanged.
      const edited = typeof customBody === 'string' && customBody.trim() ? customBody.trim() : null;
      const emailSubject = typeof customSubject === 'string' && customSubject.trim() ? customSubject.trim() : 'My show packages & pricing';
      const message = edited || `Hi! Here are my show packages and pricing: ${pricingLink} — Shine, The Mentalist`;
      const emailText = edited || `Hi ${clientName},\n\nHere's a link to my packages and pricing — you can view all three options and what's included:\n\n${pricingLink}\n\nFeel free to reach out if you have any questions!\n\nShine, The Mentalist\n+1 (737) 271-5308\nwww.texasmentalist.com`;
      let sent = false;
      const channel = lastChannel || (phone ? 'sms' : 'email');
      // Send via SMS if that's the channel they used
      if (channel === 'sms' && phone) {
        const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
        const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
        const twilioRes = await fetch(twilioUrl, {
          method: 'POST',
          headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: normalizePhone(phone), Body: message }).toString()
        });
        const twilioData = await twilioRes.json();
        if (!twilioData.error_code) sent = true;
      }
      // Send via email if that's the channel they used
      if (channel === 'email' && email) {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
          body: JSON.stringify({
            from: 'Shine, The Mentalist <shine@texasmentalist.com>',
            to: email,
            bcc: ['shinethementalist@gmail.com'],
            subject: emailSubject,
            text: emailText
          })
        });
        const resendData = await resendRes.json();
        if (resendData.id) sent = true;
      }
      // Update Supabase status
      if (clientId) {
        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'apikey': process.env.SUPABASE_SECRET_KEY,
            'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
          },
          body: JSON.stringify({
            status: 'pricing_sent',
            notes: `Pricing link sent: ${pricingLink}`,
            last_activity: new Date().toISOString()
          })
        });

        // Log the actual message that went out so it shows up in the conversation
        // thread -- this was missing entirely before, which is exactly why a real,
        // successfully-sent pricing text looked like it never happened and got
        // sent again manually as a duplicate.
        if (sent) {
          try {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'apikey': process.env.SUPABASE_SECRET_KEY,
                'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
              },
              body: JSON.stringify([{
                client_id: clientId,
                channel,
                direction: 'outbound',
                content: channel === 'email' ? emailText : message,
                status: 'sent',
                to_address: channel === 'email' ? email : phone,
                email_subject: channel === 'email' ? emailSubject : null
              }])
            });
          } catch (logErr) {
            console.error('Pricing message log failed:', logErr.message);
          }
        }
      }
      res.status(200).json({ sent, channel, pricingLink });
    } catch(e) {
      console.error('Send pricing error:', e);
      res.status(500).json({ error: e.message });
    }
    return;
  }

  // Default mode: generate AI first-contact messages, send them, and create the client record
  try {
    const { toPhone, toEmail, clientName, eventType, venue, otherEntertainment, pricingType, prices, leadSource, eventDate, guests, smsOverride, emailOverride, existingClientId, ...claudeBody } = req.body;

    // Step 1: Claude writes SMS (or use override)
    let smsMessage = smsOverride;
    if (!smsMessage) {
      const claudeResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify(claudeBody)
      });
      const claudeData = await claudeResponse.json();
      if (claudeData.error) throw new Error(claudeData.error.message);
      smsMessage = claudeText(claudeData);
    }

    // Step 2: Claude writes email (or use override)
    let emailSubject = '';
    let emailBody = '';

    if (emailOverride) {
      const lines = emailOverride.split('\n');
      emailSubject = lines[0].replace('Subject:', '').trim();
      emailBody = lines.slice(2).join('\n').trim();
    } else {
      const emailPrompt = buildEmailPrompt(clientName, eventType, leadSource);

      const emailResponse = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-sonnet-5',
          max_tokens: 500,
          messages: [{ role: 'user', content: emailPrompt }]
        })
      });
      const emailData = await emailResponse.json();
      const emailFull = claudeText(emailData);
      const emailLines = emailFull.split('\n');
      emailSubject = emailLines[0].replace('Subject:', '').trim();
      emailBody = emailLines.slice(2).join('\n').trim();
    }

    // Step 3: Send SMS via Twilio
    let smsSent = false;
    if (toPhone) {
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
      const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
      const smsBody = new URLSearchParams({
        From: process.env.TWILIO_FROM,
        To: normalizePhone(toPhone),
        Body: smsMessage
      });
      const twilioResponse = await fetch(twilioUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${twilioAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: smsBody.toString()
      });
      const twilioData = await twilioResponse.json();
      if (!twilioData.error_code) smsSent = true;
    }

    // Step 4: Send email via Resend
    let emailSent = false;
    if (toEmail) {
      const resendResponse = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.RESEND_KEY}`
        },
        body: JSON.stringify({
          from: 'Shine, The Mentalist <shine@texasmentalist.com>',
          to: toEmail,
          subject: emailSubject,
          text: emailBody
        })
      });
      const resendData = await resendResponse.json();
      if (resendData.id) emailSent = true;
    }

    // Step 5: Save client to Supabase
    let clientId = null;
    if (toPhone || toEmail) {
      const clientPayload = {
        name: clientName,
        phone: normalizePhone(toPhone) || null,
        email: toEmail || null,
        event_type: eventType,
        venue: venue || null,
        other_entertainment: otherEntertainment || null,
        lead_source: leadSource || null,
        event_date: eventDate || null,
        guests: guests || null,
        pricing_type: pricingType || 'standard',
        custom_price_deluxe: prices?.deluxe || null,
        custom_price_signature: prices?.signature || null,
        custom_price_premium: prices?.premium || null,
        last_activity: new Date().toISOString()
      };

      if (existingClientId) {
        // Update the existing record (e.g. messaging a previously-saved lead for the first time)
        // rather than creating a duplicate. Status moves on from 'new' since first contact is happening now.
        clientPayload.status = 'chatting';
        const updateRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${existingClientId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'apikey': process.env.SUPABASE_SECRET_KEY,
            'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
            'Prefer': 'return=representation'
          },
          body: JSON.stringify(clientPayload)
        });
        const updateData = await updateRes.json();
        if (updateData[0]?.id) clientId = updateData[0].id;
      } else {
        clientPayload.status = 'new';
        const supabaseRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'apikey': process.env.SUPABASE_SECRET_KEY,
            'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
            'Prefer': 'return=representation'
          },
          body: JSON.stringify(clientPayload)
        });
        const supabaseData = await supabaseRes.json();
        if (supabaseData[0]?.id) clientId = supabaseData[0].id;
      }

      if (clientId) {
        // Save whichever outbound message(s) actually went out -- previously this
        // only ever logged an SMS row even when the send was email-only (or both),
        // so the email content/subject was invisible in the conversation thread.
        const firstContactLogRows = [];
        if (toPhone) {
          firstContactLogRows.push({
            client_id: clientId, channel: 'sms', direction: 'outbound',
            content: smsMessage, status: smsSent ? 'sent' : 'failed', to_address: normalizePhone(toPhone)
          });
        }
        if (toEmail) {
          firstContactLogRows.push({
            client_id: clientId, channel: 'email', direction: 'outbound',
            content: emailBody, status: emailSent ? 'sent' : 'failed', to_address: toEmail, email_subject: emailSubject
          });
        }
        if (firstContactLogRows.length) {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'apikey': process.env.SUPABASE_SECRET_KEY,
              'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
            },
            body: JSON.stringify(firstContactLogRows)
          });
        }
      }
    }

    res.status(200).json({ smsMessage, emailSubject, emailBody, smsSent, emailSent, clientId });

  } catch(e) {
    res.status(500).json({ error: { message: e.message } });
  }
}
