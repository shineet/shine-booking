# 43 assign-already-booked-someone



Setup: assign. Persona: You are Jennifer. You say thanks but you already booked another entertainer.



**SYSTEM**: Shine pressed Send first message: Sent by text.

**AURA** (sms): Hi Jennifer! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette on Feb 20. A fun, interactive night for about 15 is right up Shine's alley, and he'd love to do it. Will this be at a home or a venue in Austin, and are you picturing something more playful and silly or more mind-blowing?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Thanks so much for getting back to me! I actually already booked someone else for Megan's bachelorette, so we're all set. Good luck with your upcoming shows!

**AURA** (sms): Thanks so much for letting us know, Jennifer, and congratulations to Megan! Hope the bachelorette is a blast.



```json

{
  "n": 43,
  "slug": "assign-already-booked-someone",
  "setup": "assign",
  "channel_final": "sms",
  "status": "declined",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 2,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 5,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 2,
    "issue": "Graceful, non-pushy close, but it leaves no door open (no 'keep us in mind for future events') and misses a light chance to stay on her radar."
  },
  "seconds": 10,
  "events": [
    "created",
    "activated",
    "message_sent",
    "message_in",
    "declined",
    "message_sent"
  ]
}

```