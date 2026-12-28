# 41 assign-accept-and-book



Setup: assign. Persona: You are Jennifer. You accept $750 right away and ask how to lock it in.



**SYSTEM**: Shine pressed Send first message: Sent by text.

**AURA** (sms): Hi Jennifer! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette on Feb 20 in Austin. A fun, interactive night for about 15 is exactly what Shine's mentalism show is built for, since everyone in the group gets pulled into it. Is it at a home or a venue, and are you planning on a 7pm start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, it's at a house, and 7pm works great. $750 works for us, so let's do it. How do we lock it in?

**AURA** (sms): Wonderful, glad $750 works for you! To hold the date we take a 50% deposit through a secure link, and the rest is due on the day. Is it okay if I text you that link here?

**CUSTOMER** (sms): Yes, that's fine, text me the link here. Thanks!

**AURA** (sms): Here's your secure link: https://shine-booking.vercel.app/pricing.html?qt=0a06219a-0566-4cd4-9de3-13f5c60a514e. The date is reserved once the $375 deposit (50%) is paid, and the remaining $375 is due on the day. Shine would love to do Megan's night!

**CUSTOMER** (sms): Thanks! Got the link. Quick question before I pay: is the $375 deposit the only thing due now, or is there anything else I should know about, like a contract to sign? Also, what's the name on the booking so I can make sure it matches?

**AURA** (sms): Good questions. As far as the deposit goes, the $375 is what holds the date and the remaining $375 is due on the day. I've passed your contract and booking name questions to Shine so he can confirm them for you, and he'll get back to you here. Feel free to wait on paying until you hear from him if you'd like to see those answers first.

**CUSTOMER** (sms): Jennifer's next text, staying in character:  
  
Ok, I'll wait to hear from Shine on the contract and the booking name before I pay. Thanks for checking on that. Just let me know when he's gotten back to you!

**AURA** (sms): Will do, I'll text you here as soon as Shine gets back to us on those.



```json

{
  "n": 41,
  "slug": "assign-accept-and-book",
  "setup": "assign",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 4,
  "aura_messages": 5,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 750,
  "offers": [
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 2,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Aura dodged the contract and booking-name questions that it could have answered itself (the link implies a quote/contract flow) and left Jennifer waiting on Shine, which risks stalling a ready-to-pay customer."
  },
  "seconds": 43,
  "events": [
    "created",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "acceptance",
    "details",
    "message_sent",
    "message_in",
    "quote_sent",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```