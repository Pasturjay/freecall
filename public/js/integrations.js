import { sb, esc, toast, configured } from '/js/lib.js';
const $ = (s) => document.querySelector(s);
const KINDS = {
  webhook: { label: 'Webhook (Zapier, Make, n8n, Zoho Flow, anything)', f: [['url', 'Webhook URL (starts with https://)', 'url'], ['secret', 'Secret (optional, sent as the X-Freecall-Secret header)', 'text']] },
  zendesk: { label: 'Zendesk', f: [['subdomain', 'Zendesk subdomain (the part before .zendesk.com)', 'text'], ['email', 'Agent email', 'email'], ['token', 'API token', 'password']] },
  freshdesk: { label: 'Freshdesk', f: [['domain', 'Freshdesk domain (the part before .freshdesk.com)', 'text'], ['api_key', 'API key', 'password']] },
  notion: { label: 'Notion', f: [['token', 'Integration token', 'password'], ['database_id', 'Database ID', 'text'], ['title_property', 'Title column name (default: Name)', 'text']] },
  monday: { label: 'monday.com', f: [['token', 'API token', 'password'], ['board_id', 'Board ID (numbers only)', 'text']] },
};
const EVENTS = [['call.waiting', 'Caller waiting'], ['call.answered', 'Call answered'], ['call.ended', 'Call ended'], ['call.abandoned', 'Missed call'], ['call.rated', 'Call rated'], ['message.created', 'Voicemail or callback']];
const DEFAULT_EVENTS = ['call.ended', 'call.abandoned', 'message.created'];
const SOURCES = [['instagram', 'Instagram bio'], ['whatsapp', 'WhatsApp'], ['facebook', 'Facebook'], ['tiktok', 'TikTok'], ['x', 'X (Twitter)'], ['telegram', 'Telegram'], ['google', 'Google listing'], ['flyer', 'Flyers and QR']];
let ctx = null;

function gate(msg) { const g = $('#gate'); g.innerHTML = msg; g.hidden = false; $('#app').hidden = true; }

function renderForm() {
  const kind = $('#kind').value;
  $('#fields').innerHTML = KINDS[kind].f.map(([k, l, t]) =>
    `<label class="fld"><span>${esc(l)}</span><input class="fi" data-k="${k}" type="${t}" autocomplete="off" ${k === 'title_property' || k === 'secret' ? '' : 'required'}></label>`).join('');
}

async function load() {
  const { data, error } = await sb.from('integrations').select('id,kind,name,events,enabled').order('created_at');
  if (error) { $('#list').innerHTML = '<p class="sm">Could not load integrations. Ask the platform admin to run migration 014.</p>'; return; }
  $('#list').innerHTML = data.length ? data.map((r) => `<div class="irow" data-id="${esc(r.id)}">
    <div><b>${esc(r.name)}</b><br><span class="sm">${esc(KINDS[r.kind] ? KINDS[r.kind].label : r.kind)} &middot; ${r.events.map((e) => esc((EVENTS.find((x) => x[0] === e) || [0, e])[1])).join(', ')}</span></div>
    <div class="iact"><button class="btn sm" data-act="toggle" data-on="${r.enabled}">${r.enabled ? 'On' : 'Off'}</button><button class="btn sm" data-act="test">Send test</button><button class="btn sm" data-act="del">Remove</button></div></div>`).join('')
    : '<p class="sm">Nothing connected yet. Add your first integration above.</p>';
}

function renderShare() {
  const base = location.origin + '/' + ctx.biz.slug;
  const msg = 'Call ' + ctx.biz.name + ' free from your phone, no airtime needed:';
  const share = {
    whatsapp: (u) => 'https://wa.me/?text=' + encodeURIComponent(msg + ' ' + u),
    facebook: (u) => 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(u),
    x: (u) => 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(msg) + '&url=' + encodeURIComponent(u),
    telegram: (u) => 'https://t.me/share/url?url=' + encodeURIComponent(u) + '&text=' + encodeURIComponent(msg),
  };
  $('#share').innerHTML = SOURCES.map(([k, l]) => { const u = base + '?src=' + k;
    return `<div class="irow"><div><b>${esc(l)}</b><br><span class="sm mono">${esc(u)}</span></div><div class="iact"><button class="btn sm" data-copy="${esc(u)}">Copy</button>${share[k] ? `<a class="btn sm" target="_blank" rel="noopener" href="${esc(share[k](u))}">Share</a>` : ''}</div></div>`; }).join('');
}

async function init() {
  if (!configured || !sb) return gate('Sign-in is not configured on this site yet.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return gate('Please <a class="mail" href="/app">sign in</a> as the business owner or an admin, then come back to this page.');
  const { data: m } = await sb.from('members').select('business_id,role').eq('user_id', session.user.id).maybeSingle();
  if (!m) return gate('Create or join a business in the <a class="mail" href="/app">app</a> first.');
  const { data: biz } = await sb.from('businesses').select('id,name,slug').eq('id', m.business_id).maybeSingle();
  ctx = { biz, role: m.role };
  $('#gate').hidden = true; $('#app').hidden = false;
  $('#kind').innerHTML = Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
  $('#events').innerHTML = EVENTS.map(([k, l]) => `<label class="chk"><input type="checkbox" value="${k}" ${DEFAULT_EVENTS.includes(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('');
  renderForm(); renderShare();
  if (m.role === 'agent') { $('#mgr').hidden = true; } else { await load(); }
}

document.addEventListener('change', (e) => { if (e.target.id === 'kind') renderForm(); });
document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast('Link copied'); } catch (_) { toast('Press and hold the link to copy it'); } return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.irow').dataset.id;
  if (b.dataset.act === 'del') { if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return; }
    const { error } = await sb.from('integrations').delete().eq('id', id); if (error) toast(error.message); await load(); }
  if (b.dataset.act === 'toggle') { await sb.from('integrations').update({ enabled: b.dataset.on !== 'true' }).eq('id', id); await load(); }
  if (b.dataset.act === 'test') { const { data, error } = await sb.rpc('fc_test_integration', { i: id }); toast(error ? error.message : data); }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'addf') return; e.preventDefault();
  const config = {}; document.querySelectorAll('#fields [data-k]').forEach((i) => { if (i.value.trim()) config[i.dataset.k] = i.value.trim(); });
  const events = [...document.querySelectorAll('#events input:checked')].map((i) => i.value);
  const kind = $('#kind').value;
  const { error } = await sb.from('integrations').insert({ business_id: ctx.biz.id, kind, name: $('#iname').value.trim() || KINDS[kind].label, config, events });
  if (error) return toast(error.message.replace(/^.*exception: /, ''));
  e.target.reset(); renderForm(); toast('Integration added. Use Send test to check it.'); await load();
});
init();
