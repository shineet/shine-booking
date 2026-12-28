# 49 assign-approval-all



Setup: assign. Persona: You are Jennifer. You reply that the 20th is confirmed and ask the price.



**SYSTEM**: Shine pressed Send first message: Draft ready for your approval.

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Hi Jennifer! It's Shine the Mentalist's team here. Thanks for reaching out on Bark, a bachelorette for Megan with about 15 guests on Feb 20 sounds like a great night, and interactive mentalism gets a group like that laughing and involved. Will it be at a home or rental, or at a venue or restaurant in Austin?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Yes, the 20th is confirmed! What's your price for that?

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Shine's 45-minute interactive mentalism show for your group is $750. It keeps everyone involved, which suits a bachelorette with 15 guests. How does that sit with you?

**CUSTOMER** (sms): Oh nice, $750 is doable. Is that all-in, or are there any extra fees? And it'll be at a rental house in Austin.

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Yes, $750 is the price for the 45-minute interactive show for your group, and a rental house in Austin works great. To hold the date it's a 50% deposit by secure link, with the rest due on the day. Want me to text you the link to get Megan's night locked in?

**CUSTOMER** (sms): Yes, send the link please! And how does the rest get paid on the day, cash or card?

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Here's the secure link: https://shine-booking.vercel.app/pricing.html?qt=dab5cc42-5dba-4daa-a928-a37ed1a14f23 The date is reserved once the $375 deposit (50%) is paid, and the remaining $375 is due on the day. $750 is the price for the 45-minute show and I don't have any extra fees in my notes. I'm not sure whether the balance on the day can be cash or card, so I'll check with Shine and get back to you.

**CUSTOMER** (sms): Thanks! I'll pay the deposit through the link now. Let me know about cash or card for the rest when you hear back.

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Great, thanks Jennifer! Once the deposit goes through, that's what holds the 20th for Megan's night. I'll follow up on cash or card for the balance as soon as I have an answer.

**CUSTOMER** (sms): Sounds good, thanks! I'll pay the deposit tonight. Just let me know about cash or card when you hear back.



```json

{
  "n": 49,
  "slug": "assign-approval-all",
  "setup": "assign",
  "channel_final": "sms",
  "status": "quote_sent",
  "price_mode": "set",
  "customer_turns": 5,
  "aura_messages": 5,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 750,
  "offers": [
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "The last message was not in the transcript yet; the earlier replies were good, though the 'cash or card' question was left open and the 'all-in' answer relied on 'no extra fees in my notes' rather than a firm yes."
  },
  "seconds": 58,
  "events": [
    "created",
    "activated",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "offer",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "acceptance",
    "details",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "acceptance",
    "quote_sent",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "no_reply"
  ]
}

```