// Shared helpers for the security layer. Runs in Cloudflare Pages Functions.
// Needs these variables in Cloudflare Pages (Settings, Variables and Secrets). Without them the site still works and still
// gets its security headers, but threat logging and blocking are switched off:
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (secret)

export const secEnabled = (env) => !!(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

export function clientInfo(request) {
  const h = request.headers, cf = request.cf || {};
  return {
    ip: (h.get('cf-connecting-ip') || '').slice(0, 64),
    country: ((h.get('cf-ipcountry') || cf.country || '') + '').toUpperCase().slice(0, 2) || null,
    asn: cf.asn ? 'AS' + cf.asn : null,
  };
}

async function rpc(env, name, args, timeout = 2500) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST', signal: ctl.signal,
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(args || {}),
    });
    if (!r.ok) return null;
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  } catch { return null; } finally { clearTimeout(t); }
}

export async function logEvent(env, request, kind, detail = {}, extra = {}) {
  if (!secEnabled(env)) return;
  const c = clientInfo(request);
  await rpc(env, 'sec_ingest', { p_kind: kind, p_ip: c.ip, p_country: c.country, p_asn: c.asn, p_actor: extra.actor || null, p_detail: detail, p_target: extra.target || null });
}

// The blocklist and salt are cached for a minute so ordinary page views are not slowed down.
let cache = { at: 0, cfg: null };
export async function getConfig(env) {
  if (!secEnabled(env)) return null;
  if (cache.cfg && Date.now() - cache.at < 60000) return cache.cfg;
  const d = await rpc(env, 'sec_edge_config', {}, 1500);
  if (d && d.salt) cache = { at: Date.now(), cfg: { salt: d.salt, blocked: new Set(d.blocked || []), adminCountries: Array.isArray(d.admin_countries) ? d.admin_countries : [] } };
  else cache.at = Date.now() - 50000; // retry soon, keep the old copy meanwhile
  return cache.cfg;
}

export async function ipHash(salt, ip) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ip));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

// Confirms a signed-in user's token with Supabase and returns their id.
export async function userFromToken(env, authHeader) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !/^Bearer\s+\S+/.test(authHeader || '')) return null;
  try {
    const r = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: authHeader } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? u : null;
  } catch { return null; }
}

export const sameOrigin = (request) => {
  const o = request.headers.get('origin');
  try { return !!o && new URL(o).host === new URL(request.url).host; } catch { return false; }
};
