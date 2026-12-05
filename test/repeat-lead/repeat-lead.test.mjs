import assert from 'node:assert/strict';
import { repeatLeadPatch } from '../../lib/repeat-lead.js';
const now = new Date('2026-12-04T18:00:00Z');
const sub = { channel: 'web', eventDate: '2026-12-31', eventType: 'Corporate', guests: '80', message: 'NYE show?' };
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };

t('lost lead reopens with the new date', () => {
  const { patch, reopened } = repeatLeadPatch({ status: 'lost', event_date: '2025-06-01', notes: 'old' }, sub, now);
  assert.equal(reopened, true); assert.equal(patch.status, 'new'); assert.equal(patch.event_date, '2026-12-31');
  assert.equal(patch.lead_source, 'Website form'); assert.match(patch.notes, /^old\n\nWebsite form again 2026-12-04, date 2026-12-31.*NYE show\?$/);
});
t('completed client reopens', () => {
  assert.equal(repeatLeadPatch({ status: 'completed', event_date: '2025-12-31' }, sub, now).patch.status, 'new');
});
t('stale open lead reopens; no date clears the old one', () => {
  const { patch } = repeatLeadPatch({ status: 'pricing_sent', event_date: '2026-10-01' }, { channel: 'web' }, now);
  assert.equal(patch.status, 'new'); assert.equal(patch.event_date, null);
});
t('live open lead keeps status, takes the new date', () => {
  const { patch, reopened } = repeatLeadPatch({ status: 'chatting', event_date: '2027-01-10' }, sub, now);
  assert.equal(reopened, false); assert.equal(patch.status, undefined); assert.equal(patch.event_date, '2026-12-31');
});
t('booked client keeps everything but gets the note', () => {
  const { patch } = repeatLeadPatch({ status: 'contract_signed', event_date: '2026-11-01', phone: '1' }, { ...sub, phone: '2' }, now);
  assert.equal(patch.status, undefined); assert.equal(patch.event_date, undefined); assert.equal(patch.phone, undefined);
  assert.match(patch.notes, /Website form again/);
});
t('phone fills only when missing', () => {
  assert.equal(repeatLeadPatch({ status: 'new' }, { ...sub, phone: '555' }, now).patch.phone, '555');
});
console.log(`${n}/6 passed`);
