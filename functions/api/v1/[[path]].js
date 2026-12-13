// Public API: /api/v1/*   Auth: Authorization: Bearer fck_...  (create keys in /workspace, API tab)
// GET  /api/v1/calls?limit=50&since=ISO     GET /api/v1/messages     GET /api/v1/customers     GET /api/v1/usage
// POST /api/v1/followups  {customer_id, text, due_at?}
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (already used by your other functions). Recordings and voice files are never exposed.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hits = new Map(); // best-effort limiter per key: 60 requests a minute per Cloudflare isolate

const hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const rest = (env, path, init = {}) => fetch(env.SUPABASE_URL + '/rest/v1/' + path, { ...init, headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json', ...(init.headers || {}) } });

export async function onRequest({ request, env, params, waitUntil }) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return out({ error: 'API not configured' }, 503);
  const m = /^Bearer (fck_[0-9a-f]{48})$/.exec(request.headers.get('authorization') || '');
  if (!m) return out({ error: 'Missing or invalid API key. Send Authorization: Bearer fck_...' }, 401);
  const h = await hex(m[1]);
  const kr = await rest(env, 'api_keys?select=id,business_id&revoked=eq.false&key_hash=eq.' + h);
  const key = kr.ok ? (await kr.json())[0] : null;
  if (!key) return out({ error: 'Invalid or revoked API key' }, 401);
  const now = Date.now(), w = (hits.get(key.id) || []).filter((t) => now - t < 60000);
  if (w.length >= 60) return out({ error: 'Rate limit: 60 requests a minute' }, 429);
  w.push(now); hits.set(key.id, w);
  if (waitUntil) waitUntil(rest(env, 'api_keys?id=eq.' + key.id, { method: 'PATCH', body: JSON.stringify({ last_used_at: new Date().toISOString() }) }));

  const url = new URL(request.url), b = key.business_id, route = [].concat(params.path || []).join('/');
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50));
  const since = url.searchParams.get('since');
  const sinceQ = since && !isNaN(Date.parse(since)) ? '&created_at=gte.' + encodeURIComponent(new Date(since).toISOString()) : '';
  const list = async (table, cols, order) => { const r = await rest(env, `${table}?business_id=eq.${b}&select=${cols}&order=${order}.desc&limit=${limit}${table === 'customers' ? '' : sinceQ}`); return r.ok ? out({ data: await r.json() }) : out({ error: 'Query failed' }, 502); };

  if (request.method === 'GET') {
    if (route === 'calls') return list('calls', 'id,status,source,department_id,created_at,answered_at,ended_at,wait_seconds,duration_seconds,rating,notes', 'created_at');
    if (route === 'messages') return list('messages', 'id,kind,name,phone,body,status,call_id,created_at', 'created_at');
    if (route === 'customers') return list('customers', 'id,name,phone,notes,tags,first_seen,last_seen,call_count', 'last_seen');
    if (route === 'usage') { const r = await rest(env, `usage_ledger?business_id=eq.${b}&select=month,connected_seconds,billable_minutes&order=month.desc&limit=2000`); return r.ok ? out({ data: await r.json() }) : out({ error: 'Query failed' }, 502); }
  }
  if (request.method === 'POST' && route === 'followups') {
    let body; try { body = await request.json(); } catch { return out({ error: 'Send JSON' }, 400); }
    const text = String(body.text || '').trim().slice(0, 500);
    if (!UUID.test(body.customer_id || '') || !text) return out({ error: 'customer_id and text are required' }, 400);
    const ck = await rest(env, `customers?id=eq.${body.customer_id}&business_id=eq.${b}&select=id`);
    if (!ck.ok || !(await ck.json()).length) return out({ error: 'Customer not found' }, 404);
    const due = body.due_at && !isNaN(Date.parse(body.due_at)) ? new Date(body.due_at).toISOString() : null;
    const r = await rest(env, 'follow_ups', { method: 'POST', headers: { prefer: 'return=representation' }, body: JSON.stringify({ business_id: b, customer_id: body.customer_id, text, due_at: due }) });
    return r.ok ? out({ data: (await r.json())[0] }, 201) : out({ error: 'Could not save' }, 502);
  }
  return out({ error: 'Not found' }, 404);
}
