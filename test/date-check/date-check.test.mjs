// node test/date-check/date-check.test.mjs  (no network, no env)
import assert from 'node:assert/strict';
import { checkEventDate, resolveDateSaid, austinToday, wrongDatesSaid, parseTime, clarifyResult } from '../../lib/date-check.js';
import { todayCentral } from '../../lib/event-date.js';

const XMAS = new Date('2026-12-25T18:00:00Z');   // Friday, noon in Austin
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ok ', name); };

t('call 8: "Saturday, March 28, 2027" is a Sunday, so Aura must ask', () => {
  const r = checkEventDate({ date: '2027-03-28', weekday_said: 'Saturday' }, XMAS);
  assert.equal(r.ok, false); assert.equal(r.problems[0].code, 'weekday_mismatch');
  assert.match(r.problems[0].say, /March 28, 2027 is a Sunday, not a Saturday/);
  assert.match(r.problems[0].say, /Saturday, March 27, 2027/); assert.match(r.problems[0].say, /Saturday, April 3, 2027/);
  assert.match(clarifyResult(r), /^CLARIFY/);
});
t('the weekday inside the caller\'s own words is caught too', () => {
  const r = checkEventDate({ date: '2027-03-28', date_said: 'Saturday, March 28th' }, XMAS);
  assert.ok(r.problems.some((p) => p.code === 'weekday_mismatch'));
});
t('a consistent date passes and is read back with its weekday', () => {
  const r = checkEventDate({ date: '2027-03-27', weekday_said: 'saturday', date_said: 'Saturday March 27' }, XMAS);
  assert.equal(r.ok, true); assert.equal(r.spoken, 'Saturday, March 27, 2027');
});
t('relative dates resolve against Austin today', () => {
  assert.equal(resolveDateSaid('tomorrow', XMAS).iso, '2026-12-26');
  assert.equal(resolveDateSaid('this Saturday', XMAS).iso, '2026-12-26');
  assert.equal(resolveDateSaid('Saturday', XMAS).iso, '2026-12-26');
  assert.equal(resolveDateSaid('this coming Friday', XMAS).iso, '2027-01-01');
});
t('"next Saturday" is ambiguous and Aura asks which', () => {
  const r = resolveDateSaid('next Saturday', XMAS);
  assert.equal(r.ambiguous, true); assert.deepEqual(r.options, ['2026-12-26', '2027-01-02']);
  const c = checkEventDate({ date_said: 'next Saturday' }, XMAS);
  assert.equal(c.ok, false); assert.equal(c.problems[0].code, 'relative_ambiguous'); assert.match(c.problems[0].say, /December 26, 2026 or Saturday, January 2, 2027/);
});
t('a weekday said on that same weekday is ambiguous (today or next week)', () => {
  const sat = new Date('2026-12-26T18:00:00Z');
  assert.equal(resolveDateSaid('Saturday', sat).ambiguous, true);
});
t('year transition: in December, "January 5" is next year; "December 31" is this year', () => {
  assert.equal(resolveDateSaid('January 5th', XMAS).iso, '2027-01-05');
  assert.equal(resolveDateSaid('December 31', XMAS).iso, '2026-12-31');
  assert.equal(resolveDateSaid('December 20', XMAS).iso, '2027-12-20');
  assert.equal(resolveDateSaid('1/9', XMAS).iso, '2027-01-09');
});
t('a past date is refused with the likely intended year', () => {
  const r = checkEventDate({ date: '2026-03-28' }, XMAS);
  assert.equal(r.problems[0].code, 'past_date'); assert.match(r.problems[0].say, /Did they mean Sunday, March 28, 2027/);
});
t('impossible dates and far-off years are caught', () => {
  assert.equal(checkEventDate({ date: '2027-02-30' }, XMAS).problems[0].code, 'invalid_date');
  assert.equal(checkEventDate({ date: '2029-06-02' }, XMAS).problems[0].code, 'too_far');
});
t('what they said vs what Aura understood', () => {
  const r = checkEventDate({ date: '2027-03-28', date_said: 'March 27' }, XMAS);
  assert.ok(r.problems.some((p) => p.code === 'date_mismatch'));
});
t('AM/PM: "7" with no morning or evening is asked about', () => {
  const r = checkEventDate({ date: '2027-03-27', start_time: '07:00', time_said: 'seven' }, XMAS);
  assert.ok(r.problems.some((p) => p.code === 'ampm_unclear'));
  const r2 = checkEventDate({ date: '2027-03-27', start_time: '19:00', time_said: '7' }, XMAS);
  assert.ok(r2.problems.some((p) => p.code === 'ampm_unclear'));
});
t('AM/PM: clear times pass; an early hour with no words is confirmed', () => {
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '19:00', time_said: '7 pm' }, XMAS).ok, true);
  for (const said of ['8pm', '8PM', '7:30pm', '8p.m.', 'around 8pm', '10am']) assert.equal(checkEventDate({ date: '2027-03-27', start_time: said.includes('10') ? '10:00' : said.includes(':30') ? '19:30' : '20:00', time_said: said }, XMAS).ok, true, said);
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '20:00', time_said: '8' }, XMAS).ok, false);   // a bare 8 is still asked about
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '7:30 pm' }, XMAS).startTime, '19:30');
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '19:00' }, XMAS).ok, true);
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '07:00' }, XMAS).problems[0].code, 'early_time');
  assert.equal(checkEventDate({ date: '2027-03-27', start_time: '18:00', time_said: 'dinner at 6' }, XMAS).ok, true);
  assert.equal(parseTime('noon').hhmm, '12:00'); assert.equal(parseTime('12 am').hhmm, '00:00'); assert.equal(parseTime('25:00'), null);
});
t('Austin time zone: late evening UTC is still the same Austin day, with daylight saving', () => {
  assert.equal(austinToday(new Date('2026-12-26T03:30:00Z')), '2026-12-25');      // 9:30 p.m. CST
  assert.equal(resolveDateSaid('tomorrow', new Date('2026-12-26T03:30:00Z')).iso, '2026-12-26');
  assert.equal(austinToday(new Date('2027-07-05T05:30:00Z')), '2027-07-05');      // 12:30 a.m. CDT
  assert.equal(todayCentral(new Date('2027-07-05T05:30:00Z')), '2027-07-05');     // was a fixed UTC-6 (wrong in summer)
});
t('call quality: a weekday and date that do not match is found in what Aura said', () => {
  assert.equal(wrongDatesSaid('Perfect, Saturday, March 28th, 2027 at 7.', XMAS).length, 1);
  assert.equal(wrongDatesSaid('Perfect, Saturday, March 27th, 2027 at 7.', XMAS).length, 0);
  assert.equal(wrongDatesSaid('so Sunday, January 3 works', XMAS).length, 0);   // 2027-01-03 is a Sunday
});
console.log(`\n${n} date checks passed`);
