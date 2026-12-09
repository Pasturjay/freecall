// Cloudflare Pages Function: /api/ai
// Helps agents write clear step-by-step guides and call summaries. It is optional: without a key it reports "not enabled"
// and the app simply hides the AI buttons.
//
// Set ONE of these in Cloudflare Pages, Settings, Variables and Secrets:
//   ANTHROPIC_API_KEY   (secret)  and optionally AI_MODEL (default claude-haiku-5-5)
//   or add a Workers AI binding named  AI  (Settings, Functions, Bindings).
// Also set SUPABASE_URL and SUPABASE_ANON_KEY (the same two values as in public/config.js) so only signed-in team members can use it.
//
// Only text the agent typed is sent. Audio, screens and recordings never reach the AI. Long digit strings and emails are removed first.
const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const out = (o, status = 200) => new Response(JSON.stringify(o), { status, headers });
const LABEL = { fintech: 'a fintech or bank', ecommerce: 'an online shop', ngo: 'an NGO', school: 'a school', clinic: 'a clinic', government: 'a government service', faith: 'a faith organisation', sme: 'a small business', other: 'an organisation' };
const clean = (t, n) => String(t || '').replace(/\b\d{8,}\b/g, '[number]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]').slice(0, n);
const RULES = 'Never tell the customer to share a PIN, password, one-time code (OTP), CVV, card number or BVN with anyone. Never claim to be able to see or control their device. For a clinic: no diagnosis or treatment advice; emergencies go to emergency services. Use simple English a first-time smartphone user can follow.';

function parseJson(txt) {
  const m = String(txt || '').replace(/```json|```/g, '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('bad');
  return JSON.parse(m[0]);
}
async function ask(env, system, user) {
  if (env.ANTHROPIC_API_KEY) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.AI_MODEL || 'claude-haiku-5-5', max_tokens: 700, system, messages: [{ role: 'user', content: user }] }),
    });
    if (!r.ok) throw new Error('provider ' + r.status);
    const d = await r.json();
    return (d.content || []).map((c) => c.text || '').join('');
  }
  if (env.AI) {
    const d = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: 700 });
    return d.response || '';
  }
  throw new Error('off');
}

export async function onRequestGet({ env }) {
  return out({ enabled: !!(env.ANTHROPIC_API_KEY || env.AI) && !!(env.SUPABASE_URL && env.SUPABASE_ANON_KEY), provider: env.ANTHROPIC_API_KEY ? 'anthropic' : env.AI ? 'workers-ai' : null });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return out({ error: 'forbidden' }, 403);
  if (!(env.ANTHROPIC_API_KEY || env.AI) || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return out({ error: 'The AI helper is not switched on for this site yet.' }, 501);

  // Only signed-in members of a business may use it.
  const auth = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return out({ error: 'Please sign in again.' }, 401);
  try {
    const m = await fetch(`${env.SUPABASE_URL}/rest/v1/members?select=business_id&limit=1`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: auth } });
    const rows = m.ok ? await m.json() : [];
    if (!Array.isArray(rows) || !rows.length) return out({ error: 'Only team members can use this.' }, 403);
  } catch { return out({ error: 'Could not check your account.' }, 502); }

  let b; try { b = await request.json(); } catch { return out({ error: 'Bad request.' }, 400); }
  const who = LABEL[b.vertical] || LABEL.other;
  try {
    if (b.mode === 'steps') {
      const issue = clean(b.text, 1200); if (issue.length < 4) return out({ error: 'Describe the problem first.' }, 400);
      const sys = `You help a support agent at ${who} guide a customer, by voice, through fixing a problem on their own phone or computer. Write 3 to 8 short numbered steps. One action per step. ${RULES} Reply with ONLY JSON: {"steps":["..."],"caution":"one short safety line or empty"}`;
      const j = parseJson(await ask(env, sys, `Issue category: ${clean(b.category, 80) || 'not set'}\nProblem described by the agent: ${issue}`));
      const steps = (Array.isArray(j.steps) ? j.steps : []).map((s) => clean(s, 220).replace(/^\s*\d+[.)]\s*/, '')).filter(Boolean).slice(0, 8);
      if (!steps.length) throw new Error('bad');
      return out({ steps, caution: clean(j.caution, 200) });
    }
    if (b.mode === 'summary') {
      const cats = (Array.isArray(b.categories) ? b.categories : []).map((c) => clean(c, 60)).slice(0, 12);
      const sys = `You write short internal records of support calls for ${who}. Be factual. Do not invent anything that is not in the input. Never include personal numbers. Reply with ONLY JSON: {"summary":"2 to 3 sentences: the problem, what was done, how it ended","category":"one of: ${cats.join(' | ') || 'any short label'}","tags":["up to 5 short lowercase tags"],"follow_up":"one sentence or empty"}`;
      const user = `Agent notes: ${clean(b.notes, 2500) || 'none'}\nSteps given: ${(Array.isArray(b.steps) ? b.steps : []).map((s) => clean(s, 200)).slice(0, 12).join(' | ') || 'none'}\nOutcome chosen by the agent: ${clean(b.outcome, 30) || 'not set'}\nScreen or screenshot used: ${b.screen ? 'yes' : 'no'}`;
      const j = parseJson(await ask(env, sys, user));
      return out({ summary: clean(j.summary, 900), category: clean(j.category, 60), tags: (Array.isArray(j.tags) ? j.tags : []).map((t) => clean(t, 30).toLowerCase()).filter(Boolean).slice(0, 5), follow_up: clean(j.follow_up, 300) });
    }
    return out({ error: 'Unknown request.' }, 400);
  } catch (e) {
    return out({ error: 'The AI helper could not answer. Please write it yourself.' }, 502);
  }
}
