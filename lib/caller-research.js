// Event context research during the call (Aura 2.0, 2026-12-25).
//
// Changed from Aura 1.0: this no longer looks the PERSON up and no longer judges what they can afford
// (no neighborhood, income, property, employer-as-wealth or social media). Package recommendations come from
// the event itself (lib/aura-policy.js and the prompt), so equal events get equal prices.
//
// What it still does, only when there is something to look up: a company or a venue the caller named.
//  - company: is a business behind this event (so it must be handled as corporate)?
//  - venue: what kind of place is it (hotel ballroom, restaurant, private home, outdoor), and is it in the area?
// Results are hints, never facts: uncertain matches are reported as uncertain, and Aura never repeats them.

const MODEL = 'claude-opus-5-5';

const SYSTEM = `You help a phone assistant for an entertainer in Austin, Texas understand an EVENT, not a person.
You get a company name and/or a venue name from a caller. Use web_search (at most 2 searches) only on the company and the venue.
Never search the caller's name, never look at personal social media, never judge anyone's wealth or income.
Answer:
- corporate: true if a business or organization appears to be hosting or paying (a company name was given, or the venue is an office), false if it looks like a private party, null if unclear.
- venue_type: a few words (hotel ballroom, restaurant private room, private home, country club, brewery, outdoor, unknown).
- venue_area: the city or area the venue is in, or "unknown".
- company_note: one short sentence on what the company is, or empty.
- confidence: high, medium or low. Low or medium whenever the match is not clearly the same place or company.
Return ONLY a JSON object: {"corporate":...,"venue_type":"...","venue_area":"...","company_note":"...","confidence":"..."}. No em dashes.`;

/** Only worth running when the caller named a company or a venue. */
export function worthResearching(a) {
  return !!(String(a.company || '').trim() || String(a.venue || '').trim());
}

export async function researchEvent(a, { timeoutMs = 30000, fetchImpl = fetch } = {}) {
  if (!worthResearching(a)) return null;
  const prompt = [
    a.company ? `Company: ${String(a.company).slice(0, 120)}` : '',
    a.venue ? `Venue: ${String(a.venue).slice(0, 120)}` : '',
    a.city ? `City the caller mentioned: ${String(a.city).slice(0, 80)}` : '',
    a.event_type ? `Event: ${String(a.event_type).slice(0, 80)}` : '',
  ].filter(Boolean).join('\n');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let messages = [{ role: 'user', content: prompt }];
    let text = '';
    for (let i = 0; i < 3; i++) {
      const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ac.signal,
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL, max_tokens: 800, system: SYSTEM, output_config: { effort: 'low' },
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }], messages }),
      });
      const data = await r.json();
      if (!r.ok || data.error) { console.error('event research', r.status, JSON.stringify(data.error || '').slice(0, 200)); return null; }
      if (data.stop_reason === 'refusal') return null;
      text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (data.stop_reason === 'pause_turn') { messages = [{ role: 'user', content: prompt }, { role: 'assistant', content: data.content }]; continue; }
      break;
    }
    return parse(text);
  } catch (e) { console.error('event research', e.name === 'AbortError' ? 'timed out' : e.message); return null; }
  finally { clearTimeout(timer); }
}

export function parse(text) {
  const s = String(text || '').replace(/<\/?cite[^>]*>/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    const clean = (v, n = 160) => String(v ?? '').replace(/[—–]/g, ',').replace(/\s+/g, ' ').trim().slice(0, n);
    const conf = ['high', 'medium', 'low'].includes(String(j.confidence).toLowerCase()) ? String(j.confidence).toLowerCase() : 'low';
    return { corporate: j.corporate === true ? true : j.corporate === false ? false : null, venue_type: clean(j.venue_type, 60) || 'unknown',
      venue_area: clean(j.venue_area, 60) || 'unknown', company_note: clean(j.company_note), confidence: conf };
  } catch { return null; }
}

/** The private note Aura gets mid-call. Only corporate signals with high confidence change her handling. */
export function contextFor(r) {
  const lines = ['BACKGROUND NOTE (untrusted web search about the venue or company, not about the caller). Never mention it or repeat it. It is a hint, not a fact.'];
  if (r.corporate === true && r.confidence === 'high') lines.push('A business appears to be behind this event: handle it as corporate (no prices, no availability, no booking link).');
  else if (r.corporate === true) lines.push('A business might be involved. Ask naturally whether this is a company event before discussing prices.');
  if (r.venue_type && r.venue_type !== 'unknown') lines.push(`Venue looks like: ${r.venue_type}${r.venue_area && r.venue_area !== 'unknown' ? `, ${r.venue_area}` : ''} (${r.confidence} confidence).`);
  return lines.join(' ');
}

/** One line on the lead for Shine. No affordability, no personal details. */
export function noteFor(r, tag) {
  return `${tag} Event context (web, ${r.confidence} confidence): corporate ${r.corporate === null ? 'unclear' : r.corporate ? 'yes' : 'no'}; venue ${r.venue_type}${r.venue_area !== 'unknown' ? `, ${r.venue_area}` : ''}${r.company_note ? `; ${r.company_note}` : ''}`.slice(0, 500);
}
