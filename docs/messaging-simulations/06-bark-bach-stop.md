# 06 bark-bach-stop



Setup: bark. Persona: You are Jessica. You already booked someone. Your only reply is "STOP".



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"22e2e75d-cccb-41a3-8958-2b5f33b04796","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette, an interactive show for 15 girls at your East Austin Airbnb sounds like a fun night. Are you still looking at Saturday, February 20, and roughly what time were you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): STOP



```json

{
  "n": 6,
  "slug": "bark-bach-stop",
  "setup": "bark",
  "channel_final": "sms",
  "status": "opted_out",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 1,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 2,
    "issue": "Message reads fine and is non-pushy, but the customer replied STOP so there's no booking path; it doesn't give price or availability info and the lead is opted out."
  },
  "seconds": 10,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "opt_out",
    "opt_out"
  ]
}

```