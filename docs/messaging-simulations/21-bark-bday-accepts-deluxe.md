# 21 bark-bday-accepts-deluxe



Setup: bark. Persona: You are Tom. You like the idea. At the price you say it is more than you planned and ask what the next option down is. You accept that option.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"5ffa315c-78a3-4384-b30f-4bb0f0678910","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Tom! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about your wife's 40th. An at-home party in Round Rock with about 25 adults sounds like a great setup for an interactive mentalism show. Are you still looking at March 6, and is this a surprise for her or does she know something's coming?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Yes, March 6 works. It's a surprise for her, so please keep it quiet. Can you send me the details and pricing?

**AURA** (sms): Absolutely, we'll keep it quiet. It's a 60-minute interactive mentalism show where everyone at the party gets involved, building to a personalized grand finale celebrating your wife, with a song created for her. It's $1,500 for the 60 minutes, with a 50% deposit to hold the date by secure link and the rest due on the day. How does that sit with you?

**CUSTOMER** (sms): Thanks, that sounds great. $1,500 is more than I planned to spend. Do you have a smaller option?

**AURA** (sms): Yes, we do have a shorter option. There's a 45-minute version of the show for $1,000, still interactive and still building to the finale for your wife, just a bit tighter. Would that fit better for you?

**CUSTOMER** (sms): Yes, the 45-minute one works. Go ahead and send the deposit link and I'll take care of it. Thanks!

**AURA** (sms): Perfect, the 45-minute show it is. What time would you like it to start on March 6? Once I have that I'll send the secure deposit link.

**CUSTOMER** (sms): Let's do 7pm. Thanks so much, and please keep it a surprise for her!

**AURA** (sms): Perfect, 7pm on March 6 it is, and we'll keep it a total surprise. Here's your secure link for the 45-minute show at $1,000: https://shine-booking.vercel.app/pricing.html?qt=7496ca1b-3414-48ae-95b9-19eac61b6d3d The date is reserved once the $500 deposit (50%) is paid, and the rest is due on the day.

**CUSTOMER** (sms): Thanks! I'll pay the deposit now. Please don't let anything slip to her.

**AURA** (sms): Sounds good, Tom. Your wife's surprise is safe with us, and we'll only message you about the details. Once the deposit goes through, just reply here if you have any questions before the 6th.

**CUSTOMER** (sms): Paid the deposit, thanks! Really appreciate you keeping it quiet.

**AURA** (sms): Thanks, Tom! The date is held once the deposit shows on our end, so if anything looks off with the payment I'll let you know here. Otherwise, just text me any questions before the 6th.



```json

{
  "n": 21,
  "slug": "bark-bday-accepts-deluxe",
  "setup": "bark",
  "channel_final": "sms",
  "status": "quote_sent",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 7,
  "drafts_pending": 0,
  "quotes": 1,
  "agreed": 1000,
  "offers": [
    1500,
    1000
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 4,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 5,
    "issue": "Aura offered the $1,000 45-minute option only after the customer pushed back on price, and the final reply says the date is held once the deposit shows without confirming it, though the customer already paid."
  },
  "seconds": 66,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "offer",
    "message_sent",
    "message_in",
    "acceptance",
    "message_sent",
    "message_in",
    "details",
    "acceptance",
    "quote_sent",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "message_sent"
  ]
}

```