// POST /api/push {call_id}  Wakes the phones of the business's agents when a caller starts waiting.
// GET  /api/push            Returns the public VAPID key so the app can subscribe (no config.js edit needed).
// Needs in Cloudflare Pages: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (secret, from `node scripts/gen-vapid.mjs`),
// optional VAPID_SUBJECT (mailto:you@example.com), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// The push carries no text (so no encryption is needed). The service worker shows a fixed "Incoming call" notice.
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const ready = (env) => !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function vapidHeader(env, endpoint) {
  const pub = fromB64u(env.VAPID_PUBLIC_KEY); // 65 bytes: 0x04 | x | y
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: env.VAPID_PRIVATE_KEY, ext: true };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(new TextEncoder().encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || 'mailto:admin@freecall.ng' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(head + '.' + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

async function rpc(env, name, args) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error('database ' + r.status);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

export async function onRequestGet({ env }) { return json({ enabled: ready(env), key: ready(env) ? env.VAPID_PUBLIC_KEY : null }); }

export async function onRequestPost({ request, env }) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'forbidden' }, 403);
  if (!ready(env)) return json({ sent: 0, enabled: false });
  let b; try { b = JSON.parse(await request.text()); } catch { return json({ error: 'bad request' }, 400); }
  const id = String((b && b.call_id) || '');
  if (!UUID.test(id)) return json({ error: 'bad call' }, 400);
  const rows = (await rpc(env, 'push_targets', { p_call_id: id })) || [];
  const endpoints = rows.map((r) => r.endpoint).slice(0, 50);
  const dead = []; let sent = 0;
  await Promise.all(endpoints.map(async (ep) => {
    try {
      const r = await fetch(ep, { method: 'POST', headers: { authorization: await vapidHeader(env, ep), ttl: '90', urgency: 'high', 'content-length': '0' } });
      if (r.status === 404 || r.status === 410) dead.push(ep); else if (r.ok) sent++;
    } catch { /* one bad endpoint must not stop the others */ }
  }));
  if (dead.length) { try { await rpc(env, 'push_forget', { p_endpoints: dead }); } catch { /* ignore */ } }
  return json({ sent });
}
