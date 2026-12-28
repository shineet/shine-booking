# 46 assign-email-switch-to-text



Setup: assign. Persona: You are Jennifer. After the first email you say texting is easier and ask to continue by text.



**SYSTEM**: Shine pressed Send first message: Sent by email.

**AURA** (email): Hi Jennifer,  
  
Thank you for reaching out through Bark! A bachelorette party for Megan on February 20 with about 15 guests sounds like a great night, and Shine would love to be part of it.  
  
Since you want something fun and interactive, I think his 45-minute interactive mentalism show would be a great fit. It gets the whole group involved, with Shine's easy, personable style, so everyone is part of the fun instead of just watching.  
  
Two quick questions so I can point you in the right direction: will the party be at a home or a venue in Austin, and is 7:00 PM the start time you have in mind?

**CUSTOMER** (sms): Hi! Thanks so much for getting back to me so quickly. It's at a rented house in East Austin, and 7:00 works great. Would you mind telling me your pricing and what the 45 minutes would look like for a group of 15? Texting is easier for me to keep up with, so would you be okay continuing by text? My number is 512-555-0148.  
  
Thanks,  
Jennifer

**AURA** (sms): Hi Jennifer, texting works great. The 45-minute show is interactive mentalism for the whole group, so all 15 of you are part of it rather than just watching, and Shine keeps it easy and fun for Megan and her friends. The price is $750 for the show. How does that sit with you?  
  
Reply STOP to opt out.



```json

{
  "n": 46,
  "slug": "assign-email-switch-to-text",
  "setup": "assign",
  "channel_final": "sms",
  "status": "qualified",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 2,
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
    "answered_questions": 2,
    "pushy": 2,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Gave a price but only vaguely answered what the 45 minutes looks like, and ended with 'How does that sit with you?' instead of offering concrete next steps."
  },
  "seconds": 22,
  "events": [
    "created",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "offer",
    "channel_switched",
    "message_sent"
  ]
}

```