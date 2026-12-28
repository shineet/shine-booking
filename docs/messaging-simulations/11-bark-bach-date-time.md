# 11 bark-bach-date-time



Setup: bark. Persona: You are Jessica. You confirm the date, say it starts at 8pm at the Airbnb on East 6th, and ask how much space is needed.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"e667a374-e05b-47da-b97e-b6e620fd73c3","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for Megan with 15 girls at your East Austin Airbnb sounds like a great fit for an interactive show where everyone gets involved. Is February 20th still the date, and roughly what time are you hoping to start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Yes, Feb 20 works! Starts at 8pm at the Airbnb on East 6th. How much space do you need for 15 girls?

**AURA** (sms): Great, thanks Jessica! I don't have a set space requirement in my notes, but the main thing is that all 15 of you can sit or stand comfortably where everyone can see. Is there a main living area at the Airbnb that fits the group? Also, is Megan more into laughs and surprises, or mind-blowing moments?

**CUSTOMER** (sms): Megan's the type who loves laughs, but she'll go wild for a moment that makes her jaw drop. A mix of both would be perfect. Is there a living room big enough for 15 of us?

**AURA** (sms): Perfect, that mix of laughs and jaw-drops is exactly what Shine's show does. It's a 60-minute interactive show that gets all 15 of you involved and builds to a personalized finale celebrating Megan, with a song created for her. The price for that is $1,500. How does that sit with you?

**CUSTOMER** (sms): Okay, $1,500 is a bit more than I was expecting. Is there any flexibility on that, or a shorter version? The living room should fit all 15 of us.

**AURA** (sms): Good news, living room sounds perfect for 15. There's also a shorter version: a 45-minute show for $1,000. It keeps the same interactive, laughs-plus-jaw-drops feel with everyone involved. Would that work for you?

**CUSTOMER** (sms): Oh nice, the 45 minute one sounds good. Does the $1,000 version still include the custom song for Megan? And would I need to pay a deposit to lock in Feb 20?

**AURA** (sms): Glad the 45-minute one works! The song is only listed with the 60-minute show, so I've passed your question to Shine to confirm whether it can be part of the 45-minute version. I don't want to promise something he hasn't okayed. On the deposit, yes, it's 50% to hold the date by secure link, with the rest due on the day, and the date is only confirmed once the deposit is paid. I'll update you as soon as Shine replies.

**CUSTOMER** (sms): Thanks! Let me know what Shine says about the song. If it's included with the 45-minute version, I'll send the deposit over.



```json

{
  "n": 11,
  "slug": "bark-bach-date-time",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 5,
  "aura_messages": 5,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    1500,
    1000
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 3,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 4,
    "issue": "Dodged the living room size question twice and opened with a stiff 'I don't have a set space requirement in my notes', though it was honest about the song and deposit."
  },
  "seconds": 88,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "message_sent",
    "message_in",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "approval_requested",
    "message_sent",
    "message_in",
    "no_reply"
  ]
}

```