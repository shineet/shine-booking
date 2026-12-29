// Show files + party songs (Shine, 2026-12-02). POST JSON { action, ... }.
//
// The song flow: ShineBooking "Generate song" (style preset, lyrics by Claude or ChatGPT, optional extra
// instructions) -> song-job-create writes sing-along lyrics and
// queues a job -> the song worker on the mini makes it in Suno and reports both takes (push "<who>'s song is
// ready") -> Shine plays them in ShineBooking and taps Finalise -> the mini downloads that take, makes the
// word-timed .lrc, uploads both here and marks the job ready (push "Ready for the show") -> MindGames loads
// the show from the booking.
//
// Auth: the app sends the dashboard token as `token`. The mini's worker sends
// `Authorization: Bearer <SONG_WORKER_TOKEN>` and may only use the worker actions.
// Files never pass through this function (4.5 MB body limit): upload-token hands out a short-lived Blob
// client token and the caller PUTs straight to Blob, then saves the returned URL with show-set or
// song-job-update.

import crypto from 'node:crypto';
import { tokenValid } from '../lib/dashboard-token.js';
import { claudeText } from '../lib/claude-text.js';
import { buildPrompt, parseReply, chatGPTPrompt, parsePastedLyrics, cleanNotes, personalPrompt } from '../lib/song-lyrics.js';
import { notify } from '../lib/apns.js';
import {
  DEFAULT_PRESETS, cleanPresets, jobVoice, uploadPath, isStoreUrl, isUuid, applyWorkerUpdate,
  readDoc, writeDoc, readDocs, deleteDoc, clientUploadToken, docPaths, sunoSongId, isSunoShortLink, useOwnSong,
} from '../lib/show-store.js';
import { DEFAULT_LINKS, cleanLinks, resolve, cleanSlug } from '../lib/short-links.js';

const SB_HDR = () => ({
  apikey: process.env.SUPABASE_SECRET_KEY,
  Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
  'Content-Type': 'application/json',
});

const BOOKING_FIELDS = 'id,client_id,client_name,event_type,event_date,start_time,status,intake_answers';

function workerValid(req) {
  const want = process.env.SONG_WORKER_TOKEN;
  const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function bookingFor({ bookingId, clientId }) {
  const q = isUuid(bookingId) ? `id=eq.${bookingId}` : isUuid(clientId) ? `client_id=eq.${clientId}&order=created_at.desc&limit=1` : null;
  if (!q) return null;
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?${q}&select=${BOOKING_FIELDS}`, { headers: SB_HDR() });
  return r.ok ? (await r.json())?.[0] || null : null;
}

function whoFor(b) {
  const ia = b?.intake_answers || {};
  return String(ia.q_honoree || ia.q_bride_name || b?.client_name || '').trim();
}

async function showFor(b) {
  const doc = await readDoc(docPaths.show(b.id));
  return {
    booking_id: b.id, client_id: b.client_id, who: whoFor(b), client_name: b.client_name || '',
    event_type: b.event_type || '', event_date: b.event_date || null, start_time: b.start_time || null,
    title: '', photo_url: null, mp3_url: null, lrc_url: null, bg_url: null, updated_at: null,
    ...(doc || {}),
  };
}

async function saveShow(b, fields) {
  const cur = await showFor(b);
  const next = { ...cur, ...fields, booking_id: b.id, who: whoFor(b), updated_at: new Date().toISOString() };
  await writeDoc(docPaths.show(b.id), next);
  return next;
}

async function presets() {
  const doc = await readDoc(docPaths.presets);
  const list = cleanPresets(doc?.presets);
  if (!list) return DEFAULT_PRESETS;
  // One time (Shine 2026-12-02, "2.5 minutes to 3 minutes max"): saved styles at the old 2:30 move to 2:45.
  if (!doc.length_v2) {
    for (const p of list) if (p.length === '2:30') p.length = '2:45';
    await writeDoc(docPaths.presets, { ...doc, presets: list, length_v2: true, updated_at: new Date().toISOString() });
  }
  return list;
}

// ── QR short links (texasmentalist.com/<slug>, edited in ShineBooking > Settings > QR links) ──────────────
const LINKS_DOC = 'docs/short-links';
const SCANS = 'docs/short-link-scans/';

async function shortLinks() {
  const doc = await readDoc(LINKS_DOC);
  return Array.isArray(doc?.links) ? doc.links : DEFAULT_LINKS;
}

async function scanCounts() {
  const out = {};
  for (const d of await readDocs(SCANS)) if (d?.slug) out[d.slug] = { scans: d.scans || 0, last_scan: d.last_scan || null };
  return out;
}

async function countScan(slug) {
  const cur = await readDoc(SCANS + slug);
  await writeDoc(SCANS + slug, { slug, scans: (cur?.scans || 0) + 1, last_scan: new Date().toISOString() });
}

async function jobsFor(bookingId) {
  const jobs = await readDocs(docPaths.jobsFor(bookingId));
  return jobs.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

async function findJob(jobId) {
  if (!isUuid(jobId)) return null;
  const all = await readDocs(docPaths.allJobs);
  return all.find((j) => j.id === jobId) || null;
}

/// The song id behind a pasted or shared Suno link, following a short suno.com/s/ link's redirect.
async function resolveSunoLink(link) {
  let id = sunoSongId(link);
  if (id) return id;
  if (!isSunoShortLink(link)) return null;
  let at = String(link).trim();
  for (let hop = 0; hop < 3 && !id; hop++) {
    const r = await fetch(at, { redirect: 'manual' });
    const next = r.headers.get('location');
    if (!next) break;
    at = new URL(next, at).toString();
    id = sunoSongId(at);
  }
  return id;
}

// The lyric writer: Claude (default) or ChatGPT through the OpenAI API (Shine, 2026-12-23: "use the openAI key and
// get the lyrics made in chatgpt and get it back"). Same prompt, same JSON reply, same checks for both; `notes` is
// what Shine typed in the app's Extra instructions box.
export const WRITERS = ['claude', 'chatgpt'];
const OPENAI_MODELS = () => [process.env.OPENAI_MODEL, 'gpt-5.2', 'gpt-5.1', 'gpt-5', 'gpt-4.1'].filter(Boolean);

async function writeWithClaude(prompt) {
  if (!process.env.ANTHROPIC_KEY) throw new Error('ANTHROPIC_KEY is not set on the server.');
  let lastErr = '';
  for (const model of ['claude-opus-5-5', 'claude-opus-5']) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!r.ok) { lastErr = `${model} ${r.status} ${(await r.text()).slice(0, 200)}`; if (r.status === 404 || r.status === 400) continue; break; }
    const song = parseReply(claudeText(await r.json()));
    if (song) return song;
    lastErr = `${model}: reply was not usable lyrics`;
  }
  console.error('show song lyrics (claude) failed:', lastErr);
  throw new Error('Claude could not write the lyrics. Try again.');
}

async function writeWithChatGPT(prompt) {
  const key = process.env.OPENAI_API_KEY || process.env.OPENAI_KEY;
  if (!key) throw new Error('ChatGPT is not set up yet: OPENAI_API_KEY is missing on the booking server. Use Claude for now.');
  let lastErr = '';
  for (const model of OPENAI_MODELS()) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, max_completion_tokens: 8000, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!r.ok) {
      lastErr = `${model} ${r.status} ${(await r.text()).slice(0, 200)}`;
      // A model this account does not have (404) or will not take these settings (400): try the next one.
      if (r.status === 404 || r.status === 400) continue;
      break;
    }
    const j = await r.json();
    const song = parseReply(j?.choices?.[0]?.message?.content || '');
    if (song) return { ...song, model };
    lastErr = `${model}: reply was not usable lyrics`;
  }
  console.error('show song lyrics (chatgpt) failed:', lastErr);
  throw new Error(/ 401 /.test(lastErr) ? 'ChatGPT refused the OpenAI key on the booking server.' : / 429 /.test(lastErr)
    ? 'ChatGPT is out of credit or busy (OpenAI said 429). Try again, or use Claude.' : 'ChatGPT could not write the lyrics. Try again, or use Claude.');
}

async function writeLyrics(b, preset, { writer = 'claude', notes = '' } = {}) {
  const hasAnswers = b.intake_answers && Object.keys(b.intake_answers).length;
  if (!hasAnswers && !cleanNotes(notes)) throw new Error('No questionnaire answers on this booking yet. Type the details in Extra instructions.');
  const prompt = buildPrompt({ eventType: b.event_type, clientName: b.client_name, answers: b.intake_answers || {}, preset, notes });
  return writer === 'chatgpt' ? writeWithChatGPT(prompt) : writeWithClaude(prompt);
}

function storeHost() {
  // The store's public host is its id, lower-cased: store_Bfft9vpu8SHTIC0s -> bfft9vpu8shtic0s.public.blob...
  const id = String(process.env.BLOB_STORE_ID || '').replace(/^store_/, '').toLowerCase();
  return id ? `${id}.public.blob.vercel-storage.com` : null;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  const action = String(body.action || '');

  // Public: the website's short-link lookup (texasmentalist-site/api/go.js). Read-only, one slug at a time.
  if (action === 'short-link-resolve') {
    try {
      const slug = cleanSlug(body.slug);
      const destination = resolve(await shortLinks(), slug);
      if (!destination) { res.status(404).json({ error: 'No such link' }); return; }
      // A scan count must never hold up or break the redirect.
      await Promise.race([countScan(slug).catch((e) => console.error('short-link scan count', e.message)), new Promise((r) => setTimeout(r, 1500))]);
      res.status(200).json({ slug, destination });
    } catch (e) {
      console.error('api/show short-link-resolve', e);
      res.status(500).json({ error: 'lookup failed' });
    }
    return;
  }

  const isApp = tokenValid(body.token);
  const isWorker = !isApp && workerValid(req);
  const WORKER_ACTIONS = new Set(['song-jobs-pending', 'song-job-update', 'upload-token', 'song-presets', 'song-lyrics']);
  if (!isApp && !(isWorker && WORKER_ACTIONS.has(action))) { res.status(401).json({ error: 'Unauthorized' }); return; }

  try {
    // ── Shows ──────────────────────────────────────────────────────────────────────────────────────────
    if (action === 'show-get') {
      const b = await bookingFor(body);
      if (!b) { res.status(404).json({ error: 'Booking not found' }); return; }
      const [show, jobs] = await Promise.all([showFor(b), jobsFor(b.id)]);
      res.status(200).json({ show, jobs });
      return;
    }

    // Shows from 2 days ago to 60 days ahead, soonest first: what MindGames' "Load from booking" lists.
    if (action === 'show-list') {
      const from = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
      const to = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
      const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/bookings?event_date=gte.${from}&event_date=lte.${to}&status=neq.cancelled&select=${BOOKING_FIELDS}&order=event_date.asc&limit=60`, { headers: SB_HDR() });
      const bookings = r.ok ? await r.json() : [];
      const shows = await Promise.all(bookings.map(showFor));
      res.status(200).json({ shows });
      return;
    }

    if (action === 'show-set') {
      const b = await bookingFor(body);
      if (!b) { res.status(404).json({ error: 'Booking not found' }); return; }
      const f = body.fields || {};
      const out = {};
      for (const k of ['photo_url', 'mp3_url', 'lrc_url', 'bg_url']) {
        if (f[k] === undefined) continue;
        if (f[k] && !isStoreUrl(f[k], storeHost())) { res.status(400).json({ error: `${k} must be a link in the show store` }); return; }
        out[k] = f[k] || null;
      }
      if (f.title !== undefined) out.title = String(f.title || '').slice(0, 120);
      res.status(200).json({ show: await saveShow(b, out) });
      return;
    }

    // A short-lived token to PUT one file straight to Blob. Reply: { clientToken, pathname, uploadUrl, headers }.
    if (action === 'upload-token') {
      const kind = String(body.kind || '');
      if (isWorker && !['mp3', 'lrc'].includes(kind)) { res.status(403).json({ error: 'worker may upload mp3 and lrc only' }); return; }
      const p = uploadPath({ kind, bookingId: body.bookingId, contentType: String(body.contentType || '') });
      if (p.error) { res.status(400).json({ error: p.error }); return; }
      const clientToken = await clientUploadToken(p);
      res.status(200).json({
        clientToken, pathname: p.pathname,
        uploadUrl: `https://vercel.com/api/blob/?pathname=${encodeURIComponent(p.pathname)}`,
        headers: { authorization: `Bearer ${clientToken}`, 'x-api-version': '13', 'x-vercel-blob-access': 'public', 'x-content-type': body.contentType, 'x-add-random-suffix': '1' },
      });
      return;
    }

    // ── QR short links (app) ──────────────────────────────────────────────────────────────────────────
    if (action === 'short-links') {
      const [links, counts] = await Promise.all([shortLinks(), scanCounts()]);
      res.status(200).json({ links: links.map((l) => ({ ...l, ...(counts[l.slug] || { scans: 0, last_scan: null }) })) });
      return;
    }
    if (action === 'short-links-set') {
      const { links, errors } = cleanLinks(body.links);
      if (!links || errors.length) { res.status(400).json({ error: errors.join('; ') }); return; }
      await writeDoc(LINKS_DOC, { links, updated_at: new Date().toISOString() });
      const counts = await scanCounts();
      res.status(200).json({ links: links.map((l) => ({ ...l, ...(counts[l.slug] || { scans: 0, last_scan: null }) })) });
      return;
    }

    // ── Style presets ──────────────────────────────────────────────────────────────────────────────────
    if (action === 'song-presets') { res.status(200).json({ presets: await presets() }); return; }
    if (action === 'song-presets-set') {
      const list = cleanPresets(body.presets);
      if (!list || !list.length) { res.status(400).json({ error: 'presets: a list with at least one { name, style }' }); return; }
      await writeDoc(docPaths.presets, { presets: list, length_v2: true, updated_at: new Date().toISOString() });
      res.status(200).json({ presets: list });
      return;
    }

    // Lyrics for Aura's Song tile (the mini, 2026-12-28): Shine's own description, no booking, no job here. The mini
    // keeps the song itself. Same writers and checks as song-job-create; length defaults to 2:00.
    if (action === 'song-lyrics') {
      const details = cleanNotes(body.details);
      if (details.length < 15) { res.status(400).json({ error: 'Say a bit more about the song: who it is for and what to put in it.' }); return; }
      const all = await presets();
      const base = body.preset && typeof body.preset === 'object' ? cleanPresets([body.preset])?.[0] : all.find((p) => p.id === body.presetId) || all[0];
      if (!base) { res.status(400).json({ error: 'Pick a style' }); return; }
      const length = /^\d:\d\d$/.test(String(body.length || '')) ? body.length : '2:00';
      const preset = { ...base, length };
      const voice = jobVoice(preset);
      const writer = WRITERS.includes(body.writer) ? body.writer : 'claude';
      const prompt = personalPrompt({ details, preset: { ...preset, style: voice.style, duet: voice.duet } });
      let song;
      try { song = writer === 'chatgpt' ? await writeWithChatGPT(prompt) : await writeWithClaude(prompt); } catch (e) { res.status(502).json({ error: e.message }); return; }
      res.status(200).json({ title: song.title, lyrics: song.lyrics, style: voice.style, vocal: voice.vocal, duet: voice.duet, length, preset: preset.name, writer, writer_model: song.model || null });
      return;
    }

    // ── Song jobs (app) ────────────────────────────────────────────────────────────────────────────────
    if (action === 'song-job-create') {
      const b = await bookingFor(body);
      if (!b) { res.status(404).json({ error: 'Booking not found' }); return; }
      const all = await presets();
      const preset = body.preset && typeof body.preset === 'object'
        ? cleanPresets([body.preset])?.[0]
        : all.find((p) => p.id === body.presetId) || all[0];
      if (!preset) { res.status(400).json({ error: 'Pick a style' }); return; }
      // "Use my lyrics": Shine's own words (or a ChatGPT reply) go to Suno exactly as given; no lyric writer.
      let own = null;
      if (typeof body.lyrics === 'string' && body.lyrics.trim()) {
        own = parsePastedLyrics(body.lyrics);
        if (!own) { res.status(400).json({ error: 'Those lyrics are too short for a song. Paste the whole song.' }); return; }
      }
      const ownStyle = String(body.style || own?.style || '').trim().slice(0, 1000);
      const voice = jobVoice(ownStyle ? { ...preset, style: ownStyle } : preset);
      const writer = WRITERS.includes(body.writer) ? body.writer : 'claude';
      const notes = cleanNotes(body.notes);
      let song;
      if (own) song = { title: String(body.title || '').trim().slice(0, 80) || own.title || `${whoFor(b) || 'Party'} Song`, lyrics: own.lyrics };
      else {
        try { song = await writeLyrics(b, { ...preset, style: voice.style, duet: voice.duet }, { writer, notes }); } catch (e) { res.status(502).json({ error: e.message }); return; }
      }
      const now = new Date().toISOString();
      const job = {
        id: crypto.randomUUID(), booking_id: b.id, client_id: b.client_id, who: whoFor(b),
        title: song.title, preset: preset.name, style: voice.style, vocal: voice.vocal, duet: voice.duet, length: preset.length,
        lyrics: song.lyrics, own_lyrics: !!own, writer: own ? 'own' : writer, writer_model: song.model || null, notes: own ? null : (notes || null), status: 'queued', takes: [], chosen_take: null, mp3_url: null, lrc_url: null,
        error: null, note: null, created_at: now, updated_at: now,
      };
      await writeDoc(docPaths.job(b.id, job.id), job);
      res.status(200).json({ job });
      return;
    }

    // "Write in ChatGPT": the same details and rules as the lyric writer, as a prompt the app opens ChatGPT with.
    if (action === 'song-chatgpt-prompt') {
      const b = await bookingFor(body);
      if (!b) { res.status(404).json({ error: 'Booking not found' }); return; }
      const all = await presets();
      const preset = all.find((p) => p.id === body.presetId) || all[0];
      const voice = preset ? jobVoice(preset) : null;
      const prompt = chatGPTPrompt({ eventType: b.event_type, clientName: b.client_name, answers: b.intake_answers,
        preset: preset ? { ...preset, style: voice.style, duet: voice.duet } : null, notes: body.notes });
      res.status(200).json({ prompt });
      return;
    }

    // Remove a song from the booking's list (Shine, 2026-12-02: "lot of songs there can be confusing"). Not while
    // the mini is working on it. If it is the song on the booking for MindGames, that comes off the booking too.
    if (action === 'song-job-delete') {
      const job = await findJob(body.job);
      if (!job) { res.status(404).json({ error: 'Song job not found' }); return; }
      if (['making', 'finalising'].includes(job.status)) { res.status(409).json({ error: 'The mini is working on this song. Remove it when it is done.' }); return; }
      const b = await bookingFor({ bookingId: job.booking_id });
      let show = null;
      if (b && job.mp3_url) {
        const cur = await readDoc(docPaths.show(b.id));
        if (cur && cur.mp3_url === job.mp3_url) show = await saveShow(b, { mp3_url: null, lrc_url: null, title: '' });
      }
      await deleteDoc(docPaths.job(job.booking_id, job.id), [job.mp3_url, job.lrc_url].filter((u) => isStoreUrl(u, storeHost())));
      res.status(200).json({ ok: true, show });
      return;
    }

    if (action === 'song-job-finalise') {
      const job = await findJob(body.job);
      if (!job) { res.status(404).json({ error: 'Song job not found' }); return; }
      const take = (job.takes || []).find((t) => t.id === body.take);
      if (!take) { res.status(400).json({ error: 'Pick one of the takes' }); return; }
      if (!['takes_ready', 'ready', 'failed'].includes(job.status)) { res.status(409).json({ error: `The song is ${job.status}; wait for the takes.` }); return; }
      const next = { ...job, status: 'finalising', chosen_take: take.id, error: null, updated_at: new Date().toISOString() };
      await writeDoc(docPaths.job(job.booking_id, job.id), next);
      res.status(200).json({ job: next });
      return;
    }

    if (action === 'song-job-retry') {
      const job = await findJob(body.job);
      if (!job) { res.status(404).json({ error: 'Song job not found' }); return; }
      if (job.status !== 'failed') { res.status(409).json({ error: `The song is ${job.status}, not failed.` }); return; }
      const next = { ...job, status: job.chosen_take ? 'finalising' : 'queued', error: null, updated_at: new Date().toISOString() };
      await writeDoc(docPaths.job(job.booking_id, job.id), next);
      res.status(200).json({ job: next });
      return;
    }

    // Shine finished the song in Suno himself: finalise THAT song. From the song card (job) or the share sheet
    // (bookingId: the booking's newest song).
    if (action === 'song-job-use-link') {
      let job = body.job ? await findJob(body.job) : null;
      if (!job && isUuid(body.bookingId)) job = (await jobsFor(body.bookingId))[0] || null;
      if (!job) { res.status(404).json({ error: body.job ? 'Song job not found' : 'Generate a song for this show first, then share your Suno version to it.' }); return; }
      if (['queued', 'making'].includes(job.status)) { res.status(409).json({ error: 'The mini is still making this song. Try again when the takes are in.' }); return; }
      const id = await resolveSunoLink(body.url);
      if (!id) { res.status(400).json({ error: 'That is not a Suno song link. In Suno: Share, then Copy link.' }); return; }
      const next = useOwnSong(job, id);
      await writeDoc(docPaths.job(job.booking_id, job.id), next);
      res.status(200).json({ job: next });
      return;
    }

    // ── Song jobs (worker on the mini) ─────────────────────────────────────────────────────────────────
    if (action === 'song-jobs-pending') {
      const all = await readDocs(docPaths.allJobs);
      const jobs = all.filter((j) => j.status === 'queued' || j.status === 'finalising')
        .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
      res.status(200).json({ jobs });
      return;
    }

    if (action === 'song-job-update') {
      const job = await findJob(body.job);
      if (!job) { res.status(404).json({ error: 'Song job not found' }); return; }
      const r = applyWorkerUpdate(job, body.fields, storeHost());
      if (r.error) { res.status(400).json({ error: r.error }); return; }
      const next = r.job;
      await writeDoc(docPaths.job(job.booking_id, job.id), next);
      if (next.status !== job.status) {
        const who = next.who || 'The party';
        if (next.status === 'takes_ready') {
          await notify({ title: `${who}'s song is ready`, body: `${(next.takes || []).length} takes of "${next.title}" to listen to. Pick one to finalise.`, data: { bookingId: next.booking_id, clientId: next.client_id, songJob: next.id } });
        } else if (next.status === 'ready') {
          const b = await bookingFor({ bookingId: next.booking_id });
          if (b) await saveShow(b, { mp3_url: next.mp3_url, lrc_url: next.lrc_url, title: next.title });
          await notify({ title: 'Ready for the show', body: `"${next.title}" for ${who} is on the booking, with karaoke lyrics.`, data: { bookingId: next.booking_id, clientId: next.client_id, songJob: next.id } });
        } else if (next.status === 'failed') {
          await notify({ title: `${who}'s song hit a problem`, body: String(next.error || 'The song worker stopped.').slice(0, 150), data: { bookingId: next.booking_id, clientId: next.client_id, songJob: next.id } });
        }
      }
      res.status(200).json({ job: next });
      return;
    }

    res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    console.error('api/show', action, e);
    res.status(500).json({ error: 'Server error: ' + e.message });
  }
}
