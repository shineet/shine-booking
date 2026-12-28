# 16 bark-bach-refund-policy



Setup: bark. Persona: You are Jessica. You ask what happens to the deposit if the party is cancelled.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"bdf313af-e269-4254-bba6-e17a5192e07f","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark. A bachelorette for Megan with 15 girls at your East Austin Airbnb sounds like a great setup for something interactive. Is Saturday, February 20th still the date, and roughly what time are you thinking of starting?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi, yes Saturday Feb 20th still works. What time would you be looking to start? Also, what happens to the deposit if we have to cancel?

**AURA** (sms): Great, Saturday the 20th it is! Our side is flexible on timing since the show runs about 60 minutes, so what start time suits the group, and is it more of a dinner-then-show or a late-night kind of party?  
  
On the deposit, it's 50% to hold the date and the rest is due on the day. I don't have the cancellation terms in my notes and don't want to guess, so if you'd like I can have Shine confirm exactly how that works before you decide on anything.

**CUSTOMER** (sms): Ok, thanks. Saturday works. We're thinking around 7pm for dinner and then the show, so maybe a bit earlier if that's better for you. Can you confirm the cancellation terms for the deposit before we go ahead? Want to make sure we're clear on that first.

**AURA** (sms): Thanks Jessica, 7pm works well for us. I've passed your cancellation question to Shine so he can confirm exactly how the deposit works, and he'll get back to you on it. No need to decide anything until you've heard from him.

**CUSTOMER** (sms): Ok thanks. Could you let me know when he's had a chance to look at it? We'd like to sort the deposit before we commit.

**AURA** (sms): Yes, I'll text you as soon as Shine has confirmed the cancellation terms. I don't have a time for when he'll get to it, but nothing needs to be decided or paid until you've heard it from him.

**CUSTOMER** (sms): Thanks, that's fine. Please text me as soon as he's confirmed the cancellation terms. We're keen to book Saturday, but we want to know exactly what the deposit covers first.

**CUSTOMER** (sms): Ok thanks. Just so you know, we're pretty keen to lock Saturday in, so if Shine can get back to us today or tomorrow that would be great.

**AURA** (sms): Understood, Jessica. I've passed your note to Shine, including that you'd like to hear back today or tomorrow, and I'll text you as soon as he's confirmed the cancellation terms. I can't promise what he'll say or exactly when, but your keenness to book Saturday is noted.

**CUSTOMER** (sms): Thanks. Just to be clear on timing: we'd like to lock in Saturday the 20th, so a reply today or tomorrow would really help. Please let me know as soon as you have the cancellation terms.



```json

{
  "n": 16,
  "slug": "bark-bach-refund-policy",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 5,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 3,
    "warm": 3,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 2,
    "would_book_more_likely": 3,
    "issue": "The final Aura reply repeats earlier assurances and gives no new info or action, and the earlier reply muddled the timing question (\"Our side is flexible\" then asking for start time) while the customer's cancellation question was only deferred, which reads robotic and stalls a keen buyer."
  },
  "seconds": 84,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "details",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "no_reply",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "no_reply"
  ]
}

```