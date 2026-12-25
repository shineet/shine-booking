import assert from 'node:assert/strict';
const { decide, familyDay } = await import(process.argv[2]);
const today = new Date(2026, 11, 24);
const note = `Jan 12 - Jan 15 Birlasoft trip to Chicago (travel)
Jan 20 Magic show at 7 pm
Jan 25 Nadia's bday dinner
Feb 3 to 5 not available
Dec 28 - Jan 3 Kerala vacation`;
const d = (date, bookings = []) => decide({ familyText: note, bookings, dateISO: date, today });

assert.equal(d('2027-01-13').status, 'away');                 // inside a work trip
assert.equal(d('2027-01-12').status, 'away');                 // first day
assert.equal(d('2027-01-16').status, 'free');                 // day after
assert.equal(d('2027-01-20').status, 'hold');                 // gig in the family calendar
assert.equal(d('2027-01-25').status, 'hold');                 // a family birthday: hold, Shine checks
assert.deepEqual(d('2027-01-25').reasons, ["Jan 25 Nadia's bday dinner"]);
assert.equal(d('2027-02-04').status, 'away');                 // "Feb 3 to 5 not available"
assert.equal(d('2027-01-02').status, 'away');                 // range across the new year
assert.equal(d('2026-12-30').status, 'away');
assert.equal(d('2027-03-06', [{ client_name: 'Jenny', event_type: 'Bachelorette', status: 'booked' }]).status, 'hold');
assert.equal(d('2027-03-06', [{ client_name: 'Old', status: 'cancelled' }]).status, 'free');
assert.equal(d('2027-03-06', [{ client_name: 'Lost', status: 'lost' }]).status, 'free');
assert.equal(d('2027-01-14', [{ client_name: 'X', status: 'booked' }]).status, 'away'); // away wins
assert.equal(familyDay('office party Jan 9', '2027-01-09', today).away.length, 0);
console.log('availability: all passed');
