# 35 bark-email-unsubscribe



Setup: bark. Persona: You are Jessica. You reply only with the word: unsubscribe



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"ac7ecc9e-9ef2-49ea-b1a5-19570749e86e","sent":true,"draft_id":null,"result":"Sent by email."}

**AURA** (email): Hi Jessica,  
  
Thank you for reaching out on Bark! A bachelorette for your sister Megan, with 15 of you at your East Austin Airbnb on February 20, sounds like a great setup for what Shine does best. His show is interactive mentalism that gets everyone involved, so the whole group is part of the fun rather than just watching, and it builds to a finale celebrating Megan.  
  
To point you in the right direction, what time are you thinking of starting the evening? And is Megan someone who loves being in the spotlight, or would she prefer the fun to be shared around the group?

**CUSTOMER** (email): unsubscribe

**AURA** (email): Understood, you won't receive any more emails from us about this. Thank you, and best wishes for the event.



```json

{
  "n": 35,
  "slug": "bark-email-unsubscribe",
  "setup": "bark",
  "channel_final": "email",
  "status": "opted_out",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 2,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 1,
    "issue": "The unsubscribe reply is handled correctly and briefly, but the first email was templated, gave no price or next step, and asked two questions before any value."
  },
  "seconds": 14,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "opt_out",
    "opt_out",
    "message_sent"
  ]
}

```