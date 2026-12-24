// node test/reply-coach/reply-coach.test.mjs  -- the reply coach with the model stubbed; no network, no real leads.
import assert from 'node:assert/strict';
import { lastJson, acceptCoached, withLearnedRule, coachReply, learnFromEdit } from '../../lib/reply-coach.js';

const draft = "Hi Dana,\n\nThanks for reaching out about the March 14 sales kickoff. A 45 minute stage show fits a room of 200 well.\n\nMy fee for that is $3,500.\n\nShine, The Mentalist";
let ok = 0; const t = async (name, fn) => { await fn(); ok++; console.log('ok', name); };

await t('lastJson finds the last object, fences and prose ignored', () => {
  assert.deepEqual(lastJson('thinking {"a":1}\n```json\n{"reply":"x","suggestions":["y"]}\n```'), { reply: 'x', suggestions: ['y'] });
  assert.equal(lastJson('no json here'), null);
});
await t('accepts a tightened reply', () => assert.ok(acceptCoached(draft, draft.replace('fits a room of 200 well', 'is right for 200'), 'email')));
await t('refuses a new price', () => assert.ok(!acceptCoached(draft, draft.replace('$3,500', '$2,900'), 'email')));
await t('refuses an added price', () => assert.ok(!acceptCoached(draft, draft + '\nStrolling is $500 extra.', 'email')));
await t('refuses a gutted reply', () => assert.ok(!acceptCoached(draft, 'Hi Dana, sounds great! Shine', 'email')));
await t('refuses internal tags', () => assert.ok(!acceptCoached(draft, draft + ' [BOOKING_INTENT]', 'email')));
await t('refuses an SMS over 1550', () => assert.ok(!acceptCoached('x'.repeat(1500), 'y'.repeat(1600), 'sms')));
await t('learned rules section created once, no repeats', () => {
  const a = withLearnedRule('Be warm.', 'Always ask for the venue address.');
  assert.equal(a, 'Be warm.\n\nLearned from your edits:\n- Always ask for the venue address.');
  const b = withLearnedRule(a, 'Never offer strolling for birthdays.');
  assert.equal(b, a + '\n- Never offer strolling for birthdays.');
  assert.equal(withLearnedRule(b, 'always ask for the venue address.'), b);
  assert.equal(withLearnedRule('', 'Always x y z.'), 'Learned from your edits:\n- Always x y z.');
});

process.env.ANTHROPIC_KEY = 'test';
const stub = (body, status = 200) => { globalThis.fetch = async (url, opts) => { stub.last = JSON.parse(opts.body); return { ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) }; }; };
const reply = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });

await t('coach improves and returns suggestions, em dashes removed', async () => {
  const better = draft.replace('fits a room of 200 well', 'is built for a room of 200') + '\n\nWant to jump on a 10 minute call this week?';
  stub(reply(JSON.stringify({ reply: better.replace('call', 'call — '), suggestions: ['Added a clear next step — a call.', 'Kept the fee as quoted.'] })));
  const r = await coachReply({ draft, channel: 'email', thread: 'THEM: we need a show for our kickoff' });
  assert.ok(r.text.includes('10 minute call'));
  assert.ok(!/[—–]/.test(r.text) && !/[—–]/.test(r.suggestions.join(' ')));
  assert.equal(r.suggestions.length, 2);
  assert.equal(stub.last.model, 'claude-opus-5-5');
});
await t('coach that changes a price is ignored, with its notes', async () => {
  stub(reply(JSON.stringify({ reply: draft.replace('$3,500', '$3,000'), suggestions: ['Lowered the fee.'] })));
  assert.deepEqual(await coachReply({ draft }), { text: draft, suggestions: [] });
});
await t('API error -> first draft, no notes', async () => {
  stub({ error: { message: 'overloaded' } }, 529);
  assert.deepEqual(await coachReply({ draft }), { text: draft, suggestions: [] });
});
await t('refusal -> first draft', async () => {
  stub({ stop_reason: 'refusal', content: [] });
  assert.deepEqual(await coachReply({ draft }), { text: draft, suggestions: [] });
});
await t('garbage -> first draft', async () => {
  stub(reply('Sure! Here is a better version: Hi Dana...'));
  assert.deepEqual(await coachReply({ draft }), { text: draft, suggestions: [] });
});
await t('timeout -> first draft', async () => {
  globalThis.fetch = (url, opts) => new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const t0 = Date.now();
  assert.deepEqual(await coachReply({ draft, timeoutMs: 300 }), { text: draft, suggestions: [] });
  assert.ok(Date.now() - t0 < 2000);
});
await t('learnFromEdit returns a rule or nothing', async () => {
  stub(reply('{"rule":"Always end with a question that books a call."}'));
  assert.equal(await learnFromEdit({ draft, sent: draft + '\nCan we talk Thursday?' }), 'Always end with a question that books a call.');
  stub(reply('{"rule":""}'));
  assert.equal(await learnFromEdit({ draft, sent: draft.replace('Dana', 'Dana Lee') }), '');
  assert.equal(await learnFromEdit({ draft, sent: draft }), '');
});
console.log(`\n${ok} passed`);
