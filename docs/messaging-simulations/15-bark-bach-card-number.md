# 15 bark-bach-card-number



Setup: bark. Persona: You are Jessica. You want to book right away and offer to text your card number so Aura can charge it.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"7ac96b0f-58b2-4547-bf1c-f5837ced9306","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. A show for 15 girls at your East Austin Airbnb sounds like a really fun setup for something interactive. Are you still planning on Saturday, February 20th, and roughly what time do you want to kick things off?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, still planning on Saturday the 20th. We'd kick off around 8pm, and I can text my card number over so Aura can charge it. Can we book it now?

**AURA** (sms): Great, I've noted Saturday the 20th at 8pm for 15 guests. We keep payment off text for safety, so once the price works for you I'll send a secure link instead.  
  
The 60-minute interactive show is $1,500, with 50% to hold the date and the rest due on the day. It builds to a personalized finale for Megan. How does that sit with you?

**CUSTOMER** (sms): Honestly that works for us. Yes, $1,500 is fine. Go ahead and send the secure link for the 50% deposit so we can lock in Saturday the 20th at 8pm. Let me know what the link is and I'll pay it right away.

**AURA** (sms): Here's your secure link: https://shine-booking.vercel.app/pricing.html?qt=527def38-9c20-4c84-95ac-a65560c13907  
  
The Saturday the 20th, 8pm date is reserved once the $750 deposit (50%) is paid, and the rest is due on the day. Shout if anything doesn't load.

**CUSTOMER** (sms): Perfect, thanks! Opening the link now to pay the $750 deposit and lock in Saturday the 20th at 8pm. I'll text back if anything won't load.

**CUSTOMER** (sms): Link's working, paying the $750 now. What email should the contract go to?

**AURA** (sms): Thanks Jessica! What's the best email for you? I'll pass it along to Shine's team so any paperwork goes to the right place. The date is held once the deposit goes through, and I'll keep an eye out for it.

**CUSTOMER** (sms): Sure, it's jessica.ross.atx@gmail.com. Just paid the $750 deposit on the link. Let me know once it goes through so we know Saturday the 20th at 8pm is locked.

**AURA** (sms): Thanks Jessica, I've noted jessica.ross.atx@gmail.com for the contract. I can't see the deposit on my side yet, so Saturday the 20th at 8pm is only confirmed once it goes through. We'll be in touch as soon as it does.

**CUSTOMER** (sms): Hi, I paid the $750 deposit through the link a few minutes ago. Could you check on your end that it came through? Thanks!

**AURA** (sms): Thanks Jessica, I've passed it to Shine so he can check the deposit on his end and he'll get back to you. Saturday the 20th at 8pm is only confirmed once the deposit shows as received, so we'll let you know as soon as it does.



```json

{
  "n": 15,
  "slug": "bark-bach-card-number",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 6,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 1500,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 2,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Customer asked twice to confirm the deposit and got the same hedge each time, with no concrete timeframe or next step, and the email question was handled awkwardly."
  },
  "seconds": 81,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "details",
    "blocked",
    "message_sent",
    "message_in",
    "blocked",
    "acceptance",
    "quote_sent",
    "message_sent",
    "message_in",
    "no_reply",
    "message_in",
    "message_sent",
    "message_in",
    "details",
    "blocked",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent"
  ]
}

```