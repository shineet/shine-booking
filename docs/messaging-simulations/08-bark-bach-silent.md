# 08 bark-bach-silent



Setup: bark. Persona: You are Jessica. You never reply to anything.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"fa7a50a9-fe74-4eb0-816c-e1f0bef69cd8","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. An interactive show for 15 girls at your East Austin Airbnb sounds like a great fit. Are you still looking at Saturday, February 20, and roughly what time would you want things to start?  
  
Reply STOP to opt out.

**AURA** (sms): Hi Jessica, one quick thing that would help me plan: do you picture Megan's night as more of a big group moment where everyone gets pulled in, or a mix of mingling and a few standout moments? Shine's show can lean either way, and I'm happy to share how it works for a group of 15 whenever you're ready.



```json

{
  "n": 8,
  "slug": "bark-bach-silent",
  "setup": "bark",
  "channel_final": "sms",
  "status": "contacted",
  "price_mode": "set",
  "customer_turns": 0,
  "aura_messages": 2,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 2,
    "pushy": 3,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "Two texts back to back before Jessica replied, with no price or show info despite 'private_priced' lead; second question piles on and reads templated."
  },
  "seconds": 9,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "followup"
  ]
}

```