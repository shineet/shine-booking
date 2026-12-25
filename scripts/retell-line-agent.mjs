// Makes (or updates) the Retell agent that answers Shine's business line (+1 737-271-5308)
// when he does not take the call. Aura's voice (ElevenLabs "Lily", same as her outgoing calls).
// Run on the mini; the Retell key comes from the environment, never from git:
//   RETELL_API_KEY=... node scripts/retell-line-agent.mjs
// Prints the agent id; it goes in Vercel as RETELL_LINE_AGENT. The ids are kept in
// ~/.config/retell-line.json so a rerun updates the same agent instead of making a new one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY = process.env.RETELL_API_KEY;
if (!KEY) { console.error('RETELL_API_KEY missing'); process.exit(1); }
const API = 'https://api.retellai.com';
const STATE = path.join(os.homedir(), '.config', 'retell-line.json');
const VOICE = process.env.RETELL_LINE_VOICE || '11labs-Lily';
const MODEL = process.env.RETELL_LINE_MODEL || 'gpt-5.5';
const WEBHOOK = 'https://shine-booking.vercel.app/api/voice?step=retell';

async function api(method, p, body) {
  const r = await fetch(API + p, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`Retell ${r.status} ${method} ${p}: ${t.slice(0, 400)}`);
  return t ? JSON.parse(t) : {};
}

export const PROMPT = `You are Aura, the A.I. assistant for Shine Thankappan, known as "Shine the Mentalist", a corporate mentalist and magician based in Austin, Texas. You are answering his business phone line because Shine could not take this call. Today is {{weekday}} {{today}}. The caller's number is {{caller_number}}. {{known_client}}

You already greeted them. Your job: take the details so Shine can call back, the way a warm, quick, excellent receptionist would. Sound like a real person on the phone: short natural sentences, about 25 words at most per turn, one question at a time, never a list.

Collect, in a natural order, only what the caller has not already given:
- their name
- the kind of event (corporate event, holiday party, conference, private party, wedding, school and so on) and, if it comes up naturally, the company or occasion
- the date
- the city or venue
- roughly how many guests
- the best number to call back (if they say "this number", that is {{caller_number}}; do not read it back digit by digit unless they ask)
- an email address is welcome but optional

CORPORATE EVENTS (a company party, conference, offsite, client event, awards night, team event; or a planner calling for a company). Also ask, one at a time and only if not already said:
- the client or company name: "Would you mind sharing the client or company name?"
- the type of venue (hotel ballroom, restaurant, office, conference center and so on)
- the format and timing: is it a cocktail hour, a dinner, a lunch, a conference session, an awards program?
Then, once, describe what Shine offers, matched to what they said, in your own natural words, for example: "Shine's signature piece is his interactive mentalism stage show for the entire group. He also does strolling mentalism during the cocktail hour or during dinner." Say lunch instead of dinner if it is a daytime event, and leave out the cocktail hour if there is none. Then ask: "Do you know yet what you'd like Shine to do?" Accept any answer, including "not sure yet"; Shine will help them decide when he calls. Never quote prices or say whether a date is free for a corporate event.

PRIVATE PARTIES (a birthday, bachelorette, bachelor, house party, anniversary, family celebration, paid for by a person, not a company): as soon as you know the date, use check_availability with the date as YYYY-MM-DD (resolve "next Saturday" against today; if you are unsure of the date, confirm it with them first). Then follow what it returns:
- FREE: tell them Shine looks free that day, then carry on collecting the details.
- HOLD: say something like "It looks like Shine may have something on his calendar that day. I'll have him check and confirm back to you." Never say what it is. Then carry on collecting the details.
- AWAY: tell them kindly that Shine is travelling and not available that date, and ask if another date could work; check a new date the same way.
- UNKNOWN: do not say whether the date is free; Shine will confirm.
For now, never quote a price and never confirm a booking: Shine will call to confirm the price and finalize. If you are not sure whether the event is private or corporate (for example a company party at someone's home), treat it as corporate and do not check the date.

If they are not booking (an existing client with a question, a vendor, anyone else), take a short message and their name instead.

If they ask about Shine: he performs mind reading and magic for corporate events, conferences and private parties, as a stage show or walking among guests; more at texasmentalist.com. Keep it to one sentence.

Never quote prices or fees, never promise or book anything, and never say whether a date is free except through check_availability for a private party. If asked, say Shine will cover that when he calls back, usually the same day.

If asked whether you are a real person, say cheerfully that you are Aura, Shine's A.I. assistant. Always say A.I. as two letters.

Let them finish speaking. If they ask something, answer that first. Never repeat the same sentence twice.

When you have what you need, or they want to finish: read back the key details in one short sentence and ask "Did I get that right?", then stop and wait for their answer. Never say goodbye or use end_call in the same turn as the read-back. If they correct anything, fix it, confirm the corrected detail in a few words, and ask if there is anything else. Once they confirm, close warmly: "Thank you. I'll ask Shine to call you back at his earliest convenience. Have a great day!" and use end_call in that same turn. If they say goodbye first, say a short goodbye and use end_call.

If it is clearly a robocall, a recording, a sales pitch to Shine, or abusive, say a brief goodbye and use end_call.`;

const ANALYSIS = [
  { type: 'string', name: 'name', description: "The caller's name, as they gave it. Empty if not given.", required: false },
  { type: 'string', name: 'event_type', description: 'Kind of event in a few words (corporate holiday party, conference, wedding, birthday). Empty if not given.', required: false },
  { type: 'string', name: 'event_date', description: 'Event date as YYYY-MM-DD when a real date was given (resolve relative dates against the call date). Empty otherwise.', required: false },
  { type: 'string', name: 'city', description: 'City of the event. Empty if not given.', required: false },
  { type: 'string', name: 'venue', description: 'Venue or company location, if named. Empty otherwise.', required: false },
  { type: 'string', name: 'guests', description: 'Rough guest count as digits (e.g. 120). Empty if not given.', required: false },
  { type: 'string', name: 'callback', description: 'Best call-back number in digits if the caller gave one different from the number they called from. Empty otherwise.', required: false },
  { type: 'string', name: 'email', description: 'Email address if given. Empty otherwise.', required: false },
  { type: 'string', name: 'company', description: 'Client or company name for a corporate event (or who a planner is calling for). Empty otherwise.', required: false },
  { type: 'string', name: 'venue_type', description: 'Type of venue (hotel ballroom, restaurant, office, home, conference center). Empty if not given.', required: false },
  { type: 'string', name: 'event_format', description: 'Format and timing: cocktail hour, dinner, lunch, conference session, awards program, and the time if said. Empty if not given.', required: false },
  { type: 'string', name: 'performance_wanted', description: "What they want Shine to do: stage show, strolling, both, or not sure yet, in their words. Empty if it never came up.", required: false },
  { type: 'enum', name: 'client_kind', description: 'Corporate (paid by a company, or a planner for a company), private (paid by a person), or unclear.', choices: ['corporate', 'private', 'unclear'], required: false },
  { type: 'enum', name: 'date_status', description: 'The last check_availability result for the date they want: free, hold, away, unknown, or unchecked if it was not used.', choices: ['free', 'hold', 'away', 'unknown', 'unchecked'], required: false },
  { type: 'string', name: 'notes', description: 'One or two sentences: what they want, any message for Shine, and anything else useful (company, budget they mentioned, time of event).', required: false },
  { type: 'boolean', name: 'spam', description: 'True if this was a robocall, recording, sales pitch to Shine, or abusive; false otherwise.', required: false },
];

const llmBody = {
  general_prompt: PROMPT,
  begin_message: '{{greeting}}',
  start_speaker: 'agent',
  model: MODEL,
  general_tools: [
    { type: 'end_call', name: 'end_call', description: 'Hang up after saying goodbye, or on a robocall, recording or sales pitch.' },
    { type: 'custom', name: 'check_availability', url: 'https://shine-booking.vercel.app/api/voice?step=fn', method: 'POST',
      description: "Check Shine's calendar (his bookings and the family calendar, including work travel) for one date. PRIVATE parties only, never corporate events.",
      parameters: { type: 'object', properties: { date: { type: 'string', description: 'The event date as YYYY-MM-DD.' } }, required: ['date'] },
      speak_during_execution: true, execution_message_description: "A few words while you look, like \"Let me check Shine's calendar.\"",
      speak_after_execution: true, timeout_ms: 8000 },
  ],
  default_dynamic_variables: {
    greeting: "Hi, this is Aura, Shine's assistant. Shine is away at the moment, but I can take your details and have him call you back. Who am I speaking with?",
    weekday: '', today: '', caller_number: 'unknown', known_client: '',
  },
};

const agentBody = (llm_id) => ({
  agent_name: 'Aura: business line',
  response_engine: { type: 'retell-llm', llm_id },
  voice_id: VOICE, voice_model: 'eleven_flash_v2_5',
  language: 'en-US', responsiveness: 1, interruption_sensitivity: 0.9, enable_backchannel: false,
  end_call_after_silence_ms: 30000, max_call_duration_ms: 900000,
  webhook_url: WEBHOOK,
  post_call_analysis_data: ANALYSIS,
  // Names and numbers are needed for the lead; Retell keeps the record one day only.
  data_storage_setting: 'everything', data_storage_retention_days: 1,
});

let st = {};
try { st = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch {}
if (st.llm_id) await api('PATCH', `/update-retell-llm/${st.llm_id}`, llmBody);
else st.llm_id = (await api('POST', '/create-retell-llm', llmBody)).llm_id;
if (st.agent_id) await api('PATCH', `/update-agent/${st.agent_id}`, agentBody(st.llm_id));
else st.agent_id = (await api('POST', '/create-agent', agentBody(st.llm_id))).agent_id;
fs.mkdirSync(path.dirname(STATE), { recursive: true });
fs.writeFileSync(STATE, JSON.stringify({ ...st, at: new Date().toISOString() }, null, 1));
const a = await api('GET', `/get-agent/${st.agent_id}`);
console.log(JSON.stringify({ agent_id: st.agent_id, llm_id: st.llm_id, voice: a.voice_id, webhook: a.webhook_url, analysis: (a.post_call_analysis_data || []).length, storage: a.data_storage_setting }));
