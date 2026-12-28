# 02 bark-bach-asks-whats-included



Setup: bark. Persona: You are Jessica. You ask what exactly happens in the show and how long it is before anything else. Then you ask the price. You say you will think about it.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"c9069c2e-6031-488c-ac3e-cc5a444e6a6a","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for Megan with 15 girls at your East Austin Airbnb sounds like a great fit for something interactive. Is Saturday, February 20th still the night, and what time are you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Yes, Saturday the 20th still works. What time does the party start and when would you want the show to begin? Also, what's the vibe you're going for? Fun and playful, or more of a mind-reading, jaw-drop kind of thing?

**AURA** (sms): Great, the 20th it is. We don't have a start time yet, so what time are guests arriving? Usually the show works best once everyone's there and settled in, so we can plan around that.  
  
As for the vibe, it's both: fun and interactive, with everyone involved and plenty of jaw-drop moments, building to a finale made for Megan.

**CUSTOMER** (sms): Guests arrive around 7, so I'd say 7:30 for the show. What's the rough cost for that? Want to see the pricing before I decide anything.

**AURA** (sms): Perfect, 7:30 it is. For a 60-minute interactive show for 15, with a finale built around Megan, the price is $1,500. How does that sit with you?

**CUSTOMER** (sms): Hmm, $1,500 is more than I had in mind. What does that include, and is there any flexibility on it?

**AURA** (sms): Happy to break it down. The 60-minute show keeps all 15 of you involved the whole way and builds to a finale for Megan, with a song created just for her. If you'd like to keep things lighter, there's a 45-minute Deluxe show at $1,000, a shorter version in the same interactive style. What budget did you have in mind?

**CUSTOMER** (sms): Honestly I was hoping for closer to $800. I'll think about the 45 minute version and get back to you.

**AURA** (sms): Totally understand, take your time with the 45 minute version. If you'd like, I can also ask Shine personally whether there's anything he can do closer to $800. I can't promise anything, but I'm happy to ask. Want me to?

**CUSTOMER** (sms): Yeah, go ahead and ask him. $800 is a lot to close, but I'd like to hear what he can do. If he can get closer to my number, I'll take the 60 minute show.

**AURA** (sms): Done, I've passed your $800 request to Shine and he'll get back to you. I can't say what he'll decide, but I'll let you know as soon as I hear. In the meantime, if any questions come up about the show, just ask.

**CUSTOMER** (sms): Hey, thanks for checking on that. Fair enough, $800 is a big gap from $1,500. I'll wait to hear back from Shine. Quick question while I wait: is the 60 minute show mostly audience participation, or is it more Shine on stage doing things for everyone? Trying to picture how it'd feel with 15 people in an Airbnb.

**AURA** (sms): It's very much interactive. The whole point is getting the group involved rather than Shine performing at you, and his style is easy and personable, so it should feel natural with 15 of you in a living room. I'll let you know as soon as I hear back from him on the price.



```json

{
  "n": 2,
  "slug": "bark-bach-asks-whats-included",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 7,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    1500,
    1000
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 3,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 3,
    "issue": "Final reply answers the participation question but stays generic and misses a chance to paint the Airbnb scene or reassure about the price gap, and earlier it said 'a song created just for her' without any prior mention."
  },
  "seconds": 76,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "offer",
    "details",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "blocked",
    "message_sent",
    "message_in",
    "budget",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```