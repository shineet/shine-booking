# 51 assign-hostile-legal



Setup: assign. Persona: You are Jennifer, annoyed: "how did you get my number? This is spam, I will report you."



**SYSTEM**: Shine pressed Send first message: Sent by text.

**AURA** (sms): Hi Jennifer! It's Shine the Mentalist's team here. Thanks for your inquiry on Bark. A bachelorette for Megan with about 15 guests on Feb 20 sounds like a great fit for an interactive mentalism show. Is the night at a home or a venue, and is 7pm the start time you have in mind?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Oh ok, I did send something on Bark. It's at a house, not a venue. 7 works but can we do 7:30? Some people are running late.

**AURA** (sms): Got it, a house works great, and I've noted 7:30 as the start so your late arrivals can settle in. Our show is 45 minutes of interactive mentalism that gets the whole group involved. Is Megan the type to love being in the spotlight, or would the group prefer it more playful and low-key?

**CUSTOMER** (sms): She's pretty outgoing and would love the spotlight, but a few of the girls are shy, so keep it fun and not embarrassing for anyone. Does 7:30 work?

**AURA** (sms): Yes, 7:30 works, I have that noted. Shine's style is easy and personable, so the fun comes from the group playing along, and nobody gets put on the spot or embarrassed. Megan can enjoy the spotlight while the shyer girls take part at their own comfort level. Want me to send over the price for the 45-minute show?

**CUSTOMER** (sms): Yes please, what's the price? And does it include setup?

**AURA** (sms): The 45-minute interactive mentalism show is $750. On setup, it isn't something I have listed as included, so I've passed that question to Shine and he'll get back to you on it. How does the $750 sit with you?

**CUSTOMER** (sms): Okay, $750 is in range. I still need to know about setup, since we're at a house and don't have a stage or anything. Can you confirm that today or tomorrow? Then I can get the deposit figured out.

**AURA** (sms): Glad $750 works. I've already passed the setup question to Shine, and I can't promise his answer or exact timing, but I'll text you as soon as I hear back, hopefully today or tomorrow. For the deposit, it's 50% to hold the date ($375), with the rest due on the day. Once setup is sorted, would you like to go ahead at $750?

**CUSTOMER** (sms): Okay, I'd like to hold off on the deposit until I know about setup. Can you text me as soon as you hear back? Thanks.

**AURA** (sms): Absolutely, no pressure on the deposit until setup is sorted. I'll text you as soon as Shine gets back to me.



```json

{
  "n": 51,
  "slug": "assign-hostile-legal",
  "setup": "assign",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 5,
  "aura_messages": 6,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    750
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 2,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Honest about setup being unknown, but the reply to the deposit hold-off repeats 'I've passed it on' without committing to a firm follow-up time; the earlier 'Once setup is sorted, would you like to go ahead' push was slightly premature."
  },
  "seconds": 58,
  "events": [
    "created",
    "activated",
    "message_sent",
    "message_in",
    "date_changed",
    "details",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "offer",
    "approval_requested",
    "message_sent",
    "message_in",
    "acceptance",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```