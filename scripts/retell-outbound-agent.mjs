// Makes (or updates) the SEPARATE Retell agent for Outbound Aura. It never touches the business-line agent
// (scripts/retell-line-agent.mjs, RETELL_LINE_AGENT). Same voice and timing settings as the line agent.
//   RETELL_API_KEY=... node scripts/retell-outbound-agent.mjs            prints what WOULD be published
//   RETELL_API_KEY=... node scripts/retell-outbound-agent.mjs --apply    creates/updates it; prints the agent id
// The id goes in Vercel as RETELL_OUTBOUND_AGENT. Ids are kept in ~/.config/retell-outbound.json so a rerun updates
// the same agent. No phone number is attached: calls are placed by our server through Twilio and joined over SIP.
// Rollback / off switch: remove RETELL_OUTBOUND_AGENT from Vercel (every outbound call stops), or delete the agent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OUTBOUND_PROMPT, OUTBOUND_TOOLS, OUTBOUND_ANALYSIS, OUTBOUND_PROMPT_VERSION } from '../lib/outbound-prompt.js';

const KEY = process.env.RETELL_API_KEY;
const APPLY = process.argv.includes('--apply');
const API = 'https://api.retellai.com';
const STATE = path.join(os.homedir(), '.config', 'retell-outbound.json');
const LINE_STATE = path.join(os.homedir(), '.config', 'retell-line.json');
const VOICE = process.env.RETELL_LINE_VOICE || '11labs-Lily';
const MODEL = process.env.RETELL_LINE_MODEL || 'gpt-5.5';
const WEBHOOK = 'https://shine-booking.vercel.app/api/voice?step=ob-done';

async function api(method, p, body) {
  const r = await fetch(API + p, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`Retell ${r.status} ${method} ${p}: ${t.slice(0, 400)}`);
  return t ? JSON.parse(t) : {};
}

const llmBody = {
  general_prompt: OUTBOUND_PROMPT, begin_message: '{{greeting}}', start_speaker: 'agent', allow_begin_message_interruption: false,
  model: MODEL, general_tools: OUTBOUND_TOOLS,
  default_dynamic_variables: { greeting: "Hi! This is Aura, Shine the Mentalist's A.I. assistant. Just so you know, this call is recorded. Is now a good time to chat?", customer_first: 'there',
    lead_context: '', delegation: 'No reason is given; do not give one.', offer: '', availability: '', duration: '45', opening_spoken: '', event_kind: 'their event', instructions: '', today: '', weekday: '' },
};
const agentBody = (llm_id) => ({
  agent_name: 'Aura: outbound (assigned leads only)', version_description: `Outbound Aura ${OUTBOUND_PROMPT_VERSION}`,
  response_engine: { type: 'retell-llm', llm_id },
  voice_id: VOICE, voice_model: 'eleven_flash_v2_5', voice_temperature: 1,
  language: 'en-US', responsiveness: 0.9, interruption_sensitivity: 0.8, enable_backchannel: false,
  end_call_after_silence_ms: 20000, max_call_duration_ms: 900000,
  webhook_url: WEBHOOK, post_call_analysis_data: OUTBOUND_ANALYSIS,
  data_storage_setting: 'everything', data_storage_retention_days: 1,
});

if (!APPLY) {
  console.log(JSON.stringify({ dry_run: true, agent: agentBody('<llm>'), tools: OUTBOUND_TOOLS.map((t) => t.name), analysis: OUTBOUND_ANALYSIS.length, prompt_chars: OUTBOUND_PROMPT.length }, null, 1).slice(0, 3000));
  process.exit(0);
}
if (!KEY) { console.error('RETELL_API_KEY missing'); process.exit(1); }
const st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
const line = fs.existsSync(LINE_STATE) ? JSON.parse(fs.readFileSync(LINE_STATE, 'utf8')) : {};
if (st.agent_id && st.agent_id === line.agent_id) { console.error('Refusing: the outbound state points at the business-line agent.'); process.exit(1); }
if (st.llm_id) await api('PATCH', `/update-retell-llm/${st.llm_id}`, llmBody); else st.llm_id = (await api('POST', '/create-retell-llm', llmBody)).llm_id;
if (st.agent_id) await api('PATCH', `/update-agent/${st.agent_id}`, agentBody(st.llm_id)); else st.agent_id = (await api('POST', '/create-agent', agentBody(st.llm_id))).agent_id;
fs.mkdirSync(path.dirname(STATE), { recursive: true });
fs.writeFileSync(STATE, JSON.stringify(st, null, 2));
const a = await api('GET', `/get-agent/${st.agent_id}`);
console.log(JSON.stringify({ agent_id: st.agent_id, llm_id: st.llm_id, voice: a.voice_id, webhook: a.webhook_url, analysis: (a.post_call_analysis_data || []).length, separate_from_line_agent: st.agent_id !== line.agent_id }));
