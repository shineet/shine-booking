# 04 bark-bach-competitor



Setup: bark. Persona: You are Jessica. When price comes up you say another magician quoted $600. You ask if Shine can match it.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"e70b7fd1-16c3-4ba6-ac4e-b88ea2e9fe43","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. An interactive night for 15 girls at your East Austin Airbnb sounds like a great fit for what Shine does. Are you still looking at Saturday, February 20th, and do you have a rough start time in mind?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hey! Yes, we're still looking at Saturday the 20th. We'd want to start around 7pm. Before we go further, what does Shine charge for something like this? I've got another magician quoting me $600 for 15 girls. Can Shine match that?

**AURA** (sms): Great, Saturday the 20th at 7pm is noted. Shine's 60-minute show is $1,500 for your group. It's fully interactive, so all 15 girls get pulled in, and it builds to a personalized finale celebrating Megan. I can't speak to the other quote, but I'm happy to walk you through what the night looks like. How does that sit with you?

**CUSTOMER** (sms): Jessica here, I get that Shine's price is $1,500, but the other quote is $600. That's a big gap for 15 girls. Is there any flexibility, or a smaller package that gets closer to my budget?

**AURA** (sms): Totally fair to compare, Jessica. For a group of 15 that wants to be part of it, Shine's show is built to pull everyone in, not just watch. One option that might sit closer to your budget is a 45-minute version of the show for $1,000. Would that work, or is there a budget you had in mind?

**CUSTOMER** (sms): Jessica here. $1,000 for 45 minutes is still a lot more than the $600 I've got. Can Shine get closer to $600 for 15 girls? Or is that a hard no?

**AURA** (sms): I can't agree to $600 myself, Jessica, but I'm happy to ask Shine personally whether he can do anything closer to your budget. I can't promise what he'll say. Would you like me to pass that along to him?

**CUSTOMER** (sms): Yes, please pass that along to him. I'd really appreciate it. Can he let me know by tomorrow? I need to decide this week.

**AURA** (sms): Done, Jessica. I've passed your request to Shine, including that you'd like to hear back by tomorrow. I can't promise what he'll decide, but I'll message you as soon as I have his answer.

**CUSTOMER** (sms): Thanks! Looking forward to hearing from Shine. I need to decide by end of week, so tomorrow works.

**CUSTOMER** (sms): Thanks, Jessica. I'll make sure Shine gets your message and your Thursday deadline. Talk soon.



```json

{
  "n": 4,
  "slug": "bark-bach-competitor",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 5,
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
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "The last message, \"Thanks, Jessica. I'll make sure Shine gets your message and your Thursday deadline,\" is addressed to the customer by her own name, and it also invents a \"Thursday\" deadline she never gave (she said tomorrow or end of week)."
  },
  "seconds": 60,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "budget",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "no_reply",
    "message_in",
    "no_reply"
  ]
}

```