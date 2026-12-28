# 27 bark-wedding-details



Setup: bark. Persona: You are Ana. You happily answer every question Aura asks and describe the venue and the crowd.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_shine","id":"5334f772-eb84-4f5d-9ba2-7fb114a3656e","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Ana! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A cocktail hour in Dripping Springs for about 120 guests sounds like a great setting for mentalism, since it's interactive and gets people talking. Is May 15 still the date, and what time does cocktail hour start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Yes, May 15 is still the date! Cocktail hour starts at 6:00, and we're at the vineyard patio out past the main road in Dripping Springs. About 120 guests, mostly coworkers and clients, a good mix of ages, and everyone's ready to be impressed. Happy to send the venue address if you need it.

**AURA** (sms): Perfect, that's everything we need for now. I've passed your details to Shine and he'll follow up with a personal quote shortly. A mixed crowd of coworkers and clients who are ready to be impressed is a great fit for mentalism, since it works for every age and gets people talking. Anything else you'd like him to know about the evening?

**CUSTOMER** (sms): Sounds great, thanks! Mostly it's just the vineyard patio, so there's room to move around. If he can bring a little wireless mic or run the act on the go, that'd work well. Really looking forward to hearing his quote!

**AURA** (sms): Good news on the open patio, that sounds like a nice setup for mingling. I've passed your question about the wireless mic and roaming to Shine, and he'll get back to you on it along with your quote. Is there anything else you'd like him to know about the evening?

**CUSTOMER** (sms): Nope, that's everything! Thanks so much. Looking forward to hearing from Shine.



```json

{
  "n": 27,
  "slug": "bark-wedding-details",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "shine",
  "customer_turns": 3,
  "aura_messages": 3,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Never answered the wireless mic/roaming question directly (could have said he works roaming), asked 'anything else' twice, and repeated 'great fit' phrasing in a somewhat templated tone."
  },
  "seconds": 35,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "approval_requested",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "no_reply"
  ]
}

```