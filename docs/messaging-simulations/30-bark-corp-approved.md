# 30 bark-corp-approved



Setup: bark. Persona: You are Mark, an HR manager. You answer professionally, give the agenda (dinner 7pm, act at 8:15pm) and ask for a proposal.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"corporate","id":"8642cccd-5fe7-43be-b670-862f9cc1da99","sent":false,"draft_id":"fb3a4dc7-dfdf-4c06-bee9-b5d0a8d32dab","result":"Draft ready for your approval."}

**SYSTEM**: Shine approved the draft (Sent.).

**AURA** (sms): Hi Mark! It's Shine the Mentalist's team here. Thanks for your inquiry on Bark. An interactive act after dinner for 60 employees at a downtown hotel is just what Shine's style of mentalism is built for, since it gets the whole room involved. Can you confirm the date is March 18, and roughly what time you'd want the act to start once dinner wraps up?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hi, yes, March 18 is correct. Dinner starts at 7pm, and we'd like the act to begin at 8:15pm. Could you send over a proposal with pricing and what's included? Thanks, Mark



```json

{
  "n": 30,
  "slug": "bark-corp-approved",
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
    "natural": 3,
    "warm": 3,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 3,
    "would_book_more_likely": 3,
    "issue": "It reads a bit scripted (\"just what Shine's style of mentalism is built for\", opt-out footer) and asks only for date and time without offering any pricing or what's included, which Mark then had to request."
  },
  "seconds": 24,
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