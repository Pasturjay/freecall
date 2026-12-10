// POST /api/bachs-webhook  Bachs tells us a payment succeeded. We add 30 days of the plan to the business.
// In the Bachs Developer Portal add a webhook destination with this URL, subscribe to collection.succeeded,
// and put its signing secret in Cloudflare Pages as BACHS_WEBHOOK_SECRET. Also needs SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const eq = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}
// X-Bachs-Signature-V2 is "t=<timestamp>,v1=<hex>" (v1 repeats during a secret rotation). The signed text is "<timestamp>.<raw body>".
async function verify(secret, header, body) {
  if (!secret || !header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = (parts.find((p) => p[0] === 't') || [])[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const want = await hmacHex(secret, `${t}.${body}`);
  return parts.some((p) => p[0] === 'v1' && p[1] && eq(p[1], want));
}

export async function onRequestPost({ request, env }) {
  if (!env.BACHS_WEBHOOK_SECRET || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'not configured' }, 503);
  const body = await request.text();
  if (body.length > 200000) return json({ error: 'too large' }, 413);
  if (!(await verify(env.BACHS_WEBHOOK_SECRET, request.headers.get('x-bachs-signature-v2'), body))) return json({ error: 'bad signature' }, 401);
  let ev; try { ev = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400); }
  if (ev.type !== 'collection.succeeded') return json({ ignored: ev.type });
  const d = ev.data || {};
  if (String(d.status || '').toUpperCase() !== 'SUCCEEDED') return json({ ignored: 'not succeeded' });
  const m = d.metadata || {};
  if (m.product !== 'freecall') return json({ ignored: 'not a freecall payment' });
  const biz = String(m.business_id || ''), plan = String(m.plan || ''), days = Math.min(400, Math.max(1, parseInt(m.days, 10) || 30));
  if (!/^[0-9a-f-]{36}$/i.test(biz) || !/^[a-z]{3,20}$/.test(plan)) return json({ ignored: 'bad metadata' });
  const headers = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' };
  // If the payment is in US dollars, make sure at least the plan price was paid.
  if (String(d.currency || '').toUpperCase() === 'USD') {
    const rows = await (await fetch(`${env.SUPABASE_URL}/rest/v1/plans?code=eq.${plan}&select=price_usd`, { headers })).json().catch(() => []);
    if (!rows[0] || Number(d.amount) + 0.005 < Number(rows[0].price_usd)) return json({ ignored: 'amount too low' });
  }
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/billing_credit`, {
    method: 'POST', headers,
    body: JSON.stringify({ p_event: 'bachs:' + (d.checkout_id || ev.id), p_source: 'bachs', p_business: biz, p_plan: plan, p_days: days }),
  });
  if (!r.ok) return json({ error: 'database ' + r.status }, 500); // non-200 makes Bachs retry
  return json(await r.json());
}
