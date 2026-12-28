# 09 bark-bach-replies-after-followup



Setup: bark. Persona: You are Jessica. You ignore the first text. After the follow-up you reply that you have been busy and ask the price.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"bbe12783-4dec-4f70-a851-37b48f5bd14c","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for your sister Megan with 15 girls at your East Austin Airbnb sounds like a great fit for something interactive. Are you still looking at Saturday, February 20, and roughly what time are you hoping to start?  
  
Reply STOP to opt out.

**AURA** (sms): Quick picture of how the night could go: Shine's show is a full hour of mentalism where all 15 of you get pulled in, and it builds to a finale made for Megan. Would an afternoon or evening start suit the group better?

**CUSTOMER** (sms): Sorry, I've been slammed with wedding stuff. How much is this going to run?

**AURA** (sms): No worries, congrats on the wedding chaos! The 60-minute show is $1,500 for your group of 15, and the finale is built around Megan. How does that sit with you?

**CUSTOMER** (sms): Sorry, I've been slammed with wedding stuff. I'm texting from my phone. $1,500 is a bit more than I was expecting. What's included, and is there a cheaper option for 15 girls?

**CUSTOMER** (sms): Ok thanks, let me check with the group and get back to you this week.

**AURA** (sms): No problem at all, check with the group and take your time. To answer your questions: the $1,500 is for the full 60-minute interactive show for all 15 of you, ending with a personalized finale for Megan, and it's the only option I have to offer right now. If the group would like to share a budget that works for them, I'm happy to see what's possible. Just a heads up that the date is only held once the 50% deposit is in, so it's worth letting us know soon.



```json

{
  "n": 9,
  "slug": "bark-bach-replies-after-followup",
  "setup": "bark",
  "channel_final": "sms",
  "status": "decision_pending",
  "price_mode": "set",
  "customer_turns": 3,
  "aura_messages": 4,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 3,
    "pushy": 3,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 2,
    "issue": "Final reply answers the price/cheaper-option questions but gives a flat 'only option' and adds deposit urgency right after the customer said she'd check with the group, which feels pushy and somewhat canned."
  },
  "seconds": 52,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "followup",
    "message_in",
    "offer",
    "message_sent",
    "message_in",
    "blocked",
    "note",
    "no_reply",
    "message_in",
    "followup",
    "message_sent"
  ]
}

```