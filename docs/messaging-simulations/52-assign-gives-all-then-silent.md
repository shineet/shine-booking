# 52 assign-gives-all-then-silent



Setup: assign. Persona: You are Jennifer. You answer the first question fully (date, time 7pm, 15 people, Airbnb) then go silent.



**SYSTEM**: Shine pressed Send first message: Sent by text.

**AURA** (sms): Hi Jennifer! It's Shine the Mentalist's team here. Thanks for reaching out on Bark, a bachelorette for Megan on Feb 20 with about 15 guests sounds like a great night. Shine's show is interactive mentalism that gets the whole group involved, so it should fit what you're after. Will it be at a home or a venue, and is Megan happy to be in the spotlight a bit?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi, yes that's right! It's Jennifer. We're looking at Feb 20, 7pm, about 15 people, at an Airbnb. Megan is up for some spotlight stuff, she's a good sport. Let me know what you need from us.

**AURA** (sms): Thanks Jennifer, that's all we need for now. For a group of 15 at an Airbnb with Megan up for the spotlight, Shine's 45-minute interactive mentalism show would be a great fit, and the price is $750. How does that sit with you?

**AURA** (sms): Hi Jennifer, to answer your question, we don't need much from you. If the $750 works, I can text you a secure link for a 50% deposit to hold Feb 20 at 7pm, and the rest is due on the day. The show works well in a living room, so the Airbnb should be perfect. Any questions I can answer?



```json

{
  "n": 52,
  "slug": "assign-gives-all-then-silent",
  "setup": "assign",
  "channel_final": "sms",
  "status": "qualified",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 3,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 3,
    "pushy": 2,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "The second message jumps to price without discovery and says 'that's all we need for now' to a customer who asked what's needed. The third says 'to answer your question' awkwardly, repeats the ask, and introduces the deposit link before she has agreed to the price."
  },
  "seconds": 53,
  "events": [
    "created",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "offer",
    "message_sent",
    "followup"
  ]
}

```