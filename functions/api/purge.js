// POST /api/purge  Deletes recordings older than each business's plan retention. Run daily by .github/workflows/keepalive.yml.
// Needs in Cloudflare Pages: CRON_SECRET (any long random text), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const eq = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const hdr = (env) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' });

export async function onRequestPost({ request, env }) {
  if (!env.CRON_SECRET || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'not configured' }, 503);
  const got = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!eq(got, env.CRON_SECRET)) return json({ error: 'forbidden' }, 403);
  let removed = 0;
  for (let round = 0; round < 5; round++) { // up to 1000 recordings per run
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/expired_recordings`, { method: 'POST', headers: hdr(env), body: JSON.stringify({ p_limit: 200 }) });
    if (!r.ok) return json({ error: 'database ' + r.status, removed }, 502);
    const rows = await r.json();
    if (!rows.length) break;
    // Delete the real files through the Storage API (deleting rows in SQL would leave the files behind).
    const d = await fetch(`${env.SUPABASE_URL}/storage/v1/object/recordings`, { method: 'DELETE', headers: hdr(env), body: JSON.stringify({ prefixes: rows.map((x) => x.path) }) });
    if (!d.ok) return json({ error: 'storage ' + d.status, removed }, 502);
    const c = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/clear_recordings`, { method: 'POST', headers: hdr(env), body: JSON.stringify({ p_ids: rows.map((x) => x.call_id) }) });
    if (!c.ok) return json({ error: 'database ' + c.status, removed }, 502);
    removed += rows.length;
  }
  // Also move expired Bachs-paid plans back to Free.
  let expired = 0;
  try {
    const e = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/expire_plans`, { method: 'POST', headers: hdr(env), body: '{}' });
    if (e.ok) expired = await e.json();
  } catch { /* try again tomorrow */ }
  return json({ removed, expired });
}
