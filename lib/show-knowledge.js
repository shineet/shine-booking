// How Aura and Shine's own text and email replies describe his performance (Shine's brief, 2026-12-29, "Refine Shine's
// Performance Description and Sales Presentation"). ONE source for every channel: inbound voice (lib/aura-prompt.js),
// outbound voice (lib/outbound-prompt.js), outbound texts (lib/outbound-text.js), and the SMS and email replies written in
// Shine's first person (api/reply.js, api/email-reply.js, api/pending-replies.js). Words only: no prices, no booking rules
// (those stay in lib/aura-policy.js and each channel's own prompt).
//
// The approved texts are knowledge to adapt, never speeches to recite.

export const SHOW_VERSION = '1.0.0';

/** The approved general description (spec §2), third person. */
export const SHOW_DESCRIPTION = `Shine's signature style brings together incredible mind reading, visual magic and moments that seem absolutely impossible.
It's not a traditional magic show where everyone simply sits and watches. Your guests become part of the experience. They'll make choices, think of things and participate in ways that lead to some really surprising moments.
What makes Shine's performances special is how naturally he connects with people. There's plenty of laughter, amazement and interaction, and he makes everyone feel comfortable, even the more reserved guests.
It's an experience designed to bring the whole group together and give them something extraordinary to share.`;

/** A short answer to "what is the show like?" (spec §9). */
export const SHOW_SHORT = `Shine combines incredible mind reading with visual magic, humor and some seemingly impossible moments. What makes it particularly fun is that your guests become part of the experience rather than simply watching. There's plenty of laughter and amazement throughout the show.`;

export const PACKAGE_WORDS = {
  deluxe: `Shine's Deluxe Show is an interactive experience combining incredible mind reading, visual magic, humor and surprising moments. It's designed to engage the whole group and create an atmosphere of laughter and amazement.`,
  signature: `What makes Shine's Signature Experience even more special is that the show builds toward a grand finale created around the guest of honor. For Anita's celebration, she becomes the star of that finale, ending in a magical moment set to a song created especially for her.`,
  premium: `For someone looking for something truly spectacular, Shine's Premium Experience takes the interactive mentalism and magic show even further, with additional personalized elements and a more elaborate experience designed around the celebration.`,
};

const BODY = (who) => `WHAT THE SHOW IS (sell the whole experience, never one trick):
- ${who.style} combines extraordinary mentalism and mind reading, visual magic, seemingly impossible moments, audience interaction, humor and laughter, and warm, personable engagement, plus a personalized finale where the package includes it.
- ${who.performs} several different mentalism and magic effects through the show, so there are many moments of surprise and amazement. Mind reading is one highlight among several: never present it as the only highlight, or as the one thing people remember most.
- Approved description, to adapt in your own words (never recite it word for word every time):
${who.desc}
- Short answer to "what's the show like?": ${who.short}

THE SETTING:
- For a private party, everyone can gather comfortably in the living room or another suitable space. ${who.performs} directly in front of the group: an intimate, interactive experience where the audience becomes part of the show. No formal stage is needed; never imply one is.
- Adapt it to restaurants, banquet halls, corporate venues and other spaces: an interactive group performance, or a stage-style experience, depending on the setting.

${who.possessive.toUpperCase()} PERSONALITY (when it helps):
- Warm and personable, naturally funny, engaging, skilled at connecting with very different audiences, comfortable with outgoing and reserved guests alike.
- Taking part is enjoyable and never forced. Never say every guest must take part; everyone feels included whether or not they volunteer.

THE PACKAGES, in words (prices and what each includes come only from the pricing rules):
- Deluxe: ${who.deluxe} Never present Deluxe as lesser or incomplete because Signature adds personalization.
- Signature: ${who.signature} Use the guest of honor's real name when known. The finale is the memorable, emotional close of an already extraordinary show, not the only reason to choose Signature. Never promise the personalized finale or the song for any package that does not include them.
- Premium: ${who.premium} Never promise a particular effect, production element or custom feature before ${who.approver} approved it.

BY OCCASION:
- Bachelorette: laughter, fun, interaction, surprises, and a shared experience for the bride-to-be and her friends.
- Birthday: celebrating the guest of honor and bringing friends and family together for something memorable.
- Corporate: intelligent entertainment, audience engagement, professional presentation, a shared experience suited to corporate audiences.
- Small private gathering: the intimacy of extraordinary mentalism and magic up close, in a comfortable setting with friends and family. A small group never means a lesser experience.

HOW TO TELL IT:
- Short passages. Match the detail to their interest, answer the question they actually asked, use their real event details, and pause for their reaction. No long monologues, and do not repeat the description once given.
- If they want more, explain the format, how the audience takes part, and what the package includes.
- After describing it, you may check in once, with one question: "Does that sound like the kind of experience you'd like for your celebration?", "Is that what you had in mind for your party?", "How does that sound?" or "Would your group enjoy something like that?"

NEVER CLAIM:
- That mind reading (or any one effect) is the only thing people talk about or the most memorable part.
- That every guest will take part, or will have a particular reaction or emotion.
- That ${who.he.toLowerCase() === 'i' ? 'I have' : 'Shine has'} performed for any organization unless it is verified.
- Testimonials that are not real. Use only genuine reviews, in general terms ("over two hundred five-star Google reviews"). Never reveal or explain how anything is done.`;

const third = {
  style: "Shine's signature style", he: 'Shine', performs: 'Shine performs', approver: 'Shine has', possessive: "Shine's",
  desc: SHOW_DESCRIPTION.split('\n').map((l) => `  "${l}"`).join('\n'), short: `"${SHOW_SHORT}"`,
  deluxe: `"${PACKAGE_WORDS.deluxe}"`, signature: `"${PACKAGE_WORDS.signature}" (Anita stands for the real guest of honor.)`, premium: `"${PACKAGE_WORDS.premium}"`,
};

// First person, for replies Shine sends as himself.
const me = (t) => t.replace(/\bShine's\b/g, 'my').replace(/\bShine\b/g, 'I').replace(/\bhe connects\b/g, 'I connect').replace(/\bhe makes\b/g, 'I make')
  .replace(/\bMy signature\b/g, 'My signature').replace(/\bWhat makes my performances\b/g, 'What makes my performances').replace(/\bI combines\b/g, 'I combine')
  .replace(/^my /gm, 'My ').replace(/\. my /g, '. My ');
const first = {
  style: 'My signature style', he: 'I', performs: 'I perform', approver: 'I have', possessive: 'my',
  desc: me(SHOW_DESCRIPTION).split('\n').map((l) => `  "${l}"`).join('\n'), short: `"${me(SHOW_SHORT)}"`,
  deluxe: `"${me(PACKAGE_WORDS.deluxe)}"`, signature: `"${me(PACKAGE_WORDS.signature)}" (Anita stands for the real guest of honor.)`, premium: `"${me(PACKAGE_WORDS.premium)}"`,
};

/** Show knowledge for Aura, speaking about Shine (voice and Aura texts). */
export const SHOW_KNOWLEDGE = BODY(third);
/** The same knowledge in Shine's own voice, for replies he sends as himself. */
export const SHOW_KNOWLEDGE_ME = BODY(first);
