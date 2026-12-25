// Research the caller while Aura is still talking to them (2026-12-24, Shine: "is there a way she can do the
// research the lead that we built in to the booking app while the call is happening and she has the details by the
// time she gets in to talking about the pricing?").
//
// Same idea as the app's lead research (api/pending-replies.js action=research), cut down for a live call: one
// Claude pass with up to 3 web searches, about 15 to 30 seconds, judging private vs corporate and how much they can
// afford. The result goes into the live call as background for Aura (never spoken as "I looked you up") and into the
// lead's notes for Shine.

const MODEL = 'claude-opus-5-5';

const SYSTEM = `You research a phone caller for Shine Thankappan ("Shine the Mentalist"), a corporate mentalist and magician in Austin, Texas, while his assistant is still on the call with them. Use web_search (a few targeted searches at most) to find the caller and, if given, their company or venue. Then judge:
- kind: "private" (a person paying for a birthday, bachelorette or bachelor party, a house party) or "corporate" (a company pays, or the caller is a planner for a company, or the "party" is really a company event) or "unclear".
- affordability: HIGH, MEDIUM, LOW or UNKNOWN, from concrete signals only: their job or business, an upscale venue or neighborhood (Westlake, Tarrytown, Barton Creek, Lakeway, Steiner Ranch, country clubs, hotels), guest count, how they described the event.
- lead_with: "signature" (the $1,500 package with a custom finale) when affordability is HIGH or there are real signs they want something special, otherwise "deluxe" (the $1,000 show).
Only use a match you are confident is THIS person (name plus city, company or other detail). A common name with no clear match is UNKNOWN, not a guess. Never include anything sensitive (health, family problems, money troubles, addresses) and never speculate.
Return ONLY a JSON object, no prose: {"kind":"...","affordability":"...","lead_with":"...","facts":"one or two short sentences of what you found, or what you could not find","cautions":"anything Shine's assistant should be careful about, or empty"}
No em dashes anywhere.`;

export async function researchCaller(lead, { timeoutMs = 45000 } = {}) {
  const prompt = [
    `Caller name: ${lead.name || '(unknown)'}`,
    `Phone: ${lead.phone || '(unknown)'}`,
    lead.email ? `Email: ${lead.email}` : '',
    lead.company ? `Company: ${lead.company}` : '',
    `Event: ${lead.event_type || '(not said yet)'}`,
    lead.city ? `City or venue: ${lead.city}` : '',
    lead.guests ? `Guests: ${lead.guests}` : '',
    lead.notes ? `What they said: ${lead.notes}` : '',
  ].filter(Boolean).join('\n');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let messages = [{ role: 'user', content: prompt }];
    let text = '';
    for (let i = 0; i < 3; i++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ac.signal,
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL, max_tokens: 1200, system: SYSTEM, output_config: { effort: 'low' },
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }], messages }),
      });
      const data = await r.json();
      if (!r.ok || data.error) { console.error('caller research', r.status, JSON.stringify(data.error || '').slice(0, 200)); return null; }
      if (data.stop_reason === 'refusal') return null;
      text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (data.stop_reason === 'pause_turn') { messages = [{ role: 'user', content: prompt }, { role: 'assistant', content: data.content }]; continue; }
      break;
    }
    return parse(text);
  } catch (e) { console.error('caller research', e.name === 'AbortError' ? 'timed out' : e.message); return null; }
  finally { clearTimeout(timer); }
}

export function parse(text) {
  const s = String(text || '').replace(/<\/?cite[^>]*>/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    const pick = (v, ok, d) => (ok.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : d);
    const clean = (v) => String(v || '').replace(/[—–]/g, ',').replace(/\s+/g, ' ').trim().slice(0, 300);
    return {
      kind: pick(j.kind, ['private', 'corporate', 'unclear'], 'unclear'),
      affordability: pick(j.affordability, ['high', 'medium', 'low', 'unknown'], 'unknown').toUpperCase(),
      lead_with: pick(j.lead_with, ['signature', 'deluxe'], 'deluxe'),
      facts: clean(j.facts), cautions: clean(j.cautions),
    };
  } catch { return null; }
}

/** The note Aura gets in the middle of the call. */
export function contextFor(r) {
  const lines = [
    'BACKGROUND ON THIS CALLER, just in from a quick search. Use it only to judge how to pitch. NEVER mention it, never hint that anyone looked them up, never repeat any detail from it.',
    r.kind === 'corporate' ? 'It looks like a CORPORATE event (a company is involved): treat it as corporate. No prices, no date answers, no booking link.' : '',
    r.kind === 'private' && r.affordability === 'HIGH' ? 'Looks private and well able to afford it: lead with Signature, then mention Premium.' : '',
    r.kind === 'private' && r.affordability !== 'HIGH' ? `Looks private. Affordability: ${r.affordability}. The search does not change the pitch: choose the package from what you have heard on the call.` : '',
    r.kind === 'unclear' ? `Could not tell private from corporate. Affordability: ${r.affordability}. Go by what they tell you.` : '',
    r.facts ? `Found: ${r.facts}` : '',
    r.cautions ? `Careful: ${r.cautions}` : '',
  ];
  return lines.filter(Boolean).join(' ');
}

/** One line for the lead's notes. */
export function noteFor(r, tag) {
  return `${tag} Research (during the call): ${r.kind}, affordability ${r.affordability}, lead with ${r.lead_with}. ${r.facts}${r.cautions ? ` Careful: ${r.cautions}` : ''}`.slice(0, 700);
}
