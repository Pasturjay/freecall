// Cloudflare Pages Function: serves the customer call page at freecall.ng/<slug>
const RESERVED = new Set([
  'app', 'index', 'call', 'login', 'api', 'privacy', 'terms', 'admin', 'widget', 'config',
  'sw', 'manifest', 'favicon', 'robots', '404', 'help', 'status', 'static', 'assets',
  'about', 'contact', 'security', 'acceptable-use', 'sitemap', 'pricing', 'how-to-use', 'for-teams', 'integrations', 'workspace', 'vendor',
  'billing', 'blog', 'docs', 'support', 'www',
]);

export async function onRequest({ request, env, params, next }) {
  const slug = String(params.slug || '');
  if (slug.includes('.') || RESERVED.has(slug.toLowerCase()) || !/^[a-z0-9][a-z0-9-]{2,39}$/i.test(slug)) {
    return next();
  }
  const url = new URL(request.url);
  let res = await env.ASSETS.fetch(new URL('/call.html', url));
  // Pages may redirect /call.html to /call. Follow it once.
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    res = await env.ASSETS.fetch(new URL(res.headers.get('location'), url));
  }
  return new Response(res.body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
  });
}
