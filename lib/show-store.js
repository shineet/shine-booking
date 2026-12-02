// Show files and party-song jobs in Vercel Blob (Shine, 2026-12-02: "go with vercel blob").
//
// Everything a show needs hangs off its booking: the client photo, the song MP3, its word-timed .lrc and the
// background. Song jobs move a party song from lyrics to "ready for the show" (api/show.js has the flow).
// Store: "shine-show-media" (public, iad1), connected to the shine-booking project (BLOB_READ_WRITE_TOKEN).
//
// Why documents are versioned instead of overwritten: a public blob URL is CDN-cached, so an overwritten
// JSON can read stale for up to a minute, long enough for the mini to pick the same job twice. Each write is
// a NEW file (docs/<kind>/<key>/<time>-<rand>.json); reads take the newest from list(), which is never
// cached; the older versions are then deleted. Every uploaded media file also gets a random suffix, so a
// replaced song can never come back from a phone's cache.

import crypto from 'node:crypto';

// ── Pure helpers (tested in test/show/show.test.mjs) ─────────────────────────────────────────────────────

export const JOB_STATUSES = ['queued', 'making', 'takes_ready', 'finalising', 'ready', 'failed'];

// Every style ends in the same karaoke wording (Shine, 2026-12-02): the room sings off their phones, so the
// melody stays simple and every word clear. Each preset's own genre words come first.
export const KARAOKE = 'karaoke sing-along, simple catchy melody, slow clear vocals so every word is easy to follow, steady beat, big group chorus';
export const DUET = 'duet, female lead vocal with male vocal on some lines, whole group singing the chorus';
const k = (genre) => `${genre}, ${KARAOKE}`;

export const DEFAULT_PRESETS = [
  { id: 'party-pop', name: 'Party pop', style: k('upbeat dance pop, 124 bpm, bright synths, hand claps, party anthem'), vocal: 'female', length: '2:45' },
  { id: 'duet-singalong', name: 'Duet sing-along', style: `${DUET}, upbeat pop, warm and fun, ${KARAOKE}`, vocal: 'duet', length: '2:45' },
  { id: 'bollywood-romantic', name: 'Bollywood romantic', style: k('Bollywood romantic, lush strings, tabla and dholak, soft piano, melodic, warm, cinematic Hindi film song feel'), vocal: 'male', length: '2:45' },
  { id: 'bollywood-dance', name: 'Bollywood dance', style: k('Bollywood dance, bhangra beat, dhol, energetic, festive wedding sangeet, catchy hook'), vocal: 'female', length: '2:45' },
  { id: 'hip-hop', name: 'Hip hop', style: k('hip hop, 92 bpm, boom bap drums, deep bass, confident rap verses, sung catchy hook'), vocal: 'male', length: '2:45' },
  { id: 'pop-punk', name: 'Pop-punk anthem', style: k('upbeat pop-punk party anthem, fast drums, crunchy guitars, gang vocals on the chorus'), vocal: 'female', length: '2:45' },
  { id: 'country', name: 'Country singalong', style: k('modern country, acoustic guitar, foot-stomping beat, fiddle, warm singalong chorus'), vocal: 'male', length: '2:45' },
  { id: '80s-rock', name: '80s rock', style: k('80s arena rock, big drums, synth pads, soaring guitar solo, stadium chorus'), vocal: 'male', length: '2:45' },
];

/// What a job sends the worker: a duet goes out as vocal "any" (Suno's Vocal Gender left unset) with the duet
/// words leading the style; every style carries the karaoke wording.
export function jobVoice(preset) {
  let style = String(preset.style || '');
  if (!style.includes('karaoke sing-along')) style = `${style}, ${KARAOKE}`;
  if (preset.vocal === 'duet') {
    if (!style.toLowerCase().startsWith('duet')) style = `${DUET}, ${style}`;
    return { vocal: 'any', style: style.slice(0, 1000), duet: true };
  }
  return { vocal: preset.vocal, style: style.slice(0, 1000), duet: false };
}

export function lengthSeconds(mss) {
  const m = /^(\d+):(\d\d)$/.exec(String(mss || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

export function cleanPresets(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set();
  for (const p of list.slice(0, 40)) {
    const name = String(p?.name || '').trim().slice(0, 40);
    const style = String(p?.style || '').trim().slice(0, 1000);
    if (!name || !style) continue;
    let id = String(p?.id || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
      || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    while (seen.has(id)) id += '-2';
    seen.add(id);
    const vocal = ['female', 'male', 'duet', 'any'].includes(p?.vocal) ? p.vocal : 'any';
    // Shine 2026-12-02: "around 2.5 minutes to 3 minutes max". Over 3:00 is held to 3:00.
    let length = /^\d:\d\d$/.test(String(p?.length || '')) ? p.length : '2:45';
    if (lengthSeconds(length) > 180) length = '3:00';
    out.push({ id, name, style, vocal, length });
  }
  return out;
}

// What a file of each kind is called and what it may be. `booking` is required for show files.
export const UPLOAD_KINDS = {
  photo:          { dir: 'show',  base: 'photo',      types: ['image/jpeg', 'image/png', 'image/heic', 'image/webp'], max: 25e6 },
  background:     { dir: 'show',  base: 'background', types: ['image/jpeg', 'image/png', 'image/webp'], max: 25e6 },
  mp3:            { dir: 'show',  base: 'song',       types: ['audio/mpeg', 'audio/mp3'], max: 60e6 },
  lrc:            { dir: 'show',  base: 'song',       types: ['text/plain', 'application/octet-stream'], max: 2e6 },
  'magic-music':  { dir: 'media', base: 'magic-music',  types: ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav'], max: 60e6 },
  'review-music': { dir: 'media', base: 'review-music', types: ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav'], max: 60e6 },
};

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'text/plain': 'lrc', 'application/octet-stream': 'lrc' };

export const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));

/// The pathname an upload of `kind` goes to, or an error string.
export function uploadPath({ kind, bookingId, contentType }) {
  const k = UPLOAD_KINDS[kind];
  if (!k) return { error: `unknown kind ${kind}` };
  if (!k.types.includes(contentType)) return { error: `${kind} must be one of ${k.types.join(', ')}` };
  if (k.dir === 'show' && !isUuid(bookingId)) return { error: 'bookingId required' };
  const ext = kind === 'lrc' ? 'lrc' : EXT[contentType];
  return { pathname: k.dir === 'show' ? `shows/${bookingId}/${k.base}.${ext}` : `media/${k.base}.${ext}`, max: k.max, types: k.types };
}

/// Only links to OUR store may be saved on a show (a paste of any URL would otherwise reach every phone).
export function isStoreUrl(u, storeHost) {
  try {
    const url = new URL(String(u));
    return url.protocol === 'https:' && (storeHost ? url.host === storeHost : /\.public\.blob\.vercel-storage\.com$/.test(url.host));
  } catch { return false; }
}

/// The newest version among list() results for one document prefix.
export function newest(blobs) {
  return [...(blobs || [])].sort((a, b) => (a.pathname < b.pathname ? 1 : -1))[0] || null;
}

export function versionName(prefix) {
  return `${prefix}/${String(Date.now()).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.json`;
}

/// What the mini may change on a job, checked. Returns { job } or { error }.
export function applyWorkerUpdate(job, fields, storeHost) {
  const f = fields || {};
  const next = { ...job };
  if (f.status !== undefined) {
    if (!JOB_STATUSES.includes(f.status)) return { error: `bad status ${f.status}` };
    next.status = f.status;
  }
  if (f.takes !== undefined) {
    if (!Array.isArray(f.takes) || f.takes.length > 6) return { error: 'takes must be a list of up to 6' };
    next.takes = f.takes.map((t, i) => ({
      id: String(t?.id || `take${i + 1}`).slice(0, 80),
      url: String(t?.url || '').slice(0, 300),
      audio_url: String(t?.audio_url || '').slice(0, 500),
      image_url: String(t?.image_url || '').slice(0, 500),
      duration: Number(t?.duration) || null,
      ...(t?.from_link ? { from_link: true } : {}),
    }));
  }
  for (const k of ['mp3_url', 'lrc_url']) {
    if (f[k] !== undefined) {
      if (f[k] && !isStoreUrl(f[k], storeHost)) return { error: `${k} must be a link in the show store` };
      next[k] = f[k] || null;
    }
  }
  // Shine's own Suno version may have new words: the mini sends the lyrics it timed the karaoke against.
  if (f.lyrics !== undefined) {
    const l = String(f.lyrics || '').trim();
    if (!l) return { error: 'lyrics cannot be empty' };
    next.lyrics = l.slice(0, 8000);
  }
  if (f.error !== undefined) next.error = f.error ? String(f.error).slice(0, 500) : null;
  if (f.note !== undefined) next.note = f.note ? String(f.note).slice(0, 200) : null;
  if (next.status === 'takes_ready' && !(next.takes || []).length) return { error: 'takes_ready needs takes' };
  if (next.status === 'ready' && (!next.mp3_url || !next.lrc_url)) return { error: 'ready needs mp3_url and lrc_url' };
  if (next.status !== 'failed' && f.status) next.error = f.error ? next.error : null;
  next.updated_at = new Date().toISOString();
  return { job: next };
}

// ── Blob I/O ─────────────────────────────────────────────────────────────────────────────────────────────

let blobMod = null;
async function blob() { return (blobMod ||= await import('@vercel/blob')); }

export async function readDoc(prefix) {
  const { list } = await blob();
  const { blobs } = await list({ prefix: prefix + '/' });
  const top = newest(blobs);
  if (!top) return null;
  const r = await fetch(top.url, { cache: 'no-store' });
  return r.ok ? r.json() : null;
}

export async function writeDoc(prefix, obj) {
  const { put, list, del } = await blob();
  const res = await put(versionName(prefix), JSON.stringify(obj), { access: 'public', contentType: 'application/json', addRandomSuffix: false });
  try {
    const { blobs } = await list({ prefix: prefix + '/' });
    const old = blobs.filter((b) => b.pathname !== res.pathname && b.pathname < res.pathname).map((b) => b.url);
    if (old.length) await del(old);
  } catch (e) { console.error('show-store: prune failed', e.message); }
  return obj;
}

/// Removes a document (every version) and any files listed, e.g. a removed song's MP3 and lyrics.
export async function deleteDoc(prefix, files = []) {
  const { list, del } = await blob();
  const { blobs } = await list({ prefix: prefix + '/' });
  const urls = [...blobs.map((b) => b.url), ...files.filter(Boolean)];
  if (urls.length) await del(urls);
}

/// Every document under a prefix family (e.g. all song jobs), newest version of each.
export async function readDocs(familyPrefix) {
  const { list } = await blob();
  const byKey = new Map();
  let cursor;
  do {
    const page = await list({ prefix: familyPrefix, cursor, limit: 1000 });
    for (const b of page.blobs) {
      const key = b.pathname.slice(0, b.pathname.lastIndexOf('/'));
      const cur = byKey.get(key);
      if (!cur || cur.pathname < b.pathname) byKey.set(key, b);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  const docs = await Promise.all([...byKey.values()].map(async (b) => {
    const r = await fetch(b.url, { cache: 'no-store' });
    return r.ok ? r.json() : null;
  }));
  return docs.filter(Boolean);
}

export async function clientUploadToken({ pathname, types, max }) {
  const { generateClientTokenFromReadWriteToken } = await import('@vercel/blob/client');
  return generateClientTokenFromReadWriteToken({
    pathname, allowedContentTypes: types, maximumSizeInBytes: max, addRandomSuffix: true,
    validUntil: Date.now() + 15 * 60 * 1000,
  });
}

/// A Suno song id from a link Shine pasted or shared: suno.com/song/<id> directly, or null (short /s/ links are
/// resolved by the caller, which can follow the redirect).
export function sunoSongId(u) {
  try {
    const url = new URL(String(u).trim());
    if (!/(^|\.)suno\.(com|ai)$/.test(url.hostname)) return null;
    const m = url.pathname.match(/\/song\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return m ? m[1].toLowerCase() : null;
  } catch { return null; }
}
export const isSunoShortLink = (u) => { try { const x = new URL(String(u).trim()); return /(^|\.)suno\.com$/.test(x.hostname) && /^\/s\/[A-Za-z0-9]+$/.test(x.pathname); } catch { return false; } };

/// Shine made his own version in Suno and wants THAT one: it joins the takes as chosen, marked from_link so the
/// mini takes the lyrics from that Suno song (he may have changed the words there), and goes to finalising.
export function useOwnSong(job, songId, now = new Date().toISOString()) {
  const url = `https://suno.com/song/${songId}`;
  const takes = (job.takes || []).filter((t) => t.id !== songId);
  takes.push({ id: songId, url, audio_url: '', image_url: '', duration: null, from_link: true });
  return { ...job, takes: takes.slice(-6), chosen_take: songId, status: 'finalising', error: null, mp3_url: job.status === 'ready' ? job.mp3_url : null, updated_at: now };
}

export const docPaths = {
  show: (bookingId) => `docs/show/${bookingId}`,
  job: (bookingId, jobId) => `docs/job/${bookingId}__${jobId}`,
  jobsFor: (bookingId) => `docs/job/${bookingId}__`,
  allJobs: 'docs/job/',
  presets: 'docs/presets',
};
