# 13 bark-bach-asks-call



Setup: bark. Persona: You are Jessica. You say texting is annoying and ask if Shine can just call you tomorrow afternoon.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"c0c43b3e-21e8-4e1c-b2aa-f21a18f2fff5","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. A fun, interactive night for 15 girls at your East Austin Airbnb is right up Shine's alley. Are you still planning on February 20, and what time are you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hey, yeah I'm around. Texting back and forth is kind of annoying for me though. Could Shine just give me a call tomorrow afternoon? Easier to talk through the details.

**AURA** (sms): Absolutely, Jessica. I've passed it to Shine and he'll give you a call tomorrow afternoon himself. Talk soon!

**CUSTOMER** (sms): Perfect, thanks! Talk to him tomorrow.

**AURA** (sms): Sounds great, Jessica. Shine will call you tomorrow afternoon to go through the details for Megan's night.



```json

{
  "n": 13,
  "slug": "bark-bach-asks-call",
  "setup": "bark",
  "channel_final": "sms",
  "status": "callback_requested",
  "price_mode": "set",
  "customer_turns": 2,
  "aura_messages": 3,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Last reply is a slightly redundant restatement, and it never confirms a phone number or the specific time of the call, but it honors her request cleanly."
  },
  "seconds": 31,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "callback",
    "message_sent",
    "message_in",
    "callback",
    "message_sent"
  ]
}

```