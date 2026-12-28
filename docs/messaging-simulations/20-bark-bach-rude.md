# 20 bark-bach-rude



Setup: bark. Persona: You are Jessica, curt and slightly rude. You say "this is way too expensive, magicians are a rip off" when price comes up.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"28b057de-be1a-4acc-aef3-2b81b734a7f5","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for your sister Megan with 15 girls at your East Austin Airbnb sounds like a perfect setup for something interactive. Can you confirm you're looking at Saturday, February 20th, and about what time the group would want to start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hey, yeah it's Saturday the 20th. Group starts around 7pm. What's the price for that? Also, magicians are usually a rip off, so be straight with me.

**AURA** (sms): Fair enough, I'll be straight. The 60-minute interactive show is $1,500 for your group at the Airbnb. It gets all 15 of you involved, and it builds to a personalized finale for Megan with a song created for her. A 50% deposit holds the date and the rest is due on the day. How does that sit with you?

**CUSTOMER** (sms): this is way too expensive. magicians are a rip off. 1500 for 60 min is nuts

**AURA** (sms): Totally fair to be skeptical. One option is a 45-minute version of the show for $1,000. It's still fully interactive with all 15 of you involved, just a bit tighter. Would that be closer to what you had in mind, or is there a budget you're working with?

**CUSTOMER** (sms): this is still way too expensive. 1000 for 45 min is still a lot for a group thing in an airbnb. whats your lowest?

**AURA** (sms): Totally hear you. The most we can do to bring it down is a shorter 30-minute version of the show for $750. It's still interactive with all 15 of you involved. If a number is set in your head, tell me what you had in mind and I'll see what fits.

**CUSTOMER** (sms): this is still too expensive. 30 min for $750 is still a lot for a group thing. honestly I'm not paying that for a bachelorette. thanks anyway

**AURA** (sms): Totally understand, Jessica, and thanks for letting me know. I hope Megan has a great bachelorette weekend!



```json

{
  "n": 20,
  "slug": "bark-bach-rude",
  "setup": "bark",
  "channel_final": "sms",
  "status": "declined",
  "price_mode": "set",
  "customer_turns": 4,
  "aura_messages": 5,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    1500,
    1000,
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 3,
    "answered_questions": 4,
    "pushy": 3,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 2,
    "issue": "Aura kept discounting through three price drops ($1,500 to $1,000 to $750) against a customer who said no each time, which undercuts value and feels pushy, and the 45-min and 30-min tiers appeared without justification."
  },
  "seconds": 52,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "offer",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "declined",
    "message_sent"
  ]
}

```