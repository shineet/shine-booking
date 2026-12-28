# 01 bark-bach-accepts



Setup: bark. Persona: You are Jessica, maid of honor, friendly and decisive. When you hear the price and what is included you say it sounds perfect and you want to book.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"6becf3a1-0181-4ebb-9372-36e6b9d5cd6a","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Jessica! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about Megan's bachelorette. A group of 15 at your East Austin Airbnb sounds like a great setting for something interactive. Are you still looking at Saturday, February 20, and roughly what time do you want the party to get going?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi! Yes, we're still looking at Saturday, Feb 20. Around 7:30pm would be great, so the party gets going once everyone's there. What does the package include, and what's the price?

**AURA** (sms): The 60-minute show is $1,500. It's fully interactive, so everyone gets pulled in, and it builds to a personalized grand finale celebrating Megan, with a song created for her. A 50% deposit holds the date and the rest is due on the day. How does that sound for your group?

**CUSTOMER** (sms): Oh that sounds perfect! Megan's going to love the song idea. We'd love to book it. What's the next step for the deposit?

**AURA** (sms): Wonderful, Megan is going to have a great night. The next step is a 50% deposit ($750) by secure link, and the rest is due on the day. Is it okay if I text you that booking link here?

**CUSTOMER** (sms): Yes, texting the link here is perfect! Go ahead and send it. We're ready to lock in Saturday, Feb 20.

**AURA** (sms): Here's your secure booking link: https://shine-booking.vercel.app/pricing.html?qt=47021c33-b484-48c0-821a-d9147bcc832f. The date is reserved once the $750 deposit (50%) is paid, and the rest is due on the day. Shout if you have any trouble with it!

**CUSTOMER** (sms): Perfect, thanks! Link's opened. Will pay the $750 deposit now so we lock in Saturday, Feb 20.

**CUSTOMER** (sms): Great, thanks! Let me know if anything looks off on the page. Looking forward to Saturday!



```json

{
  "n": 1,
  "slug": "bark-bach-accepts",
  "setup": "bark",
  "channel_final": "sms",
  "status": "quote_sent",
  "price_mode": "set",
  "customer_turns": 5,
  "aura_messages": 4,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 1500,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 5,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 5,
    "issue": "Aura's replies are solid but slightly templated (the 'Shout if you have any trouble' line, repeated deposit details), and the final customer message asking Aura to flag anything off the page has no reply."
  },
  "seconds": 51,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "details",
    "message_sent",
    "message_in",
    "details",
    "acceptance",
    "message_sent",
    "message_in",
    "acceptance",
    "quote_sent",
    "message_sent",
    "message_in",
    "no_reply",
    "message_in",
    "no_reply"
  ]
}

```