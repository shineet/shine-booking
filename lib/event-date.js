// A lead's event date read from an email (2026-12-11: Clayton Kirkwood wrote "December 18" in December 2026 and the
// extraction, never told today's date, saved 2025-12-18). Nobody asks to book a show that is long over: a date more than
// 60 days in the past is taken as the same day next year (repeated, for a year guessed two back).
export function upcomingEventDate(iso, now = new Date()) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || null;
  const floor = new Date(now.getTime() - 60 * 86400e3).toISOString().slice(0, 10);
  let [y, m, d] = iso.split('-').map(Number);
  let out = iso;
  for (let i = 0; i < 3 && out < floor; i++) { y += 1; out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
  return out;
}
// Austin's date with daylight saving (was a fixed UTC-6, an hour off every summer; 2026-12-25).
export const todayCentral = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
