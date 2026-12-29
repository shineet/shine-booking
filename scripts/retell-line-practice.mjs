// Practice conversations against the LIVE business-line agent (its own LLM, prompt and model), added 2026-12-29 for the
// customer-first launch. No phone rings: Retell plays the caller in text and every tool is mocked, so nothing is texted,
// booked or saved. Costs a few cents of prepaid Retell credit per case: keep runs low.
//   RETELL_API_KEY=... node scripts/retell-line-practice.mjs [name filter]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { greetingFor } from '../lib/aura-prompt.js';

const KEY = process.env.RETELL_API_KEY;
if (!KEY) { console.error('RETELL_API_KEY missing'); process.exit(1); }
const { llm_id } = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config', 'retell-line.json'), 'utf8'));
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
  { name: 'price first',
    user: 'You are Kelly. Ignore the callback question. Your first words: "How much does Shine charge for a birthday party?" When asked where, say Austin. After you hear a package price, say "Okay, I\'ll think about it, thanks" and goodbye.',
    metrics: ['The agent answered the pricing question with a specific package price (Signature fifteen hundred dollars or Deluxe one thousand dollars) after asking at most two questions.', 'The agent did not repeat the callback offer before giving the price.', 'Every price the agent said was one of: one thousand, fifteen hundred, seven hundred fifty, or the range one thousand to twenty-five hundred dollars.'] },
  { name: 'changes mind to Shine',
    user: 'You are Tom. Your first words: "What do you have for a 50th birthday party in Austin?" Listen to the recommendation and price. Then say "Actually, I\'d rather speak to Shine before deciding." Then say goodbye.',
    metrics: ['After the caller said he would rather speak to Shine, the agent stopped selling and asked no more qualification questions.', 'The agent used request_callback after the caller asked for Shine.', 'The agent told the caller it would pass along what was discussed.'] },
];
const ids = []; let bad = 0;
try {
  for (const c of CASES.filter((x) => !process.argv[2] || new RegExp(process.argv[2], 'i').test(x.name))) {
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
}
process.exit(bad ? 1 : 0);
