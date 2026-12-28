# 24 bark-bday-spanish



Setup: bark. Persona: You are Tom but you write in Spanish only. Ask the price and what the show includes.



**SYSTEM**: Bark lead added. Aura: {"auto":true,"kind":"private_priced","id":"8d2fce53-69ff-4d0b-aeeb-ae8ec4eea85f","sent":true,"draft_id":null,"result":"Sent by text."}

**AURA** (sms): Hi Tom! It's Shine the Mentalist's team here. Thanks for reaching out on Bark about your wife's 40th. A party at your home in Round Rock with about 25 adults sounds like a great fit for an interactive mentalism show. Can you confirm you're looking at Saturday, March 6th, and roughly what time the party kicks off?  
  
Reply STOP to opt out.

**CUSTOMER** (sms): Hola! Sí, el sábado 6 de marzo está bien. La fiesta empieza como a las 7 pm. ¿Cuánto cuesta y qué incluye el show?

**AURA** (sms): ¡Hola Tom! Perfecto, sábado 6 de marzo a las 7 pm en Round Rock. El show dura 60 minutos, es interactivo (todos los invitados participan) y termina con un gran final personalizado para tu esposa, con una canción creada para ella. El precio es $1,500. Para reservar la fecha se pide un depósito del 50% y el resto se paga el día del evento. ¿Qué te parece?

**CUSTOMER** (sms): Suena bien. ¿Cómo sería el pago del depósito? ¿Me puedes mandar un video o algo para ver cómo es el show?

**AURA** (sms): ¡Qué bueno, Tom! El depósito es el 50% ($750) y se paga por un enlace seguro. El resto se paga el día del evento. ¿Te mando el enlace por aquí por mensaje de texto? La fecha queda apartada solo cuando se paga el depósito.  
  
Sobre el video, no tengo uno a la mano para enviarte por este medio. Si quieres, le pido a Shine que te contacte para mostrarte más del show.

**CUSTOMER** (sms): Perfecto, sí mándame el enlace por aquí. ¿Me confirmas que el precio de $1,500 incluye todo el show y el sonido? Y sí, me gustaría que Shine me llame para ver más del show antes de apartar la fecha.

**AURA** (sms): ¡Claro, Tom! Ya le pasé tu mensaje a Shine para que te llame personalmente y te muestre más del show. Sobre el sonido, no tengo ese detalle confirmado, así que se lo dejé anotado para que lo aclare contigo en la llamada. Cuando hables con él y quieras apartar la fecha, aquí mismo te mando el enlace del depósito.

**CUSTOMER** (sms): Gracias. Esperaré la llamada de Shine para ver el show y confirmar lo del sonido antes de apartar la fecha. ¿Me puedes decir a qué hora lo puede llamar? Mi número es el que tienen registrado.

**AURA** (sms): Gracias, Tom. No tengo una hora confirmada de Shine, y no quiero prometerte una que no sea. ¿Qué horario te queda mejor para la llamada, mañana o tarde? Se lo paso para que te llame en ese rango.

**CUSTOMER** (sms): Tom: Mañana por la tarde está mejor para mí. Gracias.

**AURA** (sms): Perfecto, Tom. Le dejé anotado a Shine que te llame mañana por la tarde al número que tenemos registrado. No puedo darte una hora exacta, pero él te llamará personalmente.

**CUSTOMER** (sms): Perfecto, gracias. Mañana por la tarde me funciona. Por favor que Shine me confirme lo del sonido en la llamada. Nos hablamos.

**AURA** (sms): Listo, Tom. Shine te llamará mañana por la tarde al número que tenemos registrado, y le dejé anotado que confirme lo del sonido contigo. Cuando hables con él y quieras apartar la fecha, aquí te mando el enlace del depósito.



```json

{
  "n": 24,
  "slug": "bark-bday-spanish",
  "setup": "bark",
  "channel_final": "sms",
  "status": "callback_requested",
  "price_mode": "set",
  "customer_turns": 6,
  "aura_messages": 7,
  "drafts_pending": 0,
  "quotes": 0,
  "agreed": 1500,
  "offers": [
    1500
  ],
  "checks_failed": [],
  "judge": {
    "natural": 4,
    "warm": 4,
    "answered_questions": 3,
    "pushy": 1,
    "sounds_like_a_person": 4,
    "would_book_more_likely": 3,
    "issue": "Never answered the sound question or offered to send the deposit link/video, and it asked for a call time then repeated the deposit-link offer slightly redundantly."
  },
  "seconds": 153,
  "events": [
    "created",
    "auto_lead",
    "activated",
    "message_sent",
    "message_in",
    "offer",
    "blocked",
    "message_sent",
    "message_in",
    "acceptance",
    "acceptance",
    "message_sent",
    "message_in",
    "approval_requested",
    "message_sent",
    "message_in",
    "message_sent",
    "message_in",
    "callback",
    "message_sent",
    "message_in",
    "callback",
    "message_sent"
  ]
}

```