// Cloudflare Pages Function: GET /api/ice
// Returns WebRTC ICE servers. With TURN_KEY_ID and TURN_KEY_API_TOKEN set (Cloudflare dashboard),
// it mints short-lived Cloudflare TURN credentials. Without them it returns free STUN servers only.
const FALLBACK = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }], relay: false };
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export async function onRequestGet({ request, env }) {
  const origin = request.headers.get('origin');
  // Refuse requests that come from another website. This stops other sites from using your TURN credits.
  if ((origin && new URL(origin).host !== new URL(request.url).host) || request.headers.get('sec-fetch-site') === 'cross-site') {
    return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers });
  }
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return new Response(JSON.stringify(FALLBACK), { headers });
  }
  try {
    const r = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 3600 }),
      }
    );
    if (!r.ok) throw new Error('turn api ' + r.status);
    const data = await r.json();
    let servers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
    // Browsers cannot use port 53, so drop those URLs to avoid slow timeouts.
    servers = servers
      .filter(Boolean)
      .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) }));
    return new Response(JSON.stringify({ iceServers: servers, relay: true }), { headers });
  } catch (e) {
    return new Response(JSON.stringify(FALLBACK), { headers });
  }
}
