// Lead details in the site's own words, made to fit Aura's fields (2026-12-30, Susana's details were blank: "6:00 PM to
// 10:00 PM", "Evening (6pm - 10pm)" and "Less than 10 guests" did not fit, and what she asked for was not copied).
export function clock24(t) {
  const m = String(t || '').match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i) || String(t || '').match(/^\s*(\d{1,2}):(\d{2})\s*$/);
  if (!m) return null;
  let h = +m[1]; const min = m[2] || '00';
  if (m[3]) { if (/p/i.test(m[3]) && h < 12) h += 12; if (/a/i.test(m[3]) && h === 12) h = 0; }
  return h < 24 && +min < 60 ? `${String(h).padStart(2, '0')}:${min}` : null;
}
export function guestCount(g) {
  const t = String(g || ''); const n = t.match(/\d+/);
  if (!n) return null;
  return +n[0];   // 'Less than 10 guests' is 10 here; the exact words stay in the inquiry Aura reads
}
export function askedFor(lead) {
  const t = String(lead.notes || ''), pick = (re) => ((t.match(re) || [])[1] || '').trim();
  const service = pick(/From (?:Bark|GigSalad) \(([^,)]+)/i) || pick(/Requesting:\s*([^\n]+)/i);
  const kind = pick(/which type\(s\)? of (?:magic|entertainment)[^?\n]*\?\s*([^\n]+)/i) || pick(/Magic type:\s*([^\n]+)/i);
  const long = pick(/how long[^?\n]*\?\s*([^\n]+)/i);
  const parts = [service, long && `for ${long}`, kind].filter(Boolean);
  return parts.length ? parts.join(', ').slice(0, 300) : '';
}
