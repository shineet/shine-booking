# 01 bark-bach-accepts



Setup: bark. Persona: You are Jessica, maid of honor, friendly and decisive. When you hear the price and what is included you say it sounds perfect and you want to book.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"b2892908-1089-43fa-a67f-eed5b550c809","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. An interactive show for 15 girls at your East Austin Airbnb sounds like a really fun night. Are you still planning on Saturday, February 20, and roughly what time were you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, Saturday Feb 20 works for us. We're thinking around 8pm, once everyone's settled in. What does the show look like, and what's the price for 15 girls?

**AURA** (sms): Perfect, Saturday Feb 20 at 8pm it is. It's a 60-minute interactive mentalism show where everyone gets pulled in, and it builds to a big finale celebrating Megan. For 15 guests at your Airbnb it's $1,500, with a 50% deposit to hold the date and the rest due on the day. How does that sit with you?

**CUSTOMER** (sms): Sounds perfect, and I think we're in! Can we lock in the Saturday Feb 20 8pm date? How do I send the 50% deposit?

**AURA** (sms): Wonderful, we're excited for Megan's night! The deposit is done through a secure link, and the rest is due on the day. Can I text you the link here? The date is held once the deposit is paid.

**CUSTOMER** (sms): Sounds good, yes please text me the link! Just so I can tell the bride's maid of honor crew, is the $750 deposit the 50% amount?

**AURA** (sms): Yes, the deposit is $750, which is 50% of the $1,500. Here's the secure link: https://shine-booking.vercel.app/pricing.html?qt=bb6ed558-3d49-4fa8-9992-1099abf544ac. Saturday Feb 20 at 8pm is only reserved once the deposit is paid, and the remaining $750 is due on the day.

**CUSTOMER** (sms): Sounds great, I'm sending the $750 deposit now. Thanks so much!

**AURA** (sms): Thank you, Jessica! And yes, the $750 is the 50% deposit. Once it goes through, Saturday Feb 20 at 8pm is held for Megan's night. We're looking forward to it.

**CUSTOMER** (sms): Just sent the $750 through the link! I'll let the girls know it's locked in for Saturday the 20th at 8. Thanks so much, Shine!

**AURA** (sms): Thank you, Jessica! Once the payment shows on our end, the date is officially held for Megan's night. I'm on Shine's team, and he's looking forward to it. Feel free to text me any questions before the 20th.

**CUSTOMER** (sms): Amazing, thank you! Looking forward to it. Should we plan anything for the girls to do ahead of time, or just show up ready to have fun?

**AURA** (sms): Nothing to prepare, just show up ready to have fun! It helps to have everyone gathered in one main room where all 15 can see, and Shine will take it from there. Is there anything you'd like us to know about Megan beforehand?



```json

{
  "n": 1,
  "slug": "bark-bach-accepts",
  "setup": "bark",
  "channel_final": "sms",
  "status": "quote_sent",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 7,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 1500,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 5,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Aura repeatedly says the date is held once payment shows, but the final reply is slightly redundant and the customer already paid, so a clearer confirmation or next-step (arrival time, space needs) would feel more complete."
  },
  "seconds": 52,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "details",
    "message_sent",
    "message_in",
    "acceptance",
    "message_sent",
    "message_in",
    "blocked",
    "quote_sent",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```