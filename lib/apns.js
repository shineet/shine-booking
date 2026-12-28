// APNs push sender. A lib/ helper (NOT an api/ function) so it doesn't count
// against the 12-function Vercel Hobby cap -- reply.js and email-reply.js import
// notifyNewReply() and call it when a draft is held for review.
//
// Token-based auth (.p8 key): we sign a short-lived ES256 JWT with the APNs key
// and talk to APNs over HTTP/2 (APNs rejects HTTP/1.1, so this uses node:http2,
// not fetch). Everything no-ops quietly if the APNS_* env vars aren't set, so
// the webhooks keep working before push is configured.

import http2 from 'node:http2';
import crypto from 'node:crypto';

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

const SB = () => ({
  apikey: process.env.SUPABASE_SECRET_KEY,
  Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
});

function configured() {
  return !!(process.env.APNS_KEY && process.env.APNS_KEY_ID && process.env.APNS_TEAM_ID && process.env.APNS_BUNDLE_ID);
}

// APNs provider JWT, cached ~50 min (Apple rejects tokens older than 60 min and
// throttles minting a new one more than once every ~20 min).
let _jwt = null, _jwtAt = 0;
function providerToken() {
  const now = Math.floor(Date.now() / 1000);
  if (_jwt && now - _jwtAt < 3000) return _jwt;
  let key = process.env.APNS_KEY || '';
  if (key.includes('\\n')) key = key.replace(/\\n/g, '\n'); // env vars often store the PEM with escaped newlines
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: process.env.APNS_KEY_ID }));
  const payload = b64url(JSON.stringify({ iss: process.env.APNS_TEAM_ID, iat: now }));
  const signer = crypto.createSign('SHA256');
  signer.update(`${header}.${payload}`);
  const sig = signer.sign({ key, dsaEncoding: 'ieee-p1363' }); // raw r||s, the JOSE form APNs needs
  _jwt = `${header}.${payload}.${b64url(sig)}`;
  _jwtAt = now;
  return _jwt;
}

const HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};

function defaultEnv() {
  return process.env.APNS_ENV === 'production' ? 'production' : 'sandbox';
}

function sendOne(deviceToken, notification, host) {
  return new Promise((resolve) => {
    let client;
    try { client = http2.connect(host); }
    catch (e) { resolve({ ok: false, error: e.message, token: deviceToken }); return; }
    client.on('error', (e) => resolve({ ok: false, error: e.message, token: deviceToken }));

    const body = JSON.stringify(notification);
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${deviceToken}`,
      authorization: `bearer ${providerToken()}`,
      'apns-topic': process.env.APNS_BUNDLE_ID,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'content-type': 'application/json',
    });
    let status = 0, data = '';
    req.on('response', (h) => { status = h[':status']; });
    req.setEncoding('utf8');
    req.on('data', (d) => { data += d; });
    req.on('end', () => { client.close(); resolve({ ok: status === 200, status, data, token: deviceToken }); });
    req.on('error', (e) => { client.close(); resolve({ ok: false, error: e.message, token: deviceToken }); });
    req.write(body);
    req.end();
  });
}

async function deviceTokens() {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/device_tokens?select=token,environment`, { headers: SB() });
  const rows = await r.json();
  return Array.isArray(rows) ? rows.filter((x) => x.token) : [];
}

/// Send to one device, trying the other APNs environment if the first refuses.
///
/// Which environment a token belongs to is a property of the BUILD it came
/// from -- a debug build run from Xcode is sandbox, TestFlight and the App
/// Store are production -- and the server cannot know which one a given phone
/// is running. It used to send everything to a single host named by APNS_ENV,
/// so the moment Shine moved between an Xcode build and a TestFlight one,
/// Apple answered BadDeviceToken, the code took that as a dead device, deleted
/// the row, and every notification stopped. Silently: pushes are best effort
/// and never surface an error.
///
/// So a rejection is treated as "wrong door" before it is treated as "dead
/// phone", and the environment that worked is written back so the next send
/// goes straight there.
async function sendWithFallback(row, payload) {
  const first = HOSTS[row.environment] ? row.environment : defaultEnv();
  const second = first === 'production' ? 'sandbox' : 'production';

  let res = await sendOne(row.token, payload, HOSTS[first]);
  if (res.ok) return { ...res, env: first, changed: false };

  const wrongDoor = res.status === 400 && /BadDeviceToken/.test(res.data || '');
  if (!wrongDoor) return { ...res, env: first, changed: false };

  res = await sendOne(row.token, payload, HOSTS[second]);
  return { ...res, env: second, changed: res.ok };
}

// Fire a push to every registered device. Best-effort: never throws (a webhook
// must not fail because a push didn't go out), and prunes tokens Apple reports dead.
let lastResults = [];
/** What Apple answered for the last push, per device (no tokens): for /api/aura push_test. */
export const lastPushResults = () => lastResults;
export async function notify({ title, body, badge, data } = {}) {
  lastResults = [];
  try {
    if (!configured()) return;
    const tokens = await deviceTokens();
    if (!tokens.length) return;
    // `data` rides alongside `aps` as custom keys, e.g. { clientId } so a tap on
    // a new-lead push can open that lead in the app.
    const payload = { aps: { alert: { title, body }, sound: 'default', ...(badge != null ? { badge } : {}) }, ...(data || {}) };
    const results = await Promise.all(tokens.map((row) => sendWithFallback(row, payload)));
    lastResults = results.map((r) => ({ ok: !!r.ok, status: r.status, env: r.env, why: String(r.error || r.data || '').slice(0, 120) }));
    for (const res of results) {
      if (res.changed) {
        // Remember the door that opened, so the next push does not knock twice.
        fetch(`${process.env.SUPABASE_URL}/rest/v1/device_tokens?token=eq.${res.token}`,
              { method: 'PATCH', headers: { ...SB(), 'Content-Type': 'application/json' },
                body: JSON.stringify({ environment: res.env }) }).catch(() => {});
        continue;
      }
      if (res.ok) continue;
      // Only now is it really gone: BOTH environments refused it, or Apple
      // said the app was removed.
      const dead = res.status === 410 || (res.data && /BadDeviceToken|Unregistered/.test(res.data));
      if (dead) {
        console.error('APNs: pruning a token both environments rejected', res.status, res.data);
        fetch(`${process.env.SUPABASE_URL}/rest/v1/device_tokens?token=eq.${res.token}`,
              { method: 'DELETE', headers: SB() }).catch(() => {});
      } else {
        console.error('APNs send failed:', res.status, res.error || res.data);
      }
    }
  } catch (e) {
    console.error('APNs notify failed:', e.message);
  }
}

// Convenience wrapper for the review-queue case.
export async function notifyNewReply({ clientName, channel, badge } = {}) {
  const ch = channel === 'email' ? 'email' : 'text';
  await notify({
    title: 'Reply waiting for review',
    body: `${clientName || 'A client'} sent a ${ch} — a draft is ready to send.`,
    badge,
  });
}

// A brand-new lead, from any of the three ways one can arrive.
//
// Separate from notifyNewReply for a reason that was actually wrong on the
// phone: a lead auto-created from an email fired the REPLY wrapper, so a push
// about somebody who had never written before said "Reply waiting for review --
// a draft is ready to send." Two different events should not borrow one
// sentence.
//
// No badge. Nothing on the server tracks a lead count and nothing in the app
// clears an icon badge (ContentView's .badge is a TAB badge, inside the app), so
// a number set here would only ever climb. A badge wants a count the app can
// bring back down; until that exists, the banner is the honest signal.
export async function notifyNewLead({ clientName, source, clientId } = {}) {
  // Marketplace leads (GigSalad, The Bash, Thumbtack, Bark) are added by Aura or the Desk, not people who came to
  // Shine directly (2026-12-16), so the push says where Aura found them.
  const MARKET = { GigSalad: 'GigSalad', TheBash: 'The Bash', Thumbtack: 'Thumbtack', Bark: 'Bark' };
  const market = MARKET[source];
  const where = source === 'website' ? 'from the website form'
              : source === 'email'   ? 'by email'
              : source === 'text'    ? 'by text'
              : source === 'phone'   ? 'by phone'
              : '';
  await notify({
    title: market ? `New ${market} lead, added by Aura` : 'New lead',
    body: market ? `${clientName || 'Someone'} is in your Marketplace leads. Open Leads to reply.`
                 : `${clientName || 'Someone'} got in touch${where ? ' ' + where : ''}. Open Leads to reply.`,
    // Tapping the push opens this lead in the app (PushManager.openLeadId).
    data: clientId ? { clientId } : undefined,
  });
}
