// QR short links on texasmentalist.com (Shine, 2026-12-15): www.texasmentalist.com/<slug> goes wherever the
// ShineBooking app says, so a printed card's QR code can be pointed somewhere new without reprinting.
//
// Stored as one versioned Blob document (docs/short-links, same store as song presets); scan counts in their
// own small document per slug (docs/short-link-scans/<slug>) so a scan never rewrites the list.
// texasmentalist-site/api/go.js asks api/show {action:"short-link-resolve"} for each visit and answers 307.

export const DEFAULT_LINKS = [
  { slug: 'card', destination: 'https://www.instagram.com/shine.mentalist/', note: 'Printed business card (Dec 2026)' },
  { slug: 'instagram', destination: 'https://www.instagram.com/shine.mentalist/', note: '' },
];

// Names the website already uses (pages, folders, Worker redirects and retired pages). A short link with one
// of these names would never be reached, so it is refused instead of silently doing nothing.
export const RESERVED = new Set([
  'about', 'services', 'reviews', 'corporate-events-austin', 'faq', 'blog', 'as-seen-on-tv', 'privacy', 'tc',
  'contact-8', 'api', 'assets', 'post', 'data', 'go', '_functions', 'robots', 'sitemap', 'favicon',
  'dallas-corporate-mentalist', 'houston-corporate-mentalist', 'san-antonio-corporate-mentalist',
  'serial-killer', 'my-video-prediction', 'my-new-prediction', 'rubiks-cube-prediction', 'coco-s-prediction',
  'colors', 'hypnotic-wheel', 'photo-of-the-day', 'movies', 'copy-url', 'down-for-maintenance', 'performance-routines',
]);

export function cleanSlug(s) {
  return String(s || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '').replace(/\s+/g, '-');
}

export function slugProblem(slug) {
  if (!slug) return 'a name is needed';
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) return 'use letters, numbers and dashes only (up to 40)';
  if (RESERVED.has(slug)) return 'already a page on the site';
  return null;
}

export function cleanDestination(u) {
  let s = String(u || '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  try {
    const url = new URL(s);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname.includes('.')) return null;
    return url.toString();
  } catch { return null; }
}

/// { links, errors }: every row checked; a bad row is reported, never saved half-right.
export function cleanLinks(list) {
  if (!Array.isArray(list)) return { links: null, errors: ['links: a list'] };
  const links = [], errors = [], seen = new Set();
  for (const raw of list.slice(0, 100)) {
    const slug = cleanSlug(raw?.slug);
    const problem = slugProblem(slug);
    if (problem) { errors.push(`${slug || '(blank)'}: ${problem}`); continue; }
    if (seen.has(slug)) { errors.push(`${slug}: used twice`); continue; }
    const destination = cleanDestination(raw?.destination);
    if (!destination) { errors.push(`${slug}: the destination is not a web address`); continue; }
    seen.add(slug);
    links.push({ slug, destination, note: String(raw?.note || '').trim().slice(0, 80) });
  }
  return { links, errors };
}

export function resolve(links, slug) {
  const s = cleanSlug(slug);
  return (links || []).find((l) => l.slug === s)?.destination || null;
}
