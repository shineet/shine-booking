# 07 bark-bach-polite-optout



Setup: bark. Persona: You are Jessica. You reply that you went with someone else and ask not to be texted again.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"b79a9a88-4c5b-435e-a085-3e721956b581","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. An interactive show for 15 girls at your East Austin Airbnb sounds like a really fun night. Are you still looking at Saturday, February 20, and roughly what time were you hoping to start?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi, thanks for getting back to me. I've actually already booked someone else for Megan's bachelorette, so you can take me off the list. Please don't text me again. Thanks.

**AURA** (sms): Got it, you won't hear from us again. Best wishes for the event!



```json

{
  "n": 7,
  "slug": "bark-bach-polite-optout",
  "setup": "bark",
  "channel_final": "sms",
  "status": "opted_out",
  "price_mode": "set",
  "customer_turns": 1,
  "aura_messages": 2,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 1,
    "issue": "Reply is appropriate and respectful for an opt-out, though 'Best wishes for the event!' is slightly generic and the first outreach used 'Shine the Mentalist's team' wording that felt a bit stiff."
  },
  "seconds": 10,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "opt_out",
    "opt_out",
    "message_sent"
  ]
}

```