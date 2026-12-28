# 23 bark-bday-multiple-questions



Setup: bark. Persona: You are Tom. You send one long text with four questions: price, length, does he need a mic, and can he do it outside on the patio.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"d4c82d9c-de50-4855-a870-721b6b15d54e","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Tom! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about your wife's 40th. A house party with about 25 adults in Round Rock is a great setup for an interactive show where everyone gets pulled in. Are you still looking at March 6, and about what time are you thinking of starting the show?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hey, yes still looking at March 6. Can you do a 7pm start? Quick questions: what's your price, how long is the show, do you need a mic or is it fine without one, and could you do it outside on the patio if the weather's nice? We might have people spread out a bit. Thanks!

**AURA** (sms): Happy to help, Tom. The show is a 60-minute interactive mentalism experience that builds to a personalized finale for your wife, and it's $1,500. For the mic and doing it outside on the patio with people spread out, I've passed that to Shine and he'll get back to you on both. How does the price sit with you?

**CUSTOMER** (sms): Thanks! $1,500 is a bit more than I had in mind. Any flexibility there? And if you can let me know about the mic and patio when you hear back, that'd help a lot. Thanks!

**AURA** (sms): Totally understand, Tom. We also have a 45-minute version of the show for $1,000. It's still interactive and gets everyone involved, just a bit shorter, which can suit a house party of about 25. Would that work for you?

**CUSTOMER** (sms): Yeah, 45 minutes could work. Can you confirm the price for that one? Also still need to know about the mic and the patio. Thanks!

**AURA** (sms): Yes, the 45-minute show is $1,000 for March 6. I'm still waiting on Shine for the mic and patio, and I'll pass it along as soon as he replies. To hold the date it's a 50% deposit by secure link, with the rest due on the day. Want me to text you that link?

**CUSTOMER** (sms): Hold off on the link for now. Can you have Shine confirm the mic and patio first? If the patio works, we'd want to do it outside, so that matters for the date. Once I hear back I'll decide on the deposit. Thanks!

**AURA** (sms): No problem, Tom, I'll hold off on the link. Shine already has your mic and patio questions, and I'll text you as soon as he replies so you can decide with that in hand. Just so you know, the date is only held once the deposit is paid, so I'll get you his answer as quickly as I can.

**CUSTOMER** (sms): Sounds good, thanks. Any idea when Shine might get back to you? We're trying to lock the date soon.

**AURA** (sms): I don't have an exact time from Shine, so I don't want to guess. Your questions are with him and I'll text you the moment he answers. If you'd rather hear from Shine directly, I can ask him to contact you personally.

**CUSTOMER** (sms): Yes, that works. Would you ask Shine to text or call me directly? I'd like to know about the mic and patio before I decide on the deposit. Thanks!

**AURA** (sms): Done, Tom. I've asked Shine to text or call you directly about the mic and the patio, so you'll hear it from him. Once you've got his answer, just let me know and we can sort out the deposit whenever you're ready.



```json

{
  "n": 23,
  "slug": "bark-bday-multiple-questions",
  "setup": "bark",
  "channel_final": "sms",
  "status": "callback_requested",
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
    "warm": 4,
    "answered_questions": 4,
    "pushy": 2,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Slight deposit reminder ('date is only held once the deposit is paid') after the customer asked to hold off feels a touch nudgy, but it honestly handles unknown mic/patio answers and offers direct contact."
  },
  "seconds": 92,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "approval_requested",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent"
  ]
}

```