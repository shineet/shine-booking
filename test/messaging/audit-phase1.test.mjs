// 2026-12-28 audit, Phase 1 and 2: one opt-out reading, the $750 wording, one set of follow-up hours, website leads
// on the same first-reply path as Bark, one price brief. Pure functions only, no network.
//   node test/messaging/audit-phase1.test.mjs
import assert from 'node:assert/strict';
const { optOutIntent, validateOutgoing } = await import('../../lib/outbound-msg.js');
const { inBusinessHours, PRICE_BRIEF } = await import('../../lib/aura-policy.js');
const { assignmentForLead } = await import('../../lib/outbound-text.js');
const { repeatLeadPatch } = await import('../../lib/repeat-lead.js');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', n, name); };

ok('opt-out phrases still opt out', () => {
  for (const t of ['STOP', 'please stop texting me', "don't text me again", 'unsubscribe', 'take me off your list', "Don't call me or text me"]) assert.equal(optOutIntent(t), true, t);
});
ok('choosing a channel is not an opt-out', () => {
  for (const t of ["Please don't call me, just text", "don't call me, text me instead", 'Do not call me, email me the details', 'Stop calling me, text is better']) assert.equal(optOutIntent(t), false, t);
});
ok('ordinary messages are not opt-outs', () => {
  for (const t of ['Can you do the 14th?', 'Sounds great, call me tomorrow', 'What does it cost?']) assert.equal(optOutIntent(t), false, t);
});

const a = { min_price: 750, packages: [{ label: 'Deluxe 30', price: 750, minutes: 30 }, { label: 'Deluxe', price: 1000, minutes: 45 }] };
const st = { offers: [1500], packages_offered: ['Deluxe 30'] };
ok('the shortest package may be called the lowest price', () => {
  assert.deepEqual(validateOutgoing('The shortest show, 30 minutes, is $750, the lowest Shine offers.', a, st).problems, []);
});
ok('any other floor or final-price talk is still stopped', () => {
  assert.ok(validateOutgoing('Our lowest is $600.', a, st).problems.some((p) => p.code === 'floor_language'));
  assert.ok(validateOutgoing('$750 is the lowest and final price.', a, st).problems.some((p) => p.code === 'floor_language'));
  assert.ok(validateOutgoing('That is our minimum.', a, st).problems.some((p) => p.code === 'floor_language'));
});

// Austin is UTC-6 in winter. 2027-01-03 is a Sunday, 2027-01-04 a Monday.
ok('follow-ups: Sunday from noon, weekdays from 9am, never after 8pm', () => {
  assert.equal(inBusinessHours(new Date('2027-01-03T16:00:00Z')), false);   // Sun 10:00
  assert.equal(inBusinessHours(new Date('2027-01-03T18:30:00Z')), true);    // Sun 12:30
  assert.equal(inBusinessHours(new Date('2027-01-04T15:30:00Z')), true);    // Mon 09:30
  assert.equal(inBusinessHours(new Date('2027-01-05T02:30:00Z')), false);   // Mon 20:30
});

ok('a website lead becomes a website assignment with website consent evidence', () => {
  const { kind, assignment } = assignmentForLead({ id: 'c1', name: 'Dana Lee', phone: '(512) 555-0142', email: 'd@x.com', event_type: 'Birthday party', notes: '40th birthday at home in Round Rock' }, { origin: 'website' });
  assert.equal(assignment.source, 'website');
  assert.equal(assignment.source_ref, 'Website form');
  assert.match(assignment.consent.sms.evidence, /website contact form/);
  assert.ok(['private_priced', 'private_shine'].includes(kind));
  assert.equal(assignment.approval_mode, 'auto');
});
ok('a website lead with a company waits as a draft', () => {
  const { kind, assignment } = assignmentForLead({ id: 'c2', name: 'Sam', email: 's@acme.com', event_type: '', notes: 'Looking for entertainment\nCompany: Acme' }, { origin: 'website' });
  assert.equal(kind, 'corporate');
  assert.equal(assignment.approval_mode, 'initial');
});
ok('Bark leads are unchanged', () => {
  const { assignment } = assignmentForLead({ id: 'c3', name: 'Abbey', phone: '5125550100', event_type: 'Birthday' }, { barkId: '123' });
  assert.equal(assignment.source, 'bark');
  assert.equal(assignment.source_ref, 'Bark #123');
});
ok('a returning marketplace lead keeps its own source', () => {
  const { patch, reopened } = repeatLeadPatch({ status: 'lost', notes: 'old' }, { channel: 'email', source: 'Bark', eventDate: '2027-03-01' }, new Date('2027-01-01T12:00:00Z'));
  assert.equal(reopened, true);
  assert.equal(patch.lead_source, 'Bark');
  assert.match(patch.notes, /Bark again 2027-01-01/);
});
ok('one price brief carries the real packages and no $350', () => {
  assert.match(PRICE_BRIEF, /\$1,000/); assert.match(PRICE_BRIEF, /\$1,500/); assert.match(PRICE_BRIEF, /\$750/); assert.match(PRICE_BRIEF, /\$2,500/);
  assert.doesNotMatch(PRICE_BRIEF, /\$350/);
});
console.log(`${n}/${n} audit checks passed`);
