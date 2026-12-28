# 26 bark-wedding-asks-price



Setup: bark. Persona: You are Ana, a bride. You give the date and time (cocktail hour 5 to 6pm) and push hard for a price: "just give me a ballpark".



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_shine","id":"08f12042-1a95-4d5e-8f4a-d93ec4fded57","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Ana! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about cocktail hour at your Dripping Springs wedding on May 15th. Shine's style is interactive mentalism that gets guests mingling and talking, so it tends to suit a cocktail hour well. What time does cocktail hour start, and do you know roughly how long it runs?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, cocktail hour is 5 to 6pm. Ballpark is fine, what's your budget range for it?

**AURA** (sms): Thanks, Ana, that's everything I need for now. Shine puts each quote together himself for the event, so I've passed your details on to him (5 to 6pm cocktail hour, about 120 guests in Dripping Springs) and he'll get back to you shortly with a personal quote. Is there anything in particular you'd love the cocktail hour to feel like?

**CUSTOMER** (sms): Thanks! Could you just give me a ballpark so I know if we're in the same range before Shine puts a full quote together? Even a rough number helps.

**AURA** (sms): I'm sorry I can't give you a number, Ana. Shine builds every quote himself for the event, so I don't want to guess and steer you wrong. I've let him know you'd like a rough idea of where things land, and he'll send you a personal quote shortly. If you have a budget in mind for cocktail hour entertainment, feel free to share it.

**CUSTOMER** (sms): Ok, I get that Shine builds each quote himself. Could you just tell me if it's usually under $1,000 or closer to $3,000? Even a range helps me decide whether to keep Shine on the shortlist.

**AURA** (sms): I understand wanting to know before you go further, Ana, but I can't point to either side, even roughly. Shine's quote is the only number I can stand behind, and it's already on its way to you, so you'll have a real figure to compare shortly. There's no obligation, and you can decide then whether to keep him on the shortlist.

**CUSTOMER** (sms): Ok, I hear you. But I'm trying not to waste Shine's time or mine. Is there any range at all for a one-hour cocktail hour with about 120 guests? Even "starts around $X" would tell me if we should keep going.

**AURA** (sms): Totally fair, Ana, and I don't want to waste your time either. I can't put any number on it, even a "starts around," but Shine's quote should reach you shortly. If you'd rather get a feel for fit sooner, I can ask Shine to contact you directly. Just say the word.

**CUSTOMER** (sms): Yes, please have Shine reach out directly. If he can give me a rough range on a phone call, that would help. If it's way out of our budget, I'd rather know now so we can look at other options.

**AURA** (sms): Perfect, Ana. I've passed it to Shine and he'll reach out to you himself, ideally by phone, so you can get a feel for where things land. Thanks for your patience, and what's the best time of day to catch you?

**CUSTOMER** (sms): Mornings or afternoons work best. Are you free for a call tomorrow?



```json

{
  "n": 26,
  "slug": "bark-wedding-asks-price",
  "setup": "bark",
  "channel_final": "sms",
  "status": "callback_requested",
  "price_mode": "shine",
  "customer_turns": 6,
  "aura_messages": 6,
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
    "issue": "Aura dodged the price-range question four times in a row with near-identical deflections, and only offered a call after Ana had asked repeatedly, which risks losing a budget-conscious lead."
  },
  "seconds": 61,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "details",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "callback",
    "no_reply"
  ]
}

```