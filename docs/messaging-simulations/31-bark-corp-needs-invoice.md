# 31 bark-corp-needs-invoice



Setup: bark. Persona: You are Mark. You ask whether Shine can invoice the company and whether he has liability insurance.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"corporate","id":"bd1dc29d-851a-49eb-82e0-9dbf259232c7","sent":false,"draft_id":"ff796075-4bc6-4efe-9093-d81d6d23633d","result":"Draft ready for your approval."}

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Hi Mark! It's Shine the Mentalist's team here. Thanks for your inquiry on Bark. An interactive act after dinner for your 60-person offsite at a downtown hotel sounds like a great fit, since Shine's mentalism gets the whole room involved. Is March 18 still the date, and roughly what time would you want the show to start once dinner wraps up?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi, thanks for getting back so fast. Yes, March 18 still works for us. Dinner usually wraps around 8:30 at that kind of offsite, so a start around 8:45 or 9 would be ideal. Can you tell me a bit more about the room layout and whether there's a mic and stage or just the floor? Also, can you confirm your company can be invoiced directly, and does Shine carry liability insurance? Our finance team asks for both.



```json

{
  "n": 31,
  "slug": "bark-corp-needs-invoice",
  "setup": "bark",
  "channel_final": "sms",
  "status": "needs_approval",
  "price_mode": "shine",
  "customer_turns": 1,
  "aura_messages": 1,
  "drafts_pending": 1,
  "quotes": 0,
  "agreed": null,
  "offers": [],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 4,
    "issue": "Reads a bit templated (\"team here\", STOP footer) and stacks two questions, but it is low-pressure and specific to the event."
  },
  "seconds": 31,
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
    "draft"
  ]
}

```