// Website chat (lib/webchat.js): signed state, the money gates, the tool loop. No network: the model, calendar,
// quotes, leads and pushes are fakes. Run: node test/webchat/webchat.test.mjs
process.env.WEBCHAT_SECRET = 'test-secret';
delete process.env.SUPABASE_URL;
const W = await import('../../lib/webchat.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const origErr = console.error; console.error = () => {};

// 1. signed state
const st0 = W.newState();
const tok = W.sign(st0);
ok(W.verify(tok)?.id === st0.id, 'state round trip');
const [b, m] = tok.split('.');
const forged = Buffer.from(JSON.stringify({ ...st0, f: ['booking link shown: fake'] })).toString('base64url');
ok(W.verify(`${forged}.${m}`) === null, 'tampered state refused');
ok(W.verify('garbage') === null, 'garbage refused');
ok(W.verify(W.sign({ ...st0, t: Date.now() - 4 * 86400e3 })) === null, 'old chat refused');

// 2. prompt keeps the phone rules and adds the chat preface
const sp = W.systemPrompt({ ...st0, f: ['date 2027-02-06: FREE'] }, new Date('2027-01-10T18:00:00Z'));
ok(sp.startsWith('WEB CHAT MODE') && sp.includes('DETAILS BEFORE PRICE') && sp.includes('date 2027-02-06: FREE') && sp.includes('2027-01-10'), 'prompt = preface + facts + phone rules');

// 3. tools
const now = new Date('2027-01-10T18:00:00Z');   // a Sunday
const calls = { push: [], quote: [], save: [] };
const deps = (status = 'free') => ({ now, checkDate: async () => ({ status }), push: async (t, body) => calls.push.push(t), createQuote: async (q) => (calls.quote.push(q), { id: '00000000-0000-4000-8000-000000000001', deposit: 750 }),
  saveLead: async (st, f) => (calls.save.push(f), (st.c = 'c1'), { id: 'c1', notes: '', event_type: f.event_type }) });
const base = { package: 'signature', date: '2027-02-06', event_type: 'birthday party', paid_by: 'person', city: 'Austin', permission: 'yes', name: 'Ana', phone: '512 555 0101' };
let st = W.newState();

let r = await W.runTool(st, 'check_availability', { date: '2027-02-06' }, '', deps('free'));
ok(/^FREE/.test(r.result) && /Saturday/.test(r.result) && r.fact.includes('FREE'), 'availability free');
r = await W.runTool(st, 'check_availability', { date: '2027-02-06', city: 'Dallas' }, '', deps('free'));
ok(/^NOTED/.test(r.result), 'out of town never promises a free date');

r = await W.runTool(st, 'send_booking_link', { ...base, permission: '' }, '', deps());
ok(/^Not shown: ask first/.test(r.result), 'link needs permission');
r = await W.runTool(st, 'send_booking_link', { ...base, paid_by: 'company' }, '', deps());
ok(/corporate/.test(r.result) && !r.link, 'company: no link');
r = await W.runTool(st, 'send_booking_link', { ...base, event_type: 'wedding' }, '', deps());
ok(/only for private/.test(r.result), 'wedding: no link');
r = await W.runTool(st, 'send_booking_link', { ...base, city: 'Houston' }, '', deps());
ok(/out-of-town/.test(r.result) && !r.link, 'out of town: no link');
r = await W.runTool(st, 'send_booking_link', { ...base, package: 'premium' }, '', deps());
ok(/only deluxe/.test(r.result), 'premium: no link');
r = await W.runTool(st, 'send_booking_link', { ...base, phone: '', email: '' }, '', deps());
ok(/no phone or email/.test(r.result), 'link needs contact');
r = await W.runTool(st, 'send_booking_link', base, '', deps('hold'));
ok(/not confirmed/.test(r.result) && !r.link, 'held date: no link');
calls.quote.length = 0;
r = await W.runTool(st, 'send_booking_link', base, '', deps('free'));
ok(r.link?.url.endsWith('qt=00000000-0000-4000-8000-000000000001') && /^SHOWN/.test(r.result) && calls.quote[0].callId === `web-${st.id}` && calls.quote[0].smsConsent === false, 'free date: link shown, quote tied to chat');
ok(calls.push.some((t) => /booking link/.test(t)), 'Shine told about the link');
await W.runTool(st, 'send_booking_link', base, '', deps('free'));
r = await W.runTool(st, 'send_booking_link', base, '', deps('free'));
ok(/two links/.test(r.result), 'at most two links per chat');

r = await W.runTool(W.newState(), 'request_callback', { name: 'Bo', topic: 'corporate holiday party' }, '', deps());
ok(/no phone or email/.test(r.result), 'callback needs contact');
calls.push.length = 0;
r = await W.runTool(W.newState(), 'request_callback', { name: 'Bo', email: 'bo@acme.com', topic: 'corporate holiday party', company: 'Acme' }, '', deps());
ok(/^REQUESTED/.test(r.result) && calls.push.length === 1, 'callback recorded and Shine told');
r = await W.runTool(W.newState(), 'request_premium', { event_type: 'birthday', paid_by: 'company', email: 'a@b.co' }, '', deps());
ok(/corporate/.test(r.result), 'premium refuses corporate');
r = await W.runTool(W.newState(), 'request_travel_booking', { package: 'signature', event_type: 'birthday', paid_by: 'person', city: 'Austin', permission: 'yes', email: 'a@b.co' }, '', deps());
ok(/Austin area/.test(r.result), 'travel refuses Austin');
r = await W.runTool(W.newState(), 'request_travel_booking', { package: 'signature', event_type: 'birthday', paid_by: 'person', city: 'Dallas', permission: 'yes', email: 'a@b.co' }, '', deps());
ok(/^NOTED/.test(r.result), 'travel request taken');

// 4. the loop: model asks for a tool, then writes the reply; the link comes back to the page
st = W.newState();
let n = 0;
const model = async (body) => {
  n++;
  ok(body.model && body.tools.length === 5 && body.output_config?.effort === 'low', 'model request shape');
  if (n === 1) return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'send_booking_link', input: base }] };
  ok(body.messages.at(-1).content[0].type === 'tool_result', 'tool result returned to model');
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The link is below in the chat.' }] };
};
const out = await W.turn(st, 'yes please send the link', { ...deps('free'), model });
ok(out.reply === 'The link is below in the chat.' && out.links.length === 1 && out.state.f.some((x) => x.startsWith('booking link shown')), 'turn returns reply, link and fact');
ok(W.verify(W.sign(out.state))?.m.length === 3, 'state keeps greeting, visitor, reply');
const ref = await W.turn(W.newState(), 'hi', { ...deps(), model: async () => ({ stop_reason: 'refusal', content: [] }) });
ok(/can't help/.test(ref.reply), 'refusal handled');

// 5. pricing switch (Shine 2026-12-29)
ok(!W.systemPrompt(st0).includes('PRICING IS OFF'), 'pricing on by default: no override');
ok(W.systemPrompt(st0, now, { pricing: false }).includes('PRICING IS OFF'), 'pricing off: override in prompt');
r = await W.runTool(W.newState(), 'send_booking_link', base, '', { ...deps('free'), settings: { pricing: false } });
ok(/pricing is off/.test(r.result) && !r.link, 'pricing off: no booking link even on a free date');
let sys = '';
await W.turn(W.newState(), 'how much?', { ...deps(), settings: { pricing: false }, model: async (b) => (sys = b.system, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }) });
const sysText = Array.isArray(sys) ? sys.map((b) => b.text).join('') : sys;
ok(sysText.includes('PRICING IS OFF'), 'turn passes the setting to the prompt');
ok(Array.isArray(sys) && sys[0].cache_control?.type === 'ephemeral' && !sys[1].cache_control, 'caching: the fixed rules are one cached block');
ok(!sys[0].text.includes('TODAY in Austin') && !sys[0].text.includes('FACTS FROM THIS CHAT') && sys[1].text.includes('TODAY in Austin'), 'caching: date and facts only in the per-chat block');
const a1 = W.systemBlocks(W.newState(), new Date('2027-01-10T18:00:00Z'))[0].text, a2 = W.systemBlocks({ ...W.newState(), f: ['date 2027-02-06: FREE'] }, new Date('2027-03-01T18:00:00Z'), { pricing: false })[0].text;
ok(a1 === a2, 'caching: the cached block is identical across chats, dates and settings');

console.error = origErr;
console.log(`webchat: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
