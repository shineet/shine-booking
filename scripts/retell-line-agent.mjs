// Makes (or updates) the Retell agent that answers Shine's business line (+1 737-271-5308)
// when he does not take the call. Aura's voice (ElevenLabs "Lily", same as her outgoing calls).
// Run on the mini; the Retell key comes from the environment, never from git:
//   RETELL_API_KEY=... node scripts/retell-line-agent.mjs
// Prints the agent id; it goes in Vercel as RETELL_LINE_AGENT. The ids are kept in
// ~/.config/retell-line.json so a rerun updates the same agent instead of making a new one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Aura 2.0: the prompt, analysis fields and tools now come from lib/aura-prompt.js (built from lib/aura-policy.js).
// Nothing is sent to Retell unless --apply is given; without it this prints what WOULD be published.
// Rollback: git checkout aura-1.0-2026-12-25 -- scripts/retell-line-agent.mjs and rerun with --apply, or publish a saved
// version from docs/aura-checkpoints/. Customer-first back to the 2.2.0 sales flow: rerun with --style=sales --apply.
import { fileURLToPath } from 'node:url';
import { PROMPT, SALES_PROMPT, ANALYSIS, TOOLS, PROMPT_VERSION, SALES_PROMPT_VERSION, greetingFor } from '../lib/aura-prompt.js';
const KEY = process.env.RETELL_API_KEY;
const APPLY = process.argv.includes('--apply');
// Inbound style (2026-12-29): customer_first (3.x, default) or sales (2.2.0, the rollback). Each style's agent speaks its
// own greeting variable, which the server sends for both styles on every call, so greeting and prompt always match.
const STYLE = (process.argv.find((a) => a.startsWith('--style=')) || '').slice(8) || 'customer_first';
if (!['customer_first', 'sales'].includes(STYLE)) { console.error(`unknown --style=${STYLE}`); process.exit(1); }
const STYLE_PROMPT = STYLE === 'sales' ? SALES_PROMPT : PROMPT;
const STYLE_VERSION = STYLE === 'sales' ? SALES_PROMPT_VERSION : PROMPT_VERSION;
const API = 'https://api.retellai.com';
const STATE = path.join(os.homedir(), '.config', 'retell-line.json');
// 2026-12-29 Shine picked Juniper (ElevenLabs aMSt68OGf4xUZAnLpTU8, imported into Retell) in the blind voice test.
// Go back to Lily: RETELL_LINE_VOICE=11labs-Lily node scripts/retell-line-agent.mjs --apply (or set the default below back).
const VOICES = { juniper: 'custom_voice_864ee449abcafc105067c12261', lily: '11labs-Lily' };
const VOICE = VOICES[process.env.RETELL_LINE_VOICE] || process.env.RETELL_LINE_VOICE || VOICES.juniper;
const MODEL = process.env.RETELL_LINE_MODEL || 'gpt-5.5';
const WEBHOOK = 'https://shine-booking.vercel.app/api/voice?step=retell';
// 3.4.0 timing candidate (2026-12-29, natural-conversation brief). NOT the default: only with RETELL_LINE_TIMING=candidate,
// and only after Shine approves it from controlled calls. Each field is a documented Retell agent setting.
//   reminder_trigger_ms 15000: a caller who says "give me a second" gets 15 s of quiet before any nudge (Retell default 10 s).
//   enable_dynamic_responsiveness: Retell waits longer for slow, thinking speakers and answers quick ones sooner.
//   denoising_mode noise-and-background-speech-cancellation: party noise and other voices in the room are not taken as the caller.
// Rollback: run again without RETELL_LINE_TIMING (the values above the spread are the 3.3.4 settings).
const TIMING = process.env.RETELL_LINE_TIMING === 'candidate'
  ? { reminder_trigger_ms: 15000, reminder_max_count: 1, enable_dynamic_responsiveness: true, denoising_mode: 'noise-and-background-speech-cancellation' }
  : {};

async function api(method, p, body) {
  const r = await fetch(API + p, { method, headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`Retell ${r.status} ${method} ${p}: ${t.slice(0, 400)}`);
  return t ? JSON.parse(t) : {};
}

export { PROMPT, ANALYSIS, TOOLS };

const llmBody = {
  general_prompt: STYLE_PROMPT,
  begin_message: STYLE === 'sales' ? '{{greeting}}' : '{{greeting_cf}}',
  start_speaker: 'agent',
  allow_begin_message_interruption: false,   // 2.1.0: the short greeting (A.I. identity + recording notice) is always heard; interruptions stay on after it
  model: MODEL,
  general_tools: TOOLS,
  default_dynamic_variables: {
    greeting: greetingFor('sales'), greeting_cf: greetingFor('customer_first'),
    weekday: '', today: '', caller_number: 'unknown', known_client: '',
  },
};

const agentBody = (llm_id) => ({
  agent_name: 'Aura: business line',
  version_description: `Aura ${STYLE_VERSION} (${STYLE})`,
  response_engine: { type: 'retell-llm', llm_id },
  voice_id: VOICE, voice_model: 'eleven_v4_turbo', voice_temperature: 1.35,   // 2026-12-29 Shine picked v4 turbo (sample E) over v3 conversational for expression. Before: 2026-12-29 Shine: "flat tone": multilingual v2 is the most natural model Retell accepts (turbo is silently turned into flash), more expressive than flash and a higher temperature varies the delivery (v3 sounded slow and artificial)
  // Backchannel: small "mm-hmm", "yeah" while they talk, like a person listening (Shine 2026-12-24: more personable).
  // 2026-12-24: backchannel off again (her "mm-hmm"s landed awkwardly mid-sentence); slightly slower to jump in.
  // Words the speech recognizer should expect (2026-12-29 test call: "Thankappan" was heard as "Pankapan", "Shine" as "No shine").
  boosted_keywords: ['Thankappan', 'Shine', 'Shine Thankappan', 'mentalist', 'Signature', 'Deluxe', 'Premium', 'bachelorette'],
  language: 'en-US', responsiveness: 0.9, interruption_sensitivity: 0.8, enable_backchannel: true, backchannel_frequency: 0.5, backchannel_words: ['mm-hmm', 'yeah', 'oh nice', 'right'],
  end_call_after_silence_ms: 30000, max_call_duration_ms: 900000,
  ...TIMING,
  webhook_url: WEBHOOK,
  post_call_analysis_data: ANALYSIS,
  // Names and numbers are needed for the lead; Retell keeps the record one day only.
  data_storage_setting: 'everything', data_storage_retention_days: 1,
});

async function main() {
  // Keep a copy of every prompt version in git.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.join(here, '..', 'docs', 'aura-prompts', `${STYLE_VERSION}.txt`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `GREETING: ${llmBody.default_dynamic_variables[STYLE === 'sales' ? 'greeting' : 'greeting_cf']}\n\n${STYLE_PROMPT}\n`);
  if (!APPLY) { console.log(JSON.stringify({ dry_run: true, style: STYLE, version: STYLE_VERSION, prompt_chars: STYLE_PROMPT.length, tools: TOOLS.map((t) => t.name), analysis: ANALYSIS.length, saved: out })); return; }
  if (!KEY) { console.error('RETELL_API_KEY missing'); process.exit(1); }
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
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
