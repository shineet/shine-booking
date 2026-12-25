import { isInternal } from '../lib/internal-key.js';
import { tokenValid } from '../lib/dashboard-token.js';
import { hasGigOn, insertByDate, humanDate, prettyTime, gigLine, upsertGigLine } from '../lib/family-note-server.js';

/**
 * Puts a confirmed gig on the shared family note, in date order.
 *
 * The app already does this when Shine marks a lead booked by hand. This path
 * never did, so a client who confirmed through the pricing page created a
 * booking, a Dashboard card and a questionnaire -- and the household saw
 * nothing until Shine happened to open the Family tab, which auto-populates on
 * load. On a busy week that is days of a confirmed gig being invisible at home.
 *
 * Never throws into the caller. A family note that did not get its line is
 * worth a log and nothing more; the booking itself has already happened and
 * must not be undone by a note failing to update.
 */
async function addGigToFamilyNote(dateISO, startTime, clientName) {
  if (!dateISO) return;
  try {
    const base = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!base || !key) return;
    const headers = { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` };
    const rows = await (await fetch(`${base}/rest/v1/family_note?id=eq.1&select=content`, { headers })).json();
    const content = (Array.isArray(rows) && rows[0] && rows[0].content) || '';
    const line = gigLine(dateISO, startTime, clientName);
    // upsert, not insert: if this app already wrote a line for the day it is
    // rewritten in place, so a start time arriving later updates the row the
    // household is already reading rather than adding a second one.
    //
    // hasGigOn still guards the case where a DIFFERENT line already mentions a
    // gig that day -- one Nadia typed herself, or one worded by hand. Ours is
    // recognised by upsertGigLine and replaced; anything else is left alone and
    // nothing is added on top of it.
    let updated = upsertGigLine(content, dateISO, line, clientName);
    if (updated === content && hasGigOn(content, dateISO)) return;
    if (updated === content) updated = insertByDate(content, dateISO, line);
    if (updated === content) return;
    await fetch(`${base}/rest/v1/family_note?id=eq.1`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ content: updated })
    });
  } catch (e) {
    console.error('family note not updated:', e && e.message);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  try {
    const { clientId, name, contact, category, tier, label, price, readyToBook: askedToBook, requestHold, format, strollingDurationMinutes } = req.body;
    // Advance is mandatory (2026-12-25): only the Stripe webhook, after the deposit is paid, may confirm a booking.
    // A web page asking to book without paying is recorded as a package choice and Shine is told they want to book.
    // Shine himself (signed-in app, dashboard token) can still confirm a booking by hand: corporate invoices, holds.
    const internal = isInternal(req);
    const readyToBook = !!askedToBook && (internal || tokenValid(req.body.token));
    // A paid Aura quote passes its own date: a returning client's different date gets a NEW booking (never reuses last year's).
    const trustedDate = internal && /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.eventDate || '')) ? String(req.body.eventDate) : null;
    const wantsToBookUnpaid = !!askedToBook && !readyToBook;
    // Three outcomes (2026-12-25, with the booking session's pay-later hold): booked (paid via the webhook, or Shine
    // confirming in the app), hold_requested (they asked Shine to hold the date; he confirms or sends a deposit link),
    // or package_selected (saved their choice). Nothing public books a date without the deposit.
    const clientStatus = readyToBook ? 'booked' : (requestHold || wantsToBookUnpaid) ? 'hold_requested' : 'package_selected';
    // Aura 2.0 hardening: clientId goes into Supabase filters, so only id characters are allowed (no &, =, commas: no query injection).
    if (clientId && !/^[A-Za-z0-9-]{1,64}$/.test(String(clientId))) { return res.status(400).json({ error: "Invalid link" }); }

    // A selection has to name a package and a price.
    //
    // Without this the endpoint accepted a request carrying only a category and
    // wrote a lead whose note read "Selected package: Private -- undefined
    // ($undefined)", with no name, no email and no phone: a row on the Leads
    // board that nobody can ever act on, chase or delete with confidence.
    // Rejecting here rather than patching the page covers every route into this
    // endpoint, including ones written later.
    const priceNum = Number(price);
    if (!label || !Number.isFinite(priceNum) || priceNum <= 0) {
      console.error('select-package: refused a selection with no package', { category, tier, label, price });
      res.status(400).json({ error: 'A package and price are required.' });
      return;
    }

    // And when there is no existing client, SOMETHING has to identify them.
    //
    // The page asks for a name and an email or phone before confirming, so a
    // request with neither did not come from a person filling the form in. A
    // lead with no way to reach it is not a lead.
    if (!clientId && !name && !contact) {
      console.error('select-package: refused an anonymous selection with no contact');
      res.status(400).json({ error: 'A name or contact is required.' });
      return;
    }

    const formatNote = format === 'strolling'
      ? ` (Strolling, ${strollingDurationMinutes ? (strollingDurationMinutes / 60) + 'hr' : ''})`
      : '';
    const selectionNote = `Selected package: ${category === 'corporate' ? 'Corporate' : 'Private'} — ${label}${formatNote} ($${price})`;
    let finalClientId = clientId || null;
    let finalClientName = name;
    let finalClientEmail = null;
    let finalClientPhone = null;
    let finalClientChannel = null;
    let finalEventType = category === 'corporate' ? 'Corporate event' : 'Private celebration';
    let finalEventDate = null;
    // The booking this client already has, if any. See the reuse block below --
    // this endpoint used to insert unconditionally and hand the same person a
    // second gig.
    let existingBookingId = null;

    // If we have a clientId, update that client record and fetch its details
    if (clientId) {
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
        },
        body: JSON.stringify({
          status: clientStatus,
          selected_package: label,
          selected_category: category,
          selected_price: price,
          notes: selectionNote,
          last_activity: new Date().toISOString()
        })
      });

      // Fetch full client record so we have email/event_type for the intake send
      const clientRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}&limit=1`, {
        headers: {
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`
        }
      });
      const clientRows = await clientRes.json();
      const client = Array.isArray(clientRows) ? clientRows[0] : null;
      if (client) {
        finalClientName = client.name;
        finalClientEmail = client.email;
        finalClientPhone = client.phone || null;
        finalClientChannel = client.last_channel || null;
        finalEventType = client.event_type || finalEventType;
        finalEventDate = client.event_date || null;
        existingBookingId = client.booking_id || null;
      }
    } else {
      // No clientId in URL — create a new lead from this selection
      const isEmail = (contact || '').includes('@');
      const newClientRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
          'Prefer': 'return=representation'
        },
        body: JSON.stringify({
          name: name || 'Unknown (from pricing page)',
          email: isEmail ? contact : null,
          phone: isEmail ? null : contact,
          event_type: finalEventType,
          status: clientStatus,
          selected_package: label,
          selected_category: category,
          selected_price: price,
          notes: selectionNote,
          last_activity: new Date().toISOString()
        })
      });
      const newClientRows = await newClientRes.json();
      const newClient = Array.isArray(newClientRows) ? newClientRows[0] : null;
      if (newClient) {
        finalClientId = newClient.id;
        finalClientName = newClient.name;
        finalClientEmail = newClient.email;
        finalClientPhone = newClient.phone || null;
        finalClientChannel = newClient.email ? 'email' : (newClient.phone ? 'sms' : null);
      }
    }

    // Read the booking this client already has, once, before anything is
    // written or sent. Both the notification below and the reuse block further
    // down need it, and they must agree: Shine's "a questionnaire is being sent"
    // line was a lie the moment the send learned to skip an answered one.
    let existingBooking = null;
    if (readyToBook && existingBookingId) {
      try {
        const exRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${existingBookingId}&select=event_date,intake_status,status&limit=1`, {
          headers: { 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` }
        });
        const exRows = await exRes.json();
        existingBooking = Array.isArray(exRows) ? exRows[0] : null;
        // Never reuse a finished or cancelled show, or (for a paid quote) a booking on another date.
        if (existingBooking && (['completed', 'cancelled', 'lost'].includes(String(existingBooking.status || '').toLowerCase())
            || (trustedDate && existingBooking.event_date && existingBooking.event_date !== trustedDate))) {
          existingBooking = null; existingBookingId = null;
        }
      } catch (e) {
        // Not fatal: without it we simply treat this as a fresh booking, which
        // is the behaviour this endpoint had before.
        console.error('select-package: existing booking lookup failed:', e.message);
      }
    }
    if (trustedDate) finalEventDate = trustedDate;
    const intakeAlreadyCompleted = !!(existingBooking && existingBooking.intake_status === 'completed');

    // Notify you immediately
    const notifyName = finalClientName || name || 'A client';
    const notifyContact = finalClientEmail || contact || 'on file';
    const formatLine = format === 'strolling' && strollingDurationMinutes
      ? `\nDuration: ${strollingDurationMinutes / 60} hour${strollingDurationMinutes > 60 ? 's' : ''} of strolling`
      : '';
    // Send the intake on the SAME channel used to communicate (last_channel); fall back to
    // whatever contact info we actually have if the preferred channel is missing.
    let intakeChannel = null;
    if (finalClientChannel === 'sms' && finalClientPhone) intakeChannel = 'sms';
    else if (finalClientChannel === 'email' && finalClientEmail) intakeChannel = 'email';
    else if (finalClientEmail) intakeChannel = 'email';
    else if (finalClientPhone) intakeChannel = 'sms';
    const willSendQuestionnaire = readyToBook && finalClientId && !!intakeChannel && !intakeAlreadyCompleted;
    const questionnaireChannel = intakeChannel === 'sms' ? 'text' : (intakeChannel === 'email' ? 'email' : null);
    // Three outcomes, not two. "No contact on file" used to be printed for every
    // case where nothing was sent, which would now misreport an answered one.
    const questionnaireNote = willSendQuestionnaire
      ? ` A thank-you note with the intake questionnaire is being sent to them now by ${questionnaireChannel}.`
      : intakeAlreadyCompleted
        ? ` Their questionnaire is already filled in, so no second one was sent. This updates their existing gig rather than adding another.`
        : ` Heads up: no email or phone is on file, so the questionnaire could not be sent automatically. Follow up to collect their contact info.`;
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.RESEND_KEY}`
      },
      body: JSON.stringify({
        from: 'Shine Booking Assistant <shine@texasmentalist.com>',
        to: 'shinethementalist@gmail.com',
        subject: readyToBook ? `🎯 ${notifyName} is ready to book!` : (requestHold || wantsToBookUnpaid) ? `${notifyName} asks you to hold the date for the ${label} (not paid yet)` : wantsToBookUnpaid ? `${notifyName} wants to book the ${label} (deposit not paid yet)` : `${notifyName} selected the ${label} package`,
        text: readyToBook
          ? `Great news!\n\n${notifyName} selected:\n${category === 'corporate' ? 'Corporate' : 'Private'} — ${label}\nPrice: $${price}${formatLine}\n\nContact: ${notifyContact}\n\nThey confirmed they're ready to book.${questionnaireNote}`
          : `${notifyName} selected:\n${category === 'corporate' ? 'Corporate' : 'Private'} — ${label}\nPrice: $${price}${formatLine}\n\nContact: ${notifyContact}\n\nThey chose "I need more time" — not ready to confirm yet. No questionnaire was sent.`
      })
    });

    // If they confirmed they're ready to book, create the booking and send the questionnaire.
    // Send by email when we have one; otherwise by SMS (this flow is often used with SMS-only leads).
    if (readyToBook && finalClientId) {
      try {
        const bkHeaders = {
          'Content-Type': 'application/json',
          'apikey': process.env.SUPABASE_SECRET_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
          'Prefer': 'return=representation'
        };
        const durationValue = strollingDurationMinutes
          ? `${strollingDurationMinutes / 60} hour${strollingDurationMinutes > 60 ? 's' : ''} strolling`
          : null;

        async function insertNewBooking() {
          const bookingRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings`, {
            method: 'POST',
            headers: bkHeaders,
            body: JSON.stringify({
              client_id: finalClientId,
              client_name: finalClientName,
              client_email: finalClientEmail,
              event_type: finalEventType,
              event_date: finalEventDate,
              fee: price || null,
              duration: durationValue,
              contract_status: 'not_sent',
              intake_status: 'sent'
            })
          });
          const bookingRows = await bookingRes.json();
          return Array.isArray(bookingRows) ? bookingRows[0] : null;
        }

        // Reuse the client's existing booking instead of always inserting.
        //
        // This endpoint inserted unconditionally, so anyone who already had a
        // gig and then came through here got a SECOND one. The live trigger is
        // paying an advance: stripe.js's bookOnPay path calls this with
        // readyToBook, which made a duplicate row and then repointed the client
        // at it, so the questionnaire answers and the money could end up on
        // different rows. Isabella, Dec 2026. api/intake.js was given the same
        // treatment earlier and this is the matching half.
        let booking = null;
        if (existingBookingId) {
          // Two things on the existing row must survive this write.
          //
          // event_date: the gig owns its own date once it exists. finalEventDate
          // comes from the CLIENT record, which is written when the lead is
          // created and not maintained after, so when the two disagree it is the
          // client's copy that is stale. Only fill a blank. (Same reasoning as
          // intake.js, which was moved to a booked gig by exactly this.)
          //
          // intake_status: a questionnaire already marked completed must not be
          // knocked back to 'sent' and re-badged as Awaiting on the Dashboard.
          const cur = existingBooking; // read once, above, before anything was sent
          const updateRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?id=eq.${existingBookingId}`, {
            method: 'PATCH',
            headers: bkHeaders,
            body: JSON.stringify({
              client_name:  finalClientName || undefined,
              client_email: finalClientEmail || undefined,
              event_type:   finalEventType || undefined,
              // Blank only. Never overwrite a date the gig already holds.
              event_date:   (cur && cur.event_date) ? undefined : (finalEventDate || undefined),
              // The package they just picked is the live number, so this one
              // does win over whatever was there.
              fee:          price || undefined,
              duration:     durationValue || undefined,
              // contract_status is deliberately NOT reset: a contract may
              // already be sent or signed against this booking.
              intake_status: (cur && cur.intake_status === 'completed') ? undefined : 'sent'
            })
          });
          const updateRows = await updateRes.json();
          booking = Array.isArray(updateRows) ? updateRows[0] : null;
          // booking_id pointed at a row that no longer exists (deleted by hand,
          // or a stale reference from an older flow). Fall through and make a
          // fresh one rather than failing the confirmation.
          if (!booking) {
            console.error(`select-package: client ${finalClientId}'s booking_id ${existingBookingId} no longer exists -- creating a replacement`);
          }
        }
        if (!booking) booking = await insertNewBooking();

        // The household finds out when the client confirms, not when Shine next
        // opens the app. The booking's own date wins: on a reuse it is the
        // maintained one, and finalEventDate is the client record's stale copy.
        await addGigToFamilyNote((booking && booking.event_date) || finalEventDate,
                                 booking && booking.start_time, finalClientName);

        // A questionnaire that is already filled in is not asked for again.
        // Reusing the booking is what makes this reachable: before, every pass
        // made a brand new row that genuinely had no answers on it.
        if (booking && intakeAlreadyCompleted) {
          console.log(`select-package: booking ${booking.id} already has a completed questionnaire -- not sending another`);
        }

        if (booking && !intakeAlreadyCompleted) {
          const intakeLink = `https://shine-booking.vercel.app/intake.html?bid=${booking.id}`;
          const firstName = finalClientName ? finalClientName.split(' ')[0] : 'there';

          if (intakeChannel === 'email') {
            const intakeEmailText = `Hi ${firstName},\n\nThank you so much for booking — I'm really looking forward to your event!\n\nTo get everything set up, including your performance agreement, could you fill out this short questionnaire?\n\n${intakeLink}\n\nIt only takes a couple of minutes and helps me personalize the show for you and your guests.\n\nShine, The Mentalist\n+1 (737) 271-5308\nwww.texasmentalist.com`;
            await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RESEND_KEY}` },
              body: JSON.stringify({
                from: 'Shine, The Mentalist <shine@texasmentalist.com>',
                to: finalClientEmail,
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
                  client_id: finalClientId, channel: 'email', direction: 'outbound',
                  content: intakeEmailText, status: 'sent', to_address: finalClientEmail,
                  email_subject: 'Thank you for booking! Quick questionnaire inside'
                })
              });
            } catch (logErr) { console.error('Package-select intake email log failed:', logErr.message); }
          } else if (intakeChannel === 'sms') {
            const intakeSmsBody = `Hi ${firstName}, thank you so much for booking! Here's a quick 2-minute questionnaire so I can personalize your show and get your performance agreement ready: ${intakeLink}`;
            const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`;
            const twilioAuth = Buffer.from(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`).toString('base64');
            await fetch(twilioUrl, {
              method: 'POST',
              headers: { 'Authorization': `Basic ${twilioAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                From: process.env.TWILIO_FROM,
                To: finalClientPhone,
                Body: intakeSmsBody
              }).toString()
            });
            try {
              await fetch(`${process.env.SUPABASE_URL}/rest/v1/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'apikey': process.env.SUPABASE_SECRET_KEY, 'Authorization': `Bearer ${process.env.SUPABASE_SECRET_KEY}` },
                body: JSON.stringify({
                  client_id: finalClientId, channel: 'sms', direction: 'outbound',
                  content: intakeSmsBody, status: 'sent', to_address: finalClientPhone
                })
              });
            } catch (logErr) { console.error('Package-select intake SMS log failed:', logErr.message); }
          }

          await fetch(`${process.env.SUPABASE_URL}/rest/v1/clients?id=eq.${finalClientId}`, {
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
        console.error('Send intake on readyToBook failed:', intakeErr);
      }
    }

    res.status(200).json({ success: true, booked: !!readyToBook, status: clientStatus });

  } catch(e) {
    console.error('Select package error:', e);
    res.status(500).json({ error: e.message });
  }
}
