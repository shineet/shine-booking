import { claudeText } from '../lib/claude-text.js';
import { coachReply, saveCoach } from '../lib/reply-coach.js';
import { notifyNewReply } from '../lib/apns.js';
import { storeTwilioMedia, signedMediaUrl } from '../lib/message-media.js';

// Last 10 digits of any phone format — used to match an inbound E.164 number
// against client records that may have been stored in a non-normalized format.
function last10(phone) {
  if (!phone) return '';
  const d = String(phone).replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}

// Placeholder name for a lead who has only ever texted, so there is no name to
// use yet. Formatted rather than raw E.164 because it sits in the dashboard's
// name column and gets read at a glance: "+1 512-589-3082", not "+15125893082".
// Falls back to the raw string for anything that is not a US 10 or 11 digit
// number, since a short code or an international sender should still produce a
// usable row rather than an insert that fails.
function displayNameForNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  if (ten.length !== 10) return String(phone || 'Unknown sender');
  return `+1 ${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`;
}

// Cheap keyword guard so the personal-phone-forward path (below) doesn't fire an extra
// Claude call on every ordinary reply — only worth checking when the recent thread
// actually mentions a call/talk together with a day or time.
function looksLikeSchedulingTalk(text) {
  const t = String(text || '').toLowerCase();
  const hasCallWord = /\b(call|talk|chat|meet|meeting|phone)\b/.test(t);
  const hasTimeWord = /\b(tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|noon|midnight)\b/.test(t)
    || /\d{1,2}(:\d{2})?\s*(am|pm)\b/.test(t);
  return hasCallWord && hasTimeWord;
}

// Used on the personal-phone-forward path, where Shine types his own reply and there's
// no AI drafting call already happening to piggyback the [CALL_SCHEDULED] marker onto
// (that path is handled inline further down, in the main Claude reply call). Runs a
// small standalone Claude call over the recent thread to catch the same "date + time
// mutually confirmed" case when Shine is the one who typed the confirmation himself.
async function detectAndSaveCallSuggestion(clientId, supaHeaders) {
  if (!clientId) return;
  try {
    const histRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${clientId}&channel=eq.sms&order=created_at.desc&limit=10&select=direction,content`,
      { headers: supaHeaders }
    );
    const histRows = await histRes.json();
    if (!Array.isArray(histRows) || !histRows.length) return;
    const lines = histRows.reverse().map(m => (m.direction === 'inbound' ? 'THEM: ' : 'SHINE: ') + String(m.content || '').replace(/\s+/g, ' ').trim());
    const convoText = lines.join('\n');
    if (!looksLikeSchedulingTalk(convoText)) return;

    const today = new Date().toISOString().slice(0, 10);
    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 60,
        system: `Today's date is ${today}. You are scanning a text conversation to check whether a specific date AND a specific time have been mutually confirmed by both people for a phone call or meeting (NOT the actual event/performance date itself). Resolve relative dates ("tomorrow", "Thursday") against today's date. If both a date and time are clearly settled by both sides, respond with EXACTLY this and nothing else: [CALL_SCHEDULED: YYYY-MM-DD|H:MM AM/PM|short title]. Otherwise respond with exactly: NONE`,
        messages: [{ role: 'user', content: convoText }]
      })
    });
    const claudeData = await claudeRes.json();
    const text = claudeData?.content?.[0]?.text || '';
    const match = text.match(/\[CALL_SCHEDULED:\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^\]|]+?)\s*\|\s*([^\]]+?)\s*\]/);
    if (match) {
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}`, {
        method: 'PATCH',
        headers: { ...supaHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ calendar_suggestion: { date: match[1], time: match[2].trim(), title: match[3].trim() } })
      });
    }
  } catch(e) {
    console.error('Call suggestion detection failed:', e.message);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Content-Type', 'text/xml');
    res.status(200).send('<Response></Response>');
    return;
  }

  try {
    const { From, Body } = req.body;

    // ── Picture messages ────────────────────────────────────────────────────
    //
    // Twilio reports media in NumMedia / MediaUrl0..N, and this handler read
    // neither. Two things followed, both silent:
    //
    //   1. A photo with no caption has an empty Body, so the guard below
    //      returned an empty response and did NOTHING -- not stored, not
    //      forwarded, no reply. A client sending thank-you photos after a show
    //      got silence, and Shine never learned they had sent anything.
    //   2. A photo WITH a caption stored and forwarded the caption alone, so
    //      nothing anywhere said pictures had come with it.
    //
    // The media itself was never lost -- Twilio keeps it -- but you have to
    // already know to go looking, which is what made this dangerous.
    const media = [];
    const numMedia = parseInt(req.body.NumMedia || '0', 10) || 0;
    for (let i = 0; i < numMedia && i < 10; i++) {   // Twilio's own cap is 10
      const url = req.body[`MediaUrl${i}`];
      if (url) media.push({ url, type: req.body[`MediaContentType${i}`] || '' });
    }
    const bodyText = String(Body || '').trim();
    // Media with no words at all. Worth its own name: it is the case that used
    // to vanish, and the case where there is nothing for the AI to answer.
    const mediaOnly = !bodyText && media.length > 0;

    // Names what arrived, in the message body itself rather than a new column,
    // so it shows up in the app, in the forward and in the AI's context with no
    // migration. Same approach as email attachments in api/email-reply.js.
    function describeMedia(list) {
      if (!list.length) return '';
      const pics = list.filter(m => m.type.startsWith('image/')).length;
      const vids = list.filter(m => m.type.startsWith('video/')).length;
      const other = list.length - pics - vids;
      const parts = [];
      if (pics) parts.push(`${pics} photo${pics === 1 ? '' : 's'}`);
      if (vids) parts.push(`${vids} video${vids === 1 ? '' : 's'}`);
      if (other) parts.push(`${other} file${other === 1 ? '' : 's'}`);
      return parts.join(' and ');
    }
    const mediaNote = media.length ? `📷 Sent ${describeMedia(media)}` : '';
    const messageText = [bodyText, mediaNote].filter(Boolean).join('\n\n');

    if (!From || (!bodyText && !media.length)) {
      res.setHeader('Content-Type', 'text/xml');
      res.status(200).send('<Response></Response>');
      return;
    }

    // Shared Supabase auth headers -- hoisted above the personal-phone branch below
    // since that branch also needs Supabase access (message log + call detection).
    const supaHeaders = { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` };

    // If Shine is replying from his personal phone, route to the last forwarded client
    if (From === '+16128657681') {
      // Carrier opt-out/opt-in keywords (STOP, START, HELP, ...) are handled by the
      // carrier/Twilio for the sender's own number and mean nothing to a client. If
      // Shine texts one on its own (e.g. testing opt-out), do NOT relay it to the
      // last client -- otherwise a stray "START"/"STOP" lands in their thread.
      // A picture Shine sends to his own Twilio number has no text to relay,
      // and relaying a blank message to the last client would be worse than
      // doing nothing. Sending a client a photo is not a flow that exists yet.
      if (!bodyText) {
        res.setHeader('Content-Type', 'text/xml');
        res.status(200).send('<Response></Response>');
        return;
      }
      const KEYWORD = /^(stop|stopall|unstop|unsubscribe|cancel|end|quit|start|yes|no|help|info)$/i;
      if (KEYWORD.test(String(Body).trim())) {
        res.setHeader('Content-Type', 'text/xml');
        res.status(200).send('<Response></Response>');
        return;
      }
      try {
        const settingsRes = await fetch(
          `${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1&select=last_forwarded_sms_phone,last_forwarded_sms_client_id`,
          { headers: supaHeaders }
        );
        const settings = await settingsRes.json();
        const lastPhone    = settings[0]?.last_forwarded_sms_phone || null;
        const lastClientId = settings[0]?.last_forwarded_sms_client_id || null;

        if (lastPhone) {
          const twilioUrl  = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
          const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');

          await fetch(twilioUrl, {
            method: 'POST',
            headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: lastPhone, Body }).toString()
          });

          if (lastClientId) {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
              method: 'POST',
              headers: { ...supaHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify([{
                client_id: lastClientId, channel: 'sms', direction: 'outbound',
                content: Body, status: 'sent', to_address: lastPhone
              }])
            });
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${lastClientId}`, {
              method: 'PATCH',
              headers: { ...supaHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'sms' })
            });
            // Shine may have just typed the confirmation himself (e.g. "Yes 12 works for
            // me") -- the AI reply path below never runs on this branch, so check here too.
            await detectAndSaveCallSuggestion(lastClientId, supaHeaders);
          }
        }
      } catch(e) {
        console.error('Shine personal reply forward failed:', e.message);
      }
      res.setHeader('Content-Type', 'text/xml');
      res.status(200).send('<Response></Response>');
      return;
    }

    // Look up client in Supabase — failure safe.
    // Inbound Twilio `From` is E.164 (+1XXXXXXXXXX). Older client records may have been
    // saved in a non-normalized format (e.g. "(610) 908-6678"), so an exact match can miss.
    // Match on the last 10 digits as a fallback, then self-heal the stored phone to E.164.
    const fromDigits = last10(From);
    let client = null;
    try {
      const exactRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/clients?phone=eq.${encodeURIComponent(From)}&order=created_at.desc&limit=1`,
        { headers: supaHeaders }
      );
      const exact = await exactRes.json();
      client = Array.isArray(exact) ? (exact[0] || null) : null;

      // Fallback: scan and match by last 10 digits (handles legacy/unnormalized formats)
      if (!client && fromDigits) {
        const allRes = await fetch(
          `${process.env.SUPABASE_URL}/rest/v1/clients?select=*&order=created_at.desc`,
          { headers: supaHeaders }
        );
        const all = await allRes.json();
        if (Array.isArray(all)) client = all.find(c => last10(c.phone) === fromDigits) || null;
      }

      // Self-heal: rewrite a matched-but-misformatted phone to E.164 so future lookups hit the fast path
      if (client && client.phone !== From && last10(client.phone) === fromDigits) {
        try {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
            method: 'PATCH',
            headers: { ...supaHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone: From })
          });
          client.phone = From;
        } catch(healErr) { console.error('Phone self-heal failed:', healErr.message); }
      }
    } catch(e) {
      console.error('Supabase lookup failed:', e.message);
    }

    // Cold inbound (never messaged from the app) — capture the lead so it still shows in the dashboard
    if (!client) {
      try {
        const createRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
          method: 'POST',
          headers: { ...supaHeaders, 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
          body: JSON.stringify([{
            // clients.name is NOT NULL and a cold text carries no name, so this
            // insert MUST supply one. Leaving it out is what lost Stuti's
            // birthday-party enquiry on 2026-08-20 and Joe P.'s before it:
            // Postgres rejected the row with 23502, client stayed null, and the
            // lead never reached the dashboard.
            //
            // The number is the right placeholder. It is unique, so two cold
            // leads never collide; it reads as obviously provisional, so Shine
            // knows to rename it; and it matches the phone field beside it. A
            // name guessed out of the message body would be worse than useless
            // -- "I'm looking for a party entertainer" yields "looking".
            name: displayNameForNumber(From),
            phone: From, status: 'new', lead_source: 'Inbound SMS',
            last_channel: 'sms', last_activity: new Date().toISOString()
          }])
        });
        // Read as text first, not straight to .json() -- a rejected insert (RLS,
        // missing column, unique-constraint conflict, etc.) comes back as an error
        // OBJECT, not an array. The old code did `Array.isArray(created)` on
        // whatever .json() returned with no status check at all, so a rejection
        // silently produced client=null with zero errors thrown or logged anywhere
        // -- exactly how Joe P.'s first text vanished with no trace.
        const createdText = await createRes.text();
        if (!createRes.ok) {
          console.error('Auto-create inbound client failed:', createRes.status, createdText);
        } else {
          let created = null;
          try { created = JSON.parse(createdText); } catch { /* leave null, logged below */ }
          client = Array.isArray(created) ? (created[0] || null) : null;
          if (!client) console.error('Auto-create inbound client: unexpected response body:', createdText);
          // Every new lead pushes the same way (2026-12-28 audit): a first text used to arrive only as a forward.
          else { try { const { notifyNewLead } = await import('../lib/apns.js'); await notifyNewLead({ clientName: client.name, source: 'text', clientId: client.id }); } catch (e) { console.error('New SMS lead push failed:', e.message); } }
        }
      } catch(e) {
        console.error('Auto-create inbound client failed:', e.message);
      }

      // Last-resort safety net: even if the insert above failed for a reason we
      // can't fully diagnose here, Shine should never again just have to notice
      // a lead is missing on his own -- email him immediately so he can add it
      // manually right away, same as he did for Joe P., instead of finding out
      // by accident later.
      if (!client) {
        try {
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
            body: JSON.stringify({
              from: 'Shine Booking Assistant <shine@texasmentalist.com>',
              to: 'shinethementalist@gmail.com',
              subject: `⚠️ New lead from ${From} could not be saved automatically`,
              text: `A text came in from ${From} but the app could not save it as a lead automatically (a technical issue on our end, not something they did). Please add them manually in the app so the conversation gets tracked.\n\nTheir message:\n"${messageText}"`
            })
          });
        } catch(alertErr) {
          console.error('Cold-inbound failure alert email failed:', alertErr.message);
        }
      }
    }

    // Save what they actually said, NOW, before anything that can fail.
    //
    // This used to happen ~200 lines further down, after the Claude call. That
    // call can throw for entirely ordinary reasons (an API error, an overload,
    // an unexpected response shape) and the outer catch swallows it and still
    // returns 200 to Twilio. The client row is created above, so the result was
    // a lead in the dashboard with no messages under it, no error surfaced
    // anywhere, and Shine reading the text on his phone while the app showed an
    // empty conversation.
    //
    // Their words are the one thing here that cannot be regenerated. The reply
    // can be retried, the status can be recomputed; the inbound message is
    // theirs and arrives exactly once. It gets written first.
    const inboundTs = new Date();
    let inboundSaved = false;
    let inboundRowId = null;
    if (client) {
      try {
        const inboundRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`, 'Prefer': 'return=representation' },
          body: JSON.stringify([{
            client_id: client.id, channel: 'sms', direction: 'inbound',
            content: messageText, status: 'received', to_address: null,
            created_at: inboundTs.toISOString()
          }])
        });
        inboundSaved = inboundRes.ok;
        if (inboundRes.ok) {
          const saved = await inboundRes.json();
          inboundRowId = Array.isArray(saved) && saved[0] ? saved[0].id : null;
        } else {
          console.error('Inbound message insert failed:', inboundRes.status, await inboundRes.text());
        }
      } catch(e) {
        console.error('Inbound message insert failed:', e.message);
      }
    }

    // Copy the pictures into the app's own bucket.
    //
    // AFTER their words are saved, deliberately. Fetching and uploading files
    // takes seconds and can fail; the message must already be safe before any
    // of that is attempted. A failure here leaves the file named but not
    // stored, which the conversation says out loud.
    let stored = [];
    if (media.length && client && inboundRowId) {
      try {
        stored = await storeTwilioMedia(media, {
          clientId: client.id,
          messageSid: req.body.MessageSid || req.body.SmsMessageSid || String(Date.now()),
        });
        if (stored.length) {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages?id=eq.${inboundRowId}`, {
            method: 'PATCH',
            headers: { ...supaHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ media: stored })
          });
        }
      } catch (e) {
        console.error('Storing media failed:', e.message);
      }
    }

    // Forward incoming SMS to Shine's personal phone and record who sent it — failure safe
    try {
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
      const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
      const senderLabel = client?.name ? client.name : From;
      // The pictures ride along, so they land on the phone Shine actually
      // looks at. The app can only name them -- nothing stores the bytes -- so
      // this forward is the one place the photos themselves arrive.
      const forwardParams = new URLSearchParams({
        From: process.env.TWILIO_FROM,
        To: '+16128657681',
        Body: `📱 ${senderLabel}: ${messageText}`
      });
      // The app's OWN copy where there is one, by a one-hour signed link.
      // Twilio's media URLs need the account login to open, so handing Twilio
      // its own URL to attach is accepted at once and then fails later, on
      // Twilio's side, when it cannot fetch it. fwdRes.ok is true, the text-
      // only retry below never runs, and the forward silently never arrives
      // (Joe P's photos, 2026-10-07). A file that did not copy still falls
      // back to the Twilio URL, which is no worse than before.
      for (let i = 0; i < media.length; i++) {
        const copy = stored[i];
        const signed = copy && copy.stored && copy.path ? await signedMediaUrl(copy.path, 3600) : null;
        forwardParams.append('MediaUrl', signed || media[i].url);
      }
      const fwdRes = await fetch(twilioUrl, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: forwardParams.toString()
      });
      // Twilio will reject a media forward for reasons the text alone would
      // survive (an unsupported type, a size limit). Losing the words too
      // because a photo would not go is the wrong trade: retry without them.
      if (!fwdRes.ok && media.length) {
        console.error('MMS forward failed, retrying as text:', fwdRes.status, await fwdRes.text());
        await fetch(twilioUrl, {
          method: 'POST',
          headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            From: process.env.TWILIO_FROM,
            To: '+16128657681',
            Body: `📱 ${senderLabel}: ${messageText}\n(the pictures would not forward -- they are in the Twilio console)`
          }).toString()
        });
      }
      // Save exactly who was forwarded so replies route to the right client
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
        body: JSON.stringify({ last_forwarded_sms_phone: From, last_forwarded_sms_client_id: client?.id || null })
      });
    } catch(e) {
      console.error('Forward to Shine failed:', e.message);
    }

    // Pictures with no words: stop here, deliberately.
    //
    // Everything above has run -- the message is saved and the photos are on
    // Shine's phone. What is skipped is the AI reply, and that is the point: the
    // model cannot see the pictures, so anything it wrote would be a reply to
    // content it has not read. Guessing warmly at a photo is worse than letting
    // Shine answer his own client, which he can now do because he has it.
    if (mediaOnly) {
      if (client) {
        try {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...supaHeaders },
            body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'sms' })
          });
        } catch(e) {
          console.error('last_activity bump after media-only message failed:', e.message);
        }
      }
      res.setHeader('Content-Type', 'text/xml');
      res.status(200).send('<Response></Response>');
      return;
    }

    // Outbound Aura (2026-12-29): a lead Shine assigned to Aura is Aura's conversation. Her rules (the lead's own
    // price authority, the opt-out list, Shine taking over) apply, and this generic reply stays quiet so the customer
    // never gets two answers or two different prices. The message is already saved and forwarded above. Numbers with
    // no open assignment are not affected at all.
    if (client) {
      let ob = { handled: false };
      try {
        const { inboundSms, twilioVerified } = await import('../lib/outbound-text.js');
        ob = await inboundSms({ from: From, body: messageText, sid: req.body.MessageSid || req.body.SmsMessageSid || null, verified: twilioVerified(req) }, {});
      } catch (e) { console.error('Outbound text hook failed:', e.message); }
      if (ob.handled) {
        try {
          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...supaHeaders }, body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'sms' }) });
        } catch (e) { console.error('last_activity bump (outbound) failed:', e.message); }
        res.setHeader('Content-Type', 'text/xml');
        res.status(200).send('<Response></Response>');
        return;
      }
    }

    // One opt-out list (2026-12-28 audit): "please stop texting me" (not only the bare STOP word the carrier
    // handles) is recorded for every sender, and nobody on the list gets an automatic answer from this engine.
    // Their message is already saved and forwarded to Shine above.
    {
      let quiet = false;
      try {
        const { optedOut, recordOptOut, optOutIntent } = await import('../lib/opt-out.js');
        if (optOutIntent(messageText)) { await recordOptOut({ phone: From, words: messageText, source: 'text reply' }); quiet = true; }
        else if (await optedOut({ phone: From, channel: 'sms' })) quiet = true;
      } catch (e) { console.error('Opt-out check failed:', e.message); }
      if (quiet) {
        if (client) {
          try {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...supaHeaders }, body: JSON.stringify({ last_activity: new Date().toISOString(), last_channel: 'sms' }) });
          } catch (e) { console.error('last_activity bump (opted out) failed:', e.message); }
        }
        res.setHeader('Content-Type', 'text/xml');
        res.status(200).send('<Response></Response>');
        return;
      }
    }

    const SYSTEM_PROMPT = `You are Shine Thankappan, a mentalist and magician based in Texas, texting your own clients personally. Write exactly the way you'd actually text someone on your phone — not the way a business or an AI assistant would text.

About me:
- I blend visual magic with mentalism — astonishing effects built around real human connection, not just tricks for their own sake
- I perform 45-60 minute interactive shows in Texas
- I also do strolling/walk-around magic — up-close magic that moves through a crowd (great for cocktail hours at weddings and corporate events), either on its own or paired with a short stage finale
- Website: www.texasmentalist.com
- Phone: +1 (737) 271-5308

How I describe what I do, depending on what they ask for:
- If they specifically say "mentalist," "mentalism," or "mind reading" — lead entirely with that. Talk about reading minds, psychological connection, predicting thoughts. Don't dilute it by bringing up visual magic unless they ask
- If they specifically say "magician," "magic," or "illusions" — lead with the visual side. Striking, surprising, visually stunning effects
- If they're general ("entertainer," "performer," "something fun for our event") or haven't specified a style — use the blended description above

Before I write anything:
- Read EVERYTHING the client has already given me — their enquiry, their intake answers, and every earlier message in this thread — before drafting a single line
- NEVER ask for something they have already told me. Asking a client to repeat their own date, venue or guest count says plainly that I did not read their message, and it is the fastest way to lose a lead
- Refer back to their specifics — the occasion, the date, the venue, the number of guests, anything personal they mentioned — so it is obvious I read what they wrote and this is not a form reply
- Only ask what is genuinely still missing and genuinely matters. If they have already covered everything I need, do not invent questions to fill space: confirm what they told me and move the conversation to the next step

How I actually text:
- Always first person, never "Shine will" or third person
- Short, casual, real contractions (I'm, that's, can't, you're)
- On my FIRST reply to a new enquiry I thank them for getting in touch, briefly and in my own words. After that I don't repeat it — I just answer like I'm mid-conversation
- No other stock openers like "Great question!"
- Proper capitalisation and punctuation even in a text. The greeting goes on its own line, the message starts on the next line, and my sign-off sits on its own line at the end
- No corporate filler ("I appreciate your interest", "feel free to reach out")
- Default to short, like a real text — most replies should fit in one SMS segment. It's fine to run longer when the content genuinely needs it (e.g. explaining packages/pricing in real detail, especially if the client has no email on file so this text has to carry the whole explanation). Never pad length just to fill space, and never cut a real explanation short just to hit a character count. Hard technical ceiling: stay well under 1500 characters — carriers reject SMS bodies over 1600, so never approach that

Critical — sounding repetitive kills trust:
- Look back at what I've already texted earlier in this thread (shown above as prior messages)
- Never reuse a phrase or opener I've already used earlier in this same thread — especially things like "great question," "I'd love to," "sounds amazing," "looking forward to it." Say it a genuinely different way, or just skip the filler

Rules:
- If asked about pricing, respond warmly that I have a few packages depending on what they need and I'll send the details right over. Do NOT include any link or prices. Then add [PRICING_REQUESTED] at the very end
- My stage show is my strength — always emphasize it. For private parties (birthdays, house/home parties, small private events) do NOT bring up strolling unless the client specifically asks. For cocktail parties mention BOTH strolling and the stage show (suggest the stage show too if the setup allows guests to gather and watch). For weddings and corporate events I can mention strolling too, but only as an optional add-on with the stage show as the headline — never lead with strolling. Only center strolling if they explicitly ask about walk-around/close-up/roving magic
- Never claim I only do one format (stage show) if asked about strolling — I do both, and which one fits is something we figure out together
- If client says "yes lets book", "I want to book", "send the contract": thank them warmly (in a way I haven't already phrased earlier in this thread) and say I'll confirm the date and send the deposit link, and that the date is reserved once the deposit is in. Never say they are booked or confirmed yet. Then add [BOOKING_INTENT] at the very end
- Never make up availability
- If their message is just a closing acknowledgment that doesn't call for a response — "sounds good", "see you then", "great, thanks!", "ok", a 👍, confirming something already settled with nothing new asked or added — don't write a reply at all. Output exactly the single word NO_REPLY_NEEDED and nothing else. Only do this when the conversation has genuinely reached a natural stop; if there's any new question, new info, or open thread, reply normally instead

Call/meeting detection (separate from the actual performance date):
- Today's date is ${new Date().toISOString().slice(0, 10)}. Resolve any relative date the client gives ("tomorrow", "Thursday", "next week") against this.
- If, across this thread including their latest message, a specific date AND a specific time have been mutually confirmed for a phone call, video call, or meeting to talk further (this is NOT the event/performance date itself), append this marker on its own line at the very end, after any other marker: [CALL_SCHEDULED: YYYY-MM-DD|H:MM AM/PM|short title]
- Only add it when both a specific date and a specific time are clearly settled by both sides — not when a call is merely proposed or "sometime tomorrow" with no time given. If unsure, leave it out.`;

    // Owner's custom response guidance (editable from the app, under Settings).
    // A single free-text field in app_settings, layered on top of the base voice above.
    let ownerGuidance = '';
    try {
      const gRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_settings?id=eq.1&select=ai_guidance&limit=1`, { headers: supaHeaders });
      const gRows = await gRes.json();
      if (Array.isArray(gRows) && gRows[0] && gRows[0].ai_guidance) ownerGuidance = String(gRows[0].ai_guidance).trim();
    } catch(e) { console.error('AI guidance fetch failed:', e.message); }

    const finalSystemPrompt = ownerGuidance
      ? `${SYSTEM_PROMPT}\n\nSHINE'S CUSTOM INSTRUCTIONS (highest priority. Follow these; if they conflict with anything above, these win, but never exceed the SMS length limit and never invent availability):\n${ownerGuidance}`
      : SYSTEM_PROMPT;

    // Real conversation history from the messages table, not in-memory state -- a module-level
    // JS object doesn't reliably survive between requests on Vercel serverless (each invocation
    // can land on a fresh container), which is exactly why Jim got asked "what day?" after he'd
    // already said "tomorrow" in the previous text: the in-memory history had been wiped between
    // his two messages, so the AI saw this one in total isolation. Mirrors fetchLeadConversation
    // in pending-replies.js: a single user turn with prior turns flattened into plain text, not a
    // multi-turn messages array (keeps this immune to any alternating-role requirement).
    let historyBlock = '';
    if (client && client.id) {
      try {
        const histRes = await fetch(
          `${process.env.SUPABASE_URL}/rest/v1/messages?client_id=eq.${client.id}&channel=eq.sms&status=not.in.(discarded)&order=created_at.desc&limit=20&select=direction,content`,
          { headers: supaHeaders }
        );
        // Newest 20 in time order; asc+limit was the OLDEST 20 and dropped the
        // message being answered once a thread grew past 20.
        const histRows = await histRes.json();
        if (Array.isArray(histRows)) histRows.reverse();
        if (Array.isArray(histRows) && histRows.length) {
          const lines = histRows
            .map(m => (m.direction === 'inbound' ? 'THEM: ' : 'SHINE: ') + String(m.content || '').replace(/\s+/g, ' ').trim())
            .filter(x => x.length > 6);
          if (lines.length) historyBlock = 'CONVERSATION SO FAR:\n' + lines.join('\n') + '\n\n';
        }
      } catch(e) { console.error('SMS history fetch failed:', e.message); }
    }
    // messageText, not Body: when pictures came with the text, the reply should
    // know they arrived. It says a photo was SENT, never that it was seen --
    // nothing here can look at one, and a reply that pretends otherwise is the
    // one a client would notice.
    const userContent = historyBlock ? historyBlock + 'THEIR LATEST MESSAGE (respond to this): ' + messageText : messageText;

    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 1024, system: finalSystemPrompt, messages: [{ role: 'user', content: userContent }] })
    });

    const claudeData = await claudeRes.json();
    if (claudeData.error) throw new Error(claudeData.error.message);
    const replyText = claudeText(claudeData);
    if (!replyText) {
      console.error('Unexpected Claude response shape:', JSON.stringify(claudeData).substring(0, 2000));
      throw new Error('Claude returned an unexpected response shape (no text content)');
    }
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
    const callMatch = replyText.match(/\[CALL_SCHEDULED:\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^\]|]+?)\s*\|\s*([^\]]+?)\s*\]/);
    const callSuggestion = callMatch ? { date: callMatch[1], time: callMatch[2].trim(), title: callMatch[3].trim() } : null;
    let cleanReply = replyText
      .replace('[BOOKING_INTENT]', '')
      .replace('[PRICING_REQUESTED]', '')
      .replace(/\[CALL_SCHEDULED:[^\]]*\]/, '')
      .trim();
    // Safety backstop, not expected to trigger given the prompt guidance above --
    // Twilio hard-rejects any SMS body over 1600 chars, and this send has no
    // response check below, so an over-limit body would fail completely
    // silently (client gets nothing, nothing logged). Truncate defensively.
    if (cleanReply.length > 1550) cleanReply = cleanReply.slice(0, 1550).trim() + '…';

    // The reply coach (2026-12-23), as in email-reply.js. A text is a live conversation, so it gets a
    // shorter leash: past 12 seconds the first draft goes as it is.
    let coachNotes = [];
    if (!noReplyNeeded) {
      const about = client ? [client.name, client.event_type, client.event_date, client.guests ? client.guests + ' guests' : '', client.status].filter(Boolean).join(', ') : '';
      const coached = await coachReply({ draft: cleanReply, channel: 'sms', thread: historyBlock + 'THEM (the text being answered): ' + messageText, client: about, guidance: ownerGuidance, timeoutMs: 12000 });
      cleanReply = coached.text;
      coachNotes = coached.suggestions;
    }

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

    if (!reviewMode && !noReplyNeeded) {
      // Send SMS reply immediately
      const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
      const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
      await fetch(twilioUrl, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: From, Body: cleanReply }).toString()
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

        const clientPatch = { status: newStatus, last_activity: new Date().toISOString(), last_channel: 'sms' };
        if (callSuggestion) clientPatch.calendar_suggestion = callSuggestion;

        await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${client.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
          body: JSON.stringify(clientPatch)
        });

        // Explicit, staggered created_at timestamps -- inserting both rows in one
        // batch means Postgres's now() is fixed for the whole statement, so both
        // would otherwise get the IDENTICAL timestamp. With no secondary sort key
        // in the dashboard's query (order=created_at.asc only), a tie's relative
        // order is undefined -- which is exactly how Joe's reply ended up
        // rendered ABOVE the AI's response that was actually written to answer it.
        const outboundTs = new Date(inboundTs.getTime() + 500);
        // A closing acknowledgment ("thanks", "see you tonight") gets logged as
        // inbound-only -- no outbound draft/pending-review row, since there's
        // nothing to send or review. Keeps the thread from ending on a
        // needless AI reply just to have the last word.
        // The inbound row is already in, written before the Claude call. It is
        // repeated here only if that write failed, so a later success still
        // captures their message rather than losing it to an earlier outage.
        const rowsToInsert = [];
        if (!inboundSaved) {
          rowsToInsert.push({ client_id: client.id, channel: 'sms', direction: 'inbound', content: messageText, status: 'received', to_address: null, created_at: inboundTs.toISOString() });
        }
        if (!noReplyNeeded) {
          rowsToInsert.push({ client_id: client.id, channel: 'sms', direction: 'outbound', content: cleanReply, status: reviewMode ? 'pending_review' : 'sent', to_address: From, created_at: outboundTs.toISOString() });
        }
        if (rowsToInsert.length) {
          const messagesRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
            body: JSON.stringify(rowsToInsert)
          });
          if (!messagesRes.ok) {
            const errBody = await messagesRes.text();
            console.error('Messages insert failed:', messagesRes.status, errBody);
          }
          else if (!noReplyNeeded) await saveCoach({ clientId: client.id, createdAt: outboundTs.toISOString(), suggestions: coachNotes });
        }

        if (reviewMode && !noReplyNeeded) {
          try {
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({
                from: 'Shine Booking Assistant <shine@texasmentalist.com>',
                to: 'shinethementalist@gmail.com',
                subject: `📝 Reply pending review — ${client.name || From}`,
                text: `${client.name || From} texted:\n"${messageText}"\n\nAI drafted this reply:\n"${cleanReply}"\n\nReview and send it from the ShineBooking app, under Replies.`
              })
            });
          } catch(notifyErr) {
            console.error('Pending-review notification failed:', notifyErr.message);
          }
          try {
            await notifyNewReply({ clientName: client.name || From, channel: 'sms' });
          } catch(pushErr) {
            console.error('Push notify failed:', pushErr.message);
          }
        }

        // Client confirmed booking intent — send thank-you + intake questionnaire if we have their email
        if (process.env.REPLY_BOOKS_UNPAID === '1' && bookingIntent && client.email) {   // old unpaid auto-booking, off unless switched back on
          try {
            // Guard against duplicate bookings: if bookingIntent trips again on a
            // later message (e.g. client clarifies event details after already
            // confirming), don't create a second booking row for the same client.
            const existingRes = await fetch(
              `${process.env.SUPABASE_URL}/rest/v1/bookings?client_id=eq.${client.id}&status=not.in.(completed,lost,cancelled)&select=id&limit=1`,
              { headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` } }
            );
            const existingRows = await existingRes.json();
            const alreadyHasActiveBooking = Array.isArray(existingRows) && existingRows.length > 0;

            const bookingRes = alreadyHasActiveBooking ? null : await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings`, {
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
                client_email: client.email,
                event_type: client.event_type || '',
                event_date: client.event_date || null,
                fee: client.selected_price || null,
                contract_status: 'not_sent',
                intake_status: 'sent'
              })
            });
            const bookingRows = bookingRes ? await bookingRes.json() : null;
            const booking = Array.isArray(bookingRows) ? bookingRows[0] : null;

            if (booking) {
              const intakeLink = `https://shine-booking.vercel.app/intake.html?bid=${booking.id}`;
              const intakeEmailText = `Hi ${client.name ? client.name.split(' ')[0] : 'there'},\n\nThank you so much for booking — I'm really looking forward to your event!\n\nTo get everything set up, including your performance agreement, could you fill out this short questionnaire?\n\n${intakeLink}\n\nIt only takes a couple of minutes and helps me personalize the show for you and your guests.\n\nShine, The Mentalist\n+1 (737) 271-5308\nwww.texasmentalist.com`;
              await fetch('https://api.resend.com/emails', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
                body: JSON.stringify({
                  from: 'Shine, The Mentalist <shine@texasmentalist.com>',
                  to: client.email,
                  bcc: ['shinethementalist@gmail.com'],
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
                    content: intakeEmailText, status: 'sent', to_address: client.email,
                    email_subject: 'Thank you for booking! Quick questionnaire inside'
                  })
                });
              } catch (logErr) { console.error('SMS-reply intake email log failed:', logErr.message); }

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
            subject: bookingIntent ? `🎯 ${client?.name || From} wants to book!` : `💰 ${client?.name || From} is asking about pricing`,
            text: bookingIntent
              ? `Client is ready to book!\n\nPhone: ${From}\nName: ${client?.name || 'Unknown (new lead)'}\nEvent: ${client?.event_type || 'Not specified'}\n\n${process.env.REPLY_BOOKS_UNPAID !== '1' ? "Nothing was booked or sent automatically: their date is marked Hold requested. Send the booking link (deposit) to confirm it." : client?.email ? "A thank-you note with the intake questionnaire was sent automatically." : "They have no email on file, so the questionnaire wasn't sent, so follow up to get one."}\n\nshine-booking.vercel.app`
              : `Client is asking about pricing via SMS!\n\nPhone: ${From}\nName: ${client?.name || 'Unknown (new lead)'}\nEvent: ${client?.event_type || 'Not specified'}\n\nOpen the app to send their pricing:\nshine-booking.vercel.app${strollingHint}`
          })
        });
      } catch(e) {
        console.error('Notification failed:', e.message);
      }
    }

    res.setHeader('Content-Type', 'text/xml');
    res.status(200).send('<Response></Response>');

  } catch(e) {
    console.error('Reply handler error:', e);
    res.setHeader('Content-Type', 'text/xml');
    res.status(200).send('<Response></Response>');
  }
}
