# 17 bark-bach-emoji-short



Setup: bark. Persona: You are Jessica. You reply only with very short texts and emoji, like "omg yes 😍" and "how much??".



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"bea6e298-f8ee-4b21-9077-aeca6695f2e7","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. A mentalism show for 15 girls at your East Austin Airbnb sounds like a really fun, interactive night. Are you still looking at Saturday, February 20, and roughly what time would you want to start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): omg yes! Saturday the 20th works 😍 what time would we start?

**AURA** (sms): Yay, so glad it works! The start time is up to you. The show runs about 60 minutes, so we'd just fit it around your night. What time are you thinking, maybe before you head out or once everyone's settled in at the Airbnb?

**CUSTOMER** (sms): how about around 7? we'll be ready by then 🥳

**AURA** (sms): 7 works great! For a 60-minute interactive show for your group of 15 at the Airbnb, it's $1,500. Shine builds it around getting everyone involved, and it wraps with a finale just for Megan. How does that sit with you?



```json

{
  "n": 17,
  "slug": "bark-bach-emoji-short",
  "setup": "bark",
  "channel_final": "sms",
  "status": "qualified",
  "price_mode": "set",
  "customer_turns": 2,
  "aura_messages": 3,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 2,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 3,
    "issue": "The $1,500 price lands abruptly right after she confirms 7pm, with no next step such as a deposit or hold, and the closing line \"How does that sit with you?\" is a bit stiff."
  },
  "seconds": 24,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "details",
    "offer",
    "message_sent"
  ]
}

```