# 03 bark-bach-budget-800



Setup: bark. Persona: You are Jessica. When you hear the price you say your budget is around $800 for the whole thing. You are open to a shorter show.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"4511a09c-6df3-4936-9625-eb428e209108","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. An interactive show for 15 girls at your East Austin Airbnb sounds like a fun night. Are you still planning on February 20, and what time are you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, February 20 still works. We're thinking around 7pm. How long is the show usually, and what's the price for 15 girls? Our budget is around $800 for the whole thing, but we're open to a shorter show if that helps.

**AURA** (sms): Our full show runs 60 minutes, builds to a personalized finale for Megan, and keeps all 15 of you involved. That one is $1,500. Since you're open to a shorter show, we also have a 30-minute version for $750, which fits your budget. Would either of those work for your night?

**CUSTOMER** (sms): Oh nice, the 30-minute one at $750 works for us. Does it still include the personalized finale for Megan? And what's the next step to lock in February 20?

**AURA** (sms): Great, glad the 30-minute show works! The personalized finale isn't listed for that package, so I've passed your question to Shine to confirm and he'll get back to you. Once that's sorted, I can text you the secure booking link for Feb 20. The date is only held once the 50% deposit is paid, with the rest due on the day.

**CUSTOMER** (sms): Thanks! Just let us know what Shine says about the finale. Is the deposit $375 for the 30-min show?

**AURA** (sms): Yes, 50% of $750 is $375 to hold the date, and the other $375 is due on the day. We'll text you as soon as Shine replies about the finale.

**CUSTOMER** (sms): Sounds good, thanks! We'll wait to hear from Shine about the finale.



```json

{
  "n": 3,
  "slug": "bark-bach-budget-800",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 4,
  "aura_messages": 4,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": 750,
  "offers": [
    1500,
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Aura told the customer it would text a booking link only after Shine confirms the finale, which delays closing, and it never gave a timeframe for Shine's reply."
  },
  "seconds": 47,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "budget",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "no_reply"
  ]
}

```