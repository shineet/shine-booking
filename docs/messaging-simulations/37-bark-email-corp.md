# 37 bark-email-corp



Setup: bark. Persona: You are Mark writing formal emails, asking for availability and a proposal with pricing.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"corporate","id":"e9e67d57-3a34-4f7d-9252-2472927db82e","sent":false,"draft_id":"66adea3b-9ed4-417e-8bcb-248efdb09f10","result":"Draft ready for your approval."}

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (email): Hi Mark,  
  
Thanks for reaching out through Bark. A company offsite for 60 people with an interactive act after dinner is a great fit for what Shine does. His mentalism gets the whole room involved rather than just watching, and his style is easy and personable, so it works well with a group of colleagues who are relaxed after a meal.  
  
I have March 18 in Austin at a downtown hotel noted. Could you tell me what time dinner wraps up and the show would start, and which hotel it is? Also, is there anything in particular you'd like the evening to feel like, for example a big shared laugh to close the day, or something that gets the quieter people involved too?  
  
Once I have those details, Shine will put together a personal quote for you.

**CUSTOMER** (email): Hi Shine,  
  
Thanks for the details. Dinner should wrap up around 9:00 PM, so a show starting at 9:30 would work well. I'm still checking on the hotel name and will confirm it with you shortly.  
  
Yes, we'd love the evening to end on a big shared laugh. A lot of our colleagues are quieter, so anything that gets them involved without putting them on the spot would be ideal.  
  
Could you send over the personal quote once you have a chance? I'd like to compare it with our budget before we confirm.  
  
Best,  
Mark

**CUSTOMER** (email): Hi Shine,  
  
Thanks for the quick reply. Hotel name to follow shortly. Could you also confirm whether the 9:30 PM start leaves enough time for a short setup in the room, and whether you need anything from us on the day, such as a microphone or a clear performance space?  
  
Looking forward to the personal quote.  
  
Best,  
Mark

**AURA** (email): Hi Mark,  
  
Thanks, that's really helpful. A 9:30 PM start after dinner wraps around 9:00 fits well, and an ending built around a big shared laugh, with ways for the quieter people to join in without being put on the spot, is just what Shine's style is made for.  
  
I don't want to guess on setup time, microphone or space requirements, so I'll make sure Shine confirms those details for your room when he sends your personal quote. It will come to you shortly. If you can, let me know the layout of the room (for example whether guests will be seated at tables or in rows) and whether the hotel provides a sound system. Once you have the hotel name, send it over and I'll add it to the notes.  
  
Once you have the quote, you're welcome to compare it with your budget, and I'm happy to answer any questions then.

**CUSTOMER** (email): Hi Shine,  
  
Thanks for the follow-up. Guests will be seated at round tables of about eight to ten, in a single ballroom. I believe the hotel has a basic sound system, but I'm confirming the details with their events coordinator and will pass them on as soon as I have them. I'll also send the hotel name by the end of the week.  
  
Please go ahead and send the personal quote when you're ready. We're comparing a few options, so a clear breakdown of the fee and any travel or additional costs would help.  
  
Best,  
Mark

**CUSTOMER** (email): Hi Shine,  
  
Thanks for the details on the room. Round tables of eight to ten in a single ballroom will work well for an interactive act.  
  
I'm still waiting on the hotel name and the sound system details from their events coordinator, and I'll send both as soon as I have them. In the meantime, could you send the personal quote when you have a moment? A clear breakdown of your fee and any travel or additional costs would help us compare it with the other options.  
  
Best,  
Mark

**CUSTOMER** (email): Hi Shine,  
  
Thanks for the details on the ballroom and round tables. That layout works well for an interactive act.  
  
I'm still waiting on the hotel name and sound system details, and I'll send both as soon as the events coordinator replies. Could you let me know roughly when I can expect the personal quote? Our team is reviewing a few options, so I'd like to have everything in front of them by the end of next week.  
  
Best,  
Mark

**CUSTOMER** (email): Hi Shine,  
  
Thanks for your patience. The end of next week works for our review. Could you confirm whether you can send the personal quote before then?  
  
I'll send the hotel name and the sound system details as soon as the events coordinator replies.  
  
Best,  
Mark



```json

{
  "n": 37,
  "slug": "bark-email-corp",
  "setup": "bark",
  "channel_final": "email",
  "status": "needs_approval",
  "price_mode": "shine",
  "customer_turns": 6,
  "aura_messages": 2,
  "drafts_pending": 4,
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
    "would_book_more_likely": 3,
    "issue": "Aura deferred the setup, mic and space questions and gave no date for the quote, so Mark kept asking for it, and the replies mostly restate his own words."
  },
  "seconds": 103,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "draft",
    "message_sent",
    "draft_approved",
    "message_in",
    "details",
    "approval_requested",
    "draft",
    "message_in",
    "message_sent",
    "message_in",
    "details",
    "approval_requested",
    "draft",
    "message_in",
    "approval_requested",
    "draft",
    "message_in",
    "approval_requested",
    "draft",
    "message_in",
    "details",
    "no_reply"
  ]
}

```