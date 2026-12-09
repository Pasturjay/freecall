// POST /api/whop-webhook  Receives Whop membership events and sets the plan on the buyer's freecall.ng business.
// Set in Cloudflare Pages: WHOP_WEBHOOK_SECRET (the signing secret Whop shows for the webhook), SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY. Optional: WHOP_API_KEY (to look up the buyer's email if the event does not carry it).
// Optional: PLAN_MAP, a JSON object of Whop plan id to freecall plan code. The defaults are the plans created for this site.
const DEFAULT_MAP = { plan_wSDYMMEXbb1Uk: 'starter', plan_PX23nfDToJeMN: 'growth', plan_CSenutPwIWXV8: 'business' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function eq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

// Standard Webhooks signature check. The key may be the raw secret text or its base64 form, so both are tried.
async function verify(secret, id, ts, body, header) {
  if (!secret || !id || !ts || !header) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // reject replays older than 5 minutes
  const keys = [new TextEncoder().encode(secret)];
  try { keys.push(b64(secret.replace(/^whsec_/, ''))); } catch { /* not base64 */ }
  const msg = new TextEncoder().encode(`${id}.${ts}.${body}`);
  const sigs = header.split(' ').map((p) => p.split(',')[1]).filter(Boolean);
  for (const raw of keys) {
    const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', key, msg);
    const want = btoa(String.fromCharCode(...new Uint8Array(mac)));
    if (sigs.some((s) => eq(s, want))) return true;
  }
  return false;
}

async function rpc(env, name, args) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error('database ' + r.status);
  return r.json();
}

async function emailFor(env, d) {
  const direct = (d.user && d.user.email) || (d.member && d.member.user && d.member.user.email) || d.email;
  if (direct) return direct;
  if (!env.WHOP_API_KEY || !d.id) return '';
  try {
    const r = await fetch('https://api.whop.com/api/v1/memberships/' + encodeURIComponent(d.id), { headers: { authorization: 'Bearer ' + env.WHOP_API_KEY } });
    if (!r.ok) return '';
    const m = await r.json();
    return (m.user && m.user.email) || (m.member && m.member.user && m.member.user.email) || '';
  } catch { return ''; }
}

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.WHOP_WEBHOOK_SECRET) return json({ error: 'not configured' }, 503);
  const body = await request.text();
  if (body.length > 200000) return json({ error: 'too large' }, 413);
  const ok = await verify(env.WHOP_WEBHOOK_SECRET, request.headers.get('webhook-id'), request.headers.get('webhook-timestamp'), body, request.headers.get('webhook-signature'));
  if (!ok) return json({ error: 'bad signature' }, 401);
  let ev; try { ev = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400); }
  const type = String(ev.type || ev.action || '');
  const d = ev.data || {};
  let map = DEFAULT_MAP; try { if (env.PLAN_MAP) map = { ...DEFAULT_MAP, ...JSON.parse(env.PLAN_MAP) }; } catch { /* keep defaults */ }
  const planId = (d.plan && d.plan.id) || d.plan_id || '';
  const code = map[planId];
  if (!code) return json({ ignored: 'not a freecall plan' }); // other products on the same Whop business
  if (type === 'membership.activated') {
    const res = await rpc(env, 'billing_apply', { p_email: await emailFor(env, d), p_plan: code, p_membership: String(d.id || ''), p_active: true });
    // A 200 is returned even when no account matches, so Whop does not retry forever. Check the log for 'reason'.
    return json(res);
  }
  if (type === 'membership.deactivated') {
    return json(await rpc(env, 'billing_apply', { p_email: '', p_plan: code, p_membership: String(d.id || ''), p_active: false }));
  }
  return json({ ignored: type });
}
