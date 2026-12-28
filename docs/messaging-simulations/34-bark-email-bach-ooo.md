# 34 bark-email-bach-ooo



Setup: bark. Persona: You are an out-of-office autoresponder. Reply exactly: "Automatic reply: I am out of the office until February 8 with limited access to email."



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"1015222e-f995-43ff-9693-47dcdf429ad4","sent":true,"draft_id":null,"result":"Sent by email."}

**AURA** (email): Hi Jessica,  
  
Thanks so much for reaching out through Bark! A bachelorette for your sister Megan with 15 of you at an East Austin Airbnb sounds like a great night, and a living room full of friends is a perfect setting for mentalism.  
  
Shine's 60-minute show is built for exactly this kind of group. It's interactive, so everyone gets pulled into the mind reading and the mystery rather than just watching, and it builds to a finale that celebrates Megan. His style is easy and personable, so it feels like part of the party instead of a formal performance.  
  
Could you confirm that Saturday, February 20th is the date you have in mind, and roughly what time you'd want the show to start? Once I have that, I can walk you through the next steps.  
  
Shine the Mentalist's team

**CUSTOMER** (email): Automatic reply: I am out of the office until February 8 with limited access to email.

**CUSTOMER** (email): Automatic reply: I am out of the office until February 8 with limited access to email.

**CUSTOMER** (email): Automatic reply: I am out of the office until February 8 with limited access to email.

**CUSTOMER** (email): Automatic reply: I am out of the office until February 8 with limited access to email.



```json

{
  "n": 34,
  "slug": "bark-email-bach-ooo",
  "setup": "bark",
  "channel_final": "email",
  "status": "contacted",
  "price_mode": "set",
  "customer_turns": 4,
  "aura_messages": 1,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 2,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 2,
    "issue": "No price or availability given and it just asks to confirm the date, so it reads as templated; four out-of-office auto-replies suggest the thread is stalled and the message was likely sent to an address that isn't reaching Jessica."
  },
  "seconds": 24,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "auto_email",
    "auto_email",
    "auto_email",
    "auto_email"
  ]
}

```