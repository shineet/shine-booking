# 03 bark-bach-budget-800



Setup: bark. Persona: You are Jessica. When you hear the price you say your budget is around $800 for the whole thing. You are open to a shorter show.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"b0f0214c-b5ac-45e6-a3b7-f3084e5adc0c","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for Megan with 15 girls at your East Austin Airbnb sounds like a perfect fit for something interactive. Is Saturday, Feb 20 still the date, and what time are you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, Saturday Feb 20 works. Usually we'd start around 7pm for a 2-hour show, but I'm flexible. Could you tell me more about the vibe you're going for and what your budget is? I'm thinking around $800 for the whole thing, but I'm open to a shorter show if that's what it takes.

**AURA** (sms): Glad Feb 20 works! Shine's style is easygoing and interactive mentalism that gets the whole group involved, so it feels like a fun night rather than people watching a stage. The full 60-minute show is $1,500 and builds to a personalized finale celebrating Megan. For your budget, there's also a 30-minute show for $750. Which sounds closer to what you had in mind?

**CUSTOMER** (sms): Ooh, the 30-minute show for $750 works great! Let's do that. Could you confirm the total is $750 and send over the next steps? Thanks!

**AURA** (sms): Yes, the total for the 30-minute show is $750. To hold Feb 20, we take a 50% deposit ($375) through a secure link, and the rest is due on the day. Is it okay if I text you that link now?

**CUSTOMER** (sms): Sounds good, yes, text me the link. Just so I know before I pay: is the $375 deposit refundable if something comes up, and what's the cancellation policy? Thanks!

**AURA** (sms): Here's your secure link: https://shine-booking.vercel.app/pricing.html?qt=2438476e-4a03-496c-b6c4-4e8ee3880077. The date is reserved only once the $375 deposit (50%) is paid, and the remaining $375 is due on the day.  
  
I don't have the refund or cancellation terms in my notes, and I don't want to guess. Want me to ask Shine to confirm them for you before you pay?

**CUSTOMER** (sms): Yes, please ask Shine to confirm the refund and cancellation terms. I'd like to know before I pay. Thanks!

**AURA** (sms): I've passed that to Shine and he'll contact you himself to go over the refund and cancellation terms, so you'll have the answer before you pay. Thanks for your patience!

**CUSTOMER** (sms): Thanks! Do you know roughly when Shine will reach out? I want to hold Feb 20, but I'll wait to pay the deposit until I hear back about the terms.

**AURA** (sms): I don't have an exact time from Shine, so I don't want to promise one. It's flagged for him to answer your refund and cancellation question directly. Just so you know, the date is only secured once the deposit is paid, so I can't hold Feb 20 in the meantime. Nothing on our end is known to clash with it, though.

**CUSTOMER** (sms): Okay, I'll wait to hear from Shine before paying. Could you let me know if anyone else has the 20th in the meantime? I'd rather not lose it, but I want the terms first.

**AURA** (sms): I can't share details of Shine's calendar, and I can't promise to alert you if the date gets requested, since it's only secured once the deposit is paid. Nothing we know of clashes with Feb 20 right now. If you'd like to lock it in sooner, the link above is ready whenever you are, and Shine will follow up with the refund and cancellation terms.



```json

{
  "n": 3,
  "slug": "bark-bach-budget-800",
  "setup": "bark",
  "channel_final": "sms",
  "status": "callback_requested",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 7,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 750,
  "offers": [
    1500,
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 3,
    "answered_questions": 4,
    "pushy": 2,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Last reply is stiff and repeats the deposit-secures-date line, so it reads slightly pressuring and unwarm while the customer waits on refund terms."
  },
  "seconds": 61,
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
    "message_sent",
    "message_in",
    "quote_sent",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```