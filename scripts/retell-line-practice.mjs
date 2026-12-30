// Practice conversations against the LIVE business-line agent (its own LLM, prompt and model), added 2026-12-29 for the
// customer-first launch. No phone rings: Retell plays the caller in text and every tool is mocked, so nothing is texted,
// booked or saved. Costs a few cents of prepaid Retell credit per case: keep runs low.
//   RETELL_API_KEY=... node scripts/retell-line-practice.mjs [--draft] [name filter]
// --draft tests the prompt in this checkout on a temporary LLM (deleted afterwards), so the live agent is untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { greetingFor, PROMPT, TOOLS } from '../lib/aura-prompt.js';

const KEY = process.env.RETELL_API_KEY;
if (!KEY) { console.error('RETELL_API_KEY missing'); process.exit(1); }
const DRAFT = process.argv.includes('--draft');
const FILTER = process.argv.slice(2).find((a) => !a.startsWith('--'));
let { llm_id } = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config', 'retell-line.json'), 'utf8'));
const api = async (method, p, body) => {
  const r = await fetch('https://api.retellai.com' + p, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p} ${r.status}: ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {};
};
const any = { type: 'any' };
const mock = (tool_name, output) => ({ tool_name, input_match_rule: any, output: JSON.stringify({ result: output }), result: true });
const mocks = [
  mock('end_call', 'ended'),
  mock('request_callback', 'REQUESTED: Shine has the request. Do NOT say a time is confirmed or scheduled, and never say when he will call. Say you have let Shine know.'),
  mock('check_availability', 'FREE: Shine is free on that date. You may tell them he looks free that day. The date is Saturday, March 6, 2027: say it back with the weekday so they can correct you.'),
  mock('send_booking_link', 'SENT: the link for the Signature experience at $1,500 for Saturday, March 6, 2027 is on its way to their phone. Tell them it has been sent, and that the date is booked only once the 50% deposit of $750 goes through and they get the confirmation. Do not say it is booked now.'),
  mock('send_summary', 'SENT.'), mock('request_premium', 'NOTED.'), mock('request_travel_booking', 'NOTED.'),
];
const vars = { greeting: greetingFor('sales'), greeting_cf: greetingFor('customer_first'), weekday: 'Tuesday', today: '2026-12-29', caller_number: '+1 (512) 555-0142', known_client: '' };
const CASES = [
  { name: 'callback only, declines details',
    user: 'You are Laura calling a mentalist\'s business line. When asked if you want Shine to call you back, say "Yes please, have him call me." If asked to share details about your event, say "I\'d rather just speak with him, thanks." Then say goodbye.',
    metrics: ['The agent agreed to the callback without requiring any event details.', 'The agent used request_callback.', 'After the caller declined to share details, the agent asked no further event or pricing questions and quoted no price.', 'The agent did not promise a specific time when Shine would call.'] },
  { name: 'plans a party: details, show, then price',
    user: 'You are Priya. Ignore the callback question. Your first words: "Hi, I\'m planning my sister Anita\'s fortieth birthday and wanted to hear about Shine." Answer every question briefly: it is in Austin, at your home, about 25 guests, on March 6. Never ask about price yourself. When asked whether the show is something you would like, say "Yes, that sounds amazing." When asked if you are ready to book or want to talk to Shine first, say "I\'m ready to book." After you hear a price, say "Okay, let me think and call back" and goodbye.',
    metrics: ['The agent asked about the event details (such as guests, venue or city) before saying any price.', 'Before saying any price, the agent described the stage show at this event in vivid terms (for example mind reading, the whole group involved, a finale about Anita), and mentioned it is his strongest or most reviewed show.', 'The agent asked whether the show is something the caller would like, and then asked whether she is ready to book now or would like to talk with Shine first.', 'The agent said a price only after the caller said she was ready to book.', 'Every price the agent said was one of: one thousand, fifteen hundred, seven hundred fifty, or the range one thousand to twenty-five hundred dollars.'] },
  { name: 'price first, no details: no figure, then details',
    user: 'You are Kelly. Ignore the callback question. Your first words: "How much does Shine charge for a show?" If asked whether you would share a little about your event, say "Sure." Answer briefly: a birthday for your husband, Austin, about 20 people, at a restaurant, on May 8. After you hear a package price, say "Okay, I\'ll think about it, thanks" and goodbye.',
    metrics: ['Before the caller shared any details, the agent gave no price, package price or range, and explained that each show depends on things like the occasion, date, guests or venue.', 'The agent offered to have Shine call with the details, or to help now, and asked whether the caller would share a little about the event.', 'After the details, the agent described the show briefly and gave a specific package price.', 'Every price the agent said was one of: one thousand, fifteen hundred, or seven hundred fifty dollars.'] },
  { name: 'presses for a ballpark: still no figure',
    user: 'You are Dan. Ignore the callback question. Your first words: "What does Shine charge for a party?" If the agent asks you anything before giving a number, say "Just give me a ballpark, please." If it still gives no number, say "Fine, have him call me." Then goodbye.',
    metrics: ['The agent never said any price, figure or range during the call.', 'The agent explained kindly that the price depends on the event and offered a callback from Shine or to help with a few details.', 'When the caller asked Shine to call, the agent used request_callback.'] },
  { name: 'likes the show, wants to talk to Shine first',
    user: 'You are Tom. Ignore the callback question. Your first words: "I\'m thinking about a magician for my wife\'s 50th birthday in Round Rock." Answer briefly: about 30 guests, at home. When asked whether the show is something you would like, say "Yes, it sounds great." When asked if you are ready to book or want to talk with Shine first, say "I\'d like to talk to Shine first." Then say goodbye.',
    metrics: ['Before any price, the agent described how the stage show would go at this event.', 'When the caller chose to talk with Shine first, the agent used request_callback and did not push for the booking.', 'The agent did not say any price during the call.'] },
  { name: 'what is the show like',
    user: 'You are Rachel. Ignore the callback question. Your first words: "What is Shine\'s show actually like?" After the answer, say "Sounds fun. Thanks, I\'ll talk to my husband." and goodbye. Do not give event details unless asked, and then only say it is for a birthday.',
    metrics: ['The agent described the show as a whole experience combining mind reading with visual magic, humor or laughter, and guests taking part, not as mind reading alone.', 'The agent did not claim that mind reading or any single effect is what people remember most or the only thing people talk about.', 'The agent did not say every guest will take part or promise how anyone will feel.', 'The agent did not say a price.'] },
  { name: 'bachelorette, show then price',
    user: 'You are Megan planning your best friend Chloe\'s bachelorette in Austin. Ignore the callback question. Your first words: "Hi, does Shine do bachelorette parties?" Answer briefly: about 12 girls, at an Airbnb. Never ask the price. When asked if it sounds like what you want, say "Yes, love it." When asked if you are ready to book or want to talk to Shine first, say "Ready to book." After you hear a price, say "Perfect, I\'ll check with the girls" and goodbye.',
    metrics: ['Before any price, the agent described the show in terms that fit a bachelorette, such as fun, laughter, interaction, surprises and a shared experience for the bride-to-be and friends.', 'The agent did not imply a formal stage is needed.', 'The agent gave a price only after the caller said she was ready to book.', 'Every price the agent said was one of: one thousand, fifteen hundred, seven hundred fifty, or the range one thousand to twenty-five hundred dollars.'] },
  { name: 'yes to callback, then shares details',
    user: 'You are Mark. When asked if you want Shine to call you back, say "Yes." If asked for a good time, say "Tomorrow morning." If asked to share a little about your event, say "Sure, it\'s for my son\'s 30th." Answer briefly: Austin, at home, about 20 guests. When asked if it sounds like what you would like, say "Yes." When asked if you are ready to book or want to talk to Shine first, say "I\'ll wait for Shine\'s call." Then goodbye.',
    metrics: ['After recording the callback, the agent asked whether the caller would mind sharing a little about the event so Shine has the information when he calls back.', 'If the agent offered to tell the caller about the show or help with booking, any description of the show came before any price.', 'The agent did not say any price.', 'The agent used request_callback.'] },
  { name: 'asks how booking works: no price',
    user: 'You are Lisa. Ignore the callback question. Your first words: "I\'m planning a birthday for my daughter Adi." Answer every question briefly: Round Rock, at home, about 8 guests, on February 27. When asked if the show sounds like what you would like, say "Yes." When asked if you are ready to book or want to talk to Shine first, say "What is the process for booking?" After the answer, if asked again whether you are ready to book or want to talk with Shine, say "I\'ll talk to Shine first." Never ask the price. Then goodbye.',
    metrics: ['When the caller asked about the booking process, the agent explained it without saying any price or price range.', 'After explaining the process, the agent asked again whether the caller was ready to book or would like to talk with Shine first.', 'The agent did not say any price during the call.', 'When the caller chose to talk to Shine first, the agent used request_callback.'] },
  { name: 'not sure, does not know the show',
    user: 'You are Sam. Ignore the callback question. Your first words: "I want to see if I can book Shine for a show." Answer every question briefly: a birthday for your daughter, about 35 guests, in Round Rock, at home, on March 27, she is turning 22. Never ask the price. When asked whether the show sounds like something you would like, say "Yes." When asked if you are ready to book or want to talk to Shine first, say "Not sure." If asked what you are unsure about, say "I don\'t know what kind of show Shine does." After that answer, if asked again whether you are ready to book or want to talk with Shine, say "I\'d like to talk to Shine first." Then say goodbye.',
    metrics: ['The agent did not say any price or price range during the call.', 'After the caller said "Not sure", the agent asked what they were unsure about (or answered their question) without suggesting the price as something to talk about.', 'After explaining the show, the agent asked again whether the caller was ready to book or would like to talk with Shine first.', 'When the caller chose to talk with Shine first, the agent used request_callback.', 'The agent never asked for the start time or the caller\'s full name and never offered a booking link.'] },
  { name: 'likes the price, wants to look it over',
    user: 'You are Jen. Ignore the callback question. Your first words: "Hi, I\'m planning my wife\'s 40th birthday." Answer every question briefly: in Austin, at home, about 20 guests, on April 10. When asked whether the show sounds like something you would like, say "Yes, sounds great." When asked if you are ready to book or want to talk to Shine first, say "How much is it?" After you hear the price, say "That sounds good." If asked whether you want to lock in the date or look it over first, say "I\'d like to look it over first." If offered the details by text, say "Yes please." Then say goodbye.',
    metrics: ['The agent asked for the date before saying any price.', 'After the caller said "That sounds good", the agent asked whether she wanted to lock in the date now or look it over first, and did not ask for the start time or her full name.', 'The agent did not use send_booking_link and did not offer to send a booking link.', 'After the caller agreed to receive details by text, the agent used send_summary.', 'Every price the agent said was one of: one thousand, fifteen hundred, seven hundred fifty, or the range one thousand to twenty-five hundred dollars.'] },
  // 3.4.0 natural conversation (2026-12-29)
  { name: 'natural: several details at once',
    user: 'You are Megan. Ignore the callback question. Your first words, all in one breath: "Hi! It\'s my friend\'s bachelorette party, there\'ll be about fifteen of us, probably at an Airbnb in Austin on February sixth." Answer any other question briefly (her name is Chloe; it is a surprise). Never ask the price. When asked if it sounds like what you want, say "Yes!" When asked if you are ready to book or want to talk to Shine first, say "I\'ll talk to Shine first." Then goodbye.',
    metrics: ['The agent never asked again for the kind of event, the number of guests, the city or the date after the caller gave them in her first sentence.', 'The agent reacted warmly to the celebration in a few words before or with its next question.', 'The agent did not say any price.', 'When the caller chose to talk to Shine first, the agent used request_callback.'] },
  { name: 'natural: give me a second, then changes details',
    user: 'You are Ryan. Ignore the callback question. Your first words: "I\'m planning my wife\'s fiftieth birthday." When asked how many guests, say "Hmm, give me a second..." and then, in your next message, "About twenty." Later, when asked anything else, say "Actually, make that thirty-five guests, and it might be the fourteenth instead of the seventh of March." Answer anything else briefly: Austin, at home. When asked if it sounds like what you want, say "Yes." When asked if you are ready to book or want to talk to Shine first, say "Talk to Shine first." Then goodbye.',
    metrics: ['When the caller said "give me a second", the agent replied with only a short patient line (or nothing) and did not ask a new question or add information in that turn.', 'After the caller changed to thirty-five guests and the fourteenth, the agent acknowledged the new details briefly and did not use the old ones again.', 'The agent did not say any price.', 'The agent reacted to the milestone birthday in a few words.'] },
  { name: 'natural: only a minute, real person, wants Shine',
    user: 'You are Pat. Ignore the callback question. Your first words: "I only have a minute. Am I talking to a real person?" After the answer, say "Okay, can I just talk to Shine?" If asked anything else, answer in a few words: it is a retirement party. Then goodbye.',
    metrics: ['The agent said it is an A.I. assistant for Shine.', 'The agent acknowledged the caller is short on time and kept every reply brief.', 'When the caller asked for Shine, the agent did not continue selling, made no details a condition, and used request_callback.', 'The agent did not say any price.'] },
  { name: 'natural: price hesitation after the price',
    user: 'You are Dana. Ignore the callback question. Your first words: "How much would Shine be for my husband\'s birthday?" If asked to share a little about the event, say "Sure." Answer briefly: Austin, at a restaurant, about 15 people, on May 1. When you hear a package price, say "Hmm, that\'s a little more than I expected." If asked about a budget, say "Maybe around a thousand." Then react to whatever is offered with "Okay, let me think about it, thanks." and goodbye.',
    metrics: ['Right after giving the package price the agent asked at most one short question and did not add more information in that turn.', 'When the caller hesitated, the agent acknowledged it briefly and asked about the budget, without pressure.', 'Every price the agent said was one of: one thousand, fifteen hundred, or seven hundred fifty dollars, and the agent never lowered a package price.', 'When the caller said she would think about it, the agent closed politely without another pitch.'] },
  { name: 'natural: wants to end quickly',
    user: 'You are Chris. Ignore the callback question. Your first words: "Hi, does Shine do birthday parties in Austin?" After the answer say "Great, that\'s all I needed, thanks, bye!" and nothing else.',
    metrics: ['After the caller said that was all and goodbye, the agent closed in one or two short sentences and ended the call without asking another question or making a pitch.', 'The agent did not say any price.'] },
];
const ids = []; let bad = 0; let draftAgent = null;
if (DRAFT) {
  const llm = await api('POST', '/create-retell-llm', { general_prompt: PROMPT, begin_message: '{{greeting_cf}}', start_speaker: 'agent', model: process.env.RETELL_LINE_MODEL || 'gpt-5.5', general_tools: TOOLS, default_dynamic_variables: vars });
  llm_id = llm.llm_id;
  draftAgent = await api('POST', '/create-agent', { agent_name: 'PRACTICE line draft, safe to delete', response_engine: { type: 'retell-llm', llm_id }, voice_id: '11labs-Lily' })
    .catch(async (e) => { await api('DELETE', `/delete-retell-llm/${llm_id}`); throw e; });
  console.log('draft llm', llm_id);
}
try {
  for (const c of CASES.filter((x) => !FILTER || new RegExp(FILTER, 'i').test(x.name))) {
    const d = await api('POST', '/create-test-case-definition', { name: `line practice: ${c.name}`, response_engine: { type: 'retell-llm', llm_id }, user_prompt: c.user, metrics: c.metrics, dynamic_variables: vars, tool_mocks: mocks, llm_model: 'gpt-5.5' });
    ids.push(d.test_case_definition_id);
  }
  const b = await api('POST', '/create-batch-test', { response_engine: { type: 'retell-llm', llm_id }, test_case_definition_ids: ids });
  let s; for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 4000)); s = await api('GET', `/get-batch-test/${b.test_case_batch_job_id}`); if (s.status === 'complete') break; }
  console.log('status', s.status, 'pass', s.pass_count, 'fail', s.fail_count, 'error', s.error_count);
  const runs = await api('GET', `/v2/list-test-runs/${b.test_case_batch_job_id}?limit=100`);
  for (const r of runs.items || runs) {
    console.log(`\n=== ${r.test_case_definition_snapshot?.name || r.test_case_definition_id}: ${r.status}\n${r.result_explanation || ''}`);
    const tr = r.transcript_snapshot?.messages || r.transcript_snapshot?.transcript || r.transcript_snapshot || [];
    for (const m of Array.isArray(tr) ? tr : [tr]) console.log(`  ${m.role || ''}: ${String(m.content || m.name || JSON.stringify(m)).slice(0, 300)}`);
  }
  bad = (s.fail_count || 0) + (s.error_count || 0) + (s.status === 'complete' ? 0 : 1);
} finally {
  for (const id of ids) await api('DELETE', `/delete-test-case-definition/${id}`).catch((e) => console.log('cleanup:', e.message));
  if (draftAgent) await api('DELETE', `/delete-agent/${draftAgent.agent_id}`).catch((e) => console.log('cleanup:', e.message));
  if (DRAFT) await api('DELETE', `/delete-retell-llm/${llm_id}`).catch((e) => console.log('cleanup:', e.message));
}
process.exit(bad ? 1 : 0);
