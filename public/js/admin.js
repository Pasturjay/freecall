// freecall.ng platform admin: overview, businesses, users, plans, settings, admins, activity log.
import { sb, configured, $, $$, esc, fmtTime, fmtDur, toast, configMissingHTML, initNav } from './lib.js';
import { renderAuth, isRecoveryLink } from './auth.js';
import { requestMsg, loiLetter, mou } from './templates.js';
import { report } from './sec.js';
import { mfaGate, securityTab, stopSecurity } from './security.js';

const root = $('#root');
let session = null, tab = 'overview', plans = [], openAfter = null, liveTimer = null, fullTimer = null;
const authOpts = { redirectPath: '/admin', allowSignup: false, signInTitle: 'Admin sign in', brand: 'freecall.ng admin', note: 'Platform admins only.', onPasswordChanged: () => route() };
const TABS = [['overview', 'Overview'], ['security', 'Security'], ['businesses', 'Businesses'], ['traction', 'Traction report'], ['users', 'Users'], ['waitlist', 'Waitlist'], ['plans', 'Plans'], ['settings', 'Settings'], ['admins', 'Admins'], ['log', 'Activity log']];

async function api(name, args) {
  const { data, error } = await sb.rpc(name, args || {});
  if (error) { toast(error.message, 5000); throw error; }
  return data;
}
const money = (n) => '$' + Number(n || 0).toFixed(2).replace(/\.00$/, '');
const num = (v) => (v === '' || v == null ? null : Number(v));
const val = (v) => (v == null ? '' : v);
function csv(name, rows) {
  if (!rows.length) return toast('Nothing to export');
  const keys = Object.keys(rows[0]), q = (v) => '"' + String((v == null ? '' : v)).replace(/"/g, '""') + '"';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[keys.join(','), ...rows.map((r) => keys.map((k) => q(r[k])).join(','))].join('\n')], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { prompt('Copy this:', t); } }
const STAGES = [['prospect', 'Prospect'], ['contacted', 'Contacted'], ['pilot', 'Pilot running'], ['loi_requested', 'LOI requested'], ['loi_received', 'LOI received'], ['declined', 'Declined']];
const TYPES = [['ngo', 'NGO'], ['sme', 'Business (SME)'], ['fintech', 'Fintech or bank'], ['ecommerce', 'E-commerce'], ['faith', 'Faith-based'], ['school', 'School'], ['clinic', 'Clinic'], ['government', 'Government'], ['other', 'Other']];
const stageName = (k) => (STAGES.find((x) => x[0] === k) || [0, k || ''])[1];
const typeName = (k) => (TYPES.find((x) => x[0] === k) || [0, k ? k : 'Not set'])[1];
const stageOpts = (sel) => STAGES.map(([k, l]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${l}</option>`).join('');
const typeOpts = (sel, blank = 'Not set') => `<option value="">${blank}</option>` + TYPES.map(([k, l]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${l}</option>`).join('');
const stagePill = (k) => `<span class="pill ${k === 'loi_received' ? 'go' : k === 'declined' ? 'stop' : k === 'pilot' || k === 'loi_requested' ? 'warn' : ''}">${esc(stageName(k))}</span>`;
const todayISO = () => new Date().toISOString().slice(0, 10);
const dueDay = (d) => d && d < todayISO();
const ROLES = ['owner', 'admin', 'agent'];
const roleOpts = (sel) => ROLES.map((r) => `<option value="${r}" ${r === sel ? 'selected' : ''}>${r[0].toUpperCase() + r.slice(1)}</option>`).join('');
const planOpts = (sel) => plans.map((p) => `<option value="${esc(p.code)}" ${p.code === sel ? 'selected' : ''}>${esc(p.name)} (${money(p.price_usd)})</option>`).join('');
const inviteMsg = (biz, code, role) => `Hello! Your freecall.ng call line for ${biz} is ready.\n\n1. Open ${location.origin}/app and create an account.\n2. Choose "Join a team" and enter this code: ${code}\n3. You will join as ${role === 'owner' ? 'the owner' : 'an ' + role}.\n\nThe code works once.`;
const waShare = (msg) => 'https://wa.me/?text=' + encodeURIComponent(msg);
async function fillFreeUsers(listId) {
  try { const l = await sb.rpc('admin_free_users', { p_search: '' }); const el = $('#' + listId); if (el && l.data) el.innerHTML = l.data.map((u) => `<option value="${esc(u.email)}"></option>`).join(''); } catch { /* optional */ }
}

// ---------------- Auth and shell ----------------
async function boot() {
  if (!configured) { root.innerHTML = '<div class="wrap panel">' + configMissingHTML() + '</div>'; return; }
  sb.auth.onAuthStateChange((ev, s) => {
    const had = !!session; session = s;
    if (ev === 'PASSWORD_RECOVERY') renderAuth(root, authOpts, 'reset');
    else if (ev === 'SIGNED_OUT') route();
    else if (ev === 'SIGNED_IN' && !had && !isRecoveryLink()) route();
  });
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (isRecoveryLink() && session) return renderAuth(root, authOpts, 'reset');
  route();
}
async function route() {
  root.classList.remove('shell');
  if (!session) return renderAuth(root, authOpts, 'in');
  const { data: ok } = await sb.rpc('is_platform_admin');
  if (!ok) { report('admin.denied', { where: 'admin' }); return denied(); }
  if (!(await mfaGate(root, route))) return; // asks for the authenticator code when needed
  if (!sessionStorage.getItem('fc_rep_' + session.user.id)) { sessionStorage.setItem('fc_rep_' + session.user.id, '1'); report('admin.login', { where: 'admin' }); }
  plans = await api('admin_plans');
  shell(); open(tab);
}
function denied() {
  const email = session.user.email || '';
  root.innerHTML = `<div class="top"><div class="wrap"><a class="logo" href="/">freecall.ng admin</a></div></div><div class="stripe"></div>
  <div class="wrap panel" style="max-width:560px"><h1 style="font-size:2rem">Not an admin account</h1>
  <p>You are signed in as <b>${esc(email)}</b>, but this account does not have admin access.</p>
  <p class="muted">The site owner can grant access in Supabase, SQL Editor, by running:</p>
  <div class="codebox">insert into public.platform_admins(user_id)\nselect id from auth.users where email = '${esc(email)}';</div>
  <p style="margin-top:14px"><button class="btn" id="so">Sign out</button> <a class="btn ghost" href="/app">Go to the business app</a></p></div>`;
  $('#so').onclick = signOut;
}
async function signOut() { await sb.auth.signOut(); location.href = '/admin'; }
function shell() {
  root.innerHTML = `<div class="bar"><div class="wrap"><span class="logo" style="color:var(--danfo)">freecall.ng admin</span>
    <span class="row"><span class="em" style="color:#fff;font-size:.85rem">${esc(session.user.email || '')}</span>
    <a class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" href="/app">Business app</a>
    <button class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" id="out">Sign out</button></span></div></div><div class="stripe"></div>
    <nav class="tabs" id="tabs" role="tablist"></nav><div class="wrap"><div class="panel" id="panel"></div></div>`;
  $('#out').onclick = signOut;
  initNav(root);
}
function open(k) {
  tab = k; clearInterval(liveTimer); clearInterval(fullTimer); stopSecurity();
  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button role="tab" data-k="${id}" aria-selected="${id === k}">${l}</button>`).join('');
  $$('#tabs button').forEach((b) => (b.onclick = () => open(b.dataset.k)));
  ({ security: () => securityTab($('#panel'), () => tab === 'security'), overview, businesses, traction, users, waitlist, plans: plansTab, settings, admins, log }[k])();
  if (openAfter) { const f = openAfter; openAfter = null; f(); }
}

// ---------------- Overview ----------------
const NOASSIST = { records: 0, resolved: 0, follow_up: 0, escalated: 0, unresolved: 0, screen_assisted: 0, ai_assisted: 0, with_media: 0, relayed: 0, direct: 0, one_way: 0, sound_blocked: 0, mic_silent: 0, no_turn: 0, by_category: [], recent_trouble: [] };
const assistSummary = (p) => sb.rpc('admin_assist_summary', p).then((r) => (r.error || !r.data ? NOASSIST : r.data));
const ago = (iso) => { const s = Math.max(0, (Date.now() - new Date(iso)) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };
const ICON = { call: '📞', message: '✉️', business: '🏢', waitlist: '⏳' };
function countUp(el) {
  const to = Number(el.dataset.n || 0), from = Number(el.dataset.from || 0);
  if (from === to || matchMedia('(prefers-reduced-motion:reduce)').matches) { el.textContent = to.toLocaleString(); el.dataset.from = to; return; }
  const t0 = performance.now(), d = 700;
  const step = (t) => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(from + (to - from) * e).toLocaleString(); if (k < 1) requestAnimationFrame(step); else el.dataset.from = to; };
  requestAnimationFrame(step);
}
const kpi = (n, l, sfx = '') => `<div class="kpi"><b><span data-n="${Number(n) || 0}">0</span>${sfx}</b>${l}</div>`;

async function overview() {
  $('#panel').innerHTML = '<p class="muted">Loading…</p>';
  const [o, wl, lv, pl, cq] = await Promise.all([api('admin_overview'), api('admin_waitlist', { p_limit: 1 }), api('admin_live'), api('admin_pipeline'), assistSummary({ p_from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), p_to: null, p_org_type: '' })]);
  const rate = o.calls_30d ? Math.round((o.answered_30d / o.calls_30d) * 100) : 0;
  const max = Math.max(1, ...o.daily.map((d) => d.calls));
  const hello = new Date().toLocaleTimeString([], { timeZone: 'Africa/Lagos', hour: 'numeric' });
  $('#panel').innerHTML = `
    <div class="livehead"><div><h2>Platform overview</h2><span class="muted" id="stamp"></span></div><span class="livepill" role="status"><i></i>Live</span></div>
    <div class="hero4" id="hero"></div>
    <div class="grid2">
      <div class="glass"><h3>Right now</h3><div id="livecalls"></div></div>
      <div class="glass"><h3>Answer rate (30 days)</h3><div class="gauge"><div class="ring" style="--p:${rate}"><span>${rate}%</span></div>
        <div class="muted" style="font-size:.92rem">${o.answered_30d} of ${o.calls_30d} calls answered<br>${o.minutes_30d} minutes talked<br>${o.messages_30d} messages left</div></div></div>
    </div>
    <div class="grid2">
      <div class="glass"><div class="row" style="justify-content:space-between"><h3 style="margin:0">Letters of intent</h3><button class="btn small ghost" id="tgt">Target: ${pl.target}</button></div>
        <div class="gauge" style="margin-top:12px"><div class="ring" style="--p:${Math.min(100, Math.round((pl.loi_received / pl.target) * 100))}"><span>${pl.loi_received}</span></div>
          <div class="muted" style="font-size:.92rem">${pl.loi_received} of ${pl.target} received<br>${pl.loi_requested} requested, waiting<br>${pl.mou_signed} pilot agreements signed</div></div>
        <div class="chips" style="margin-top:14px">${STAGES.map(([k, l]) => `<button class="chip" data-stage="${k}">${l} <b>${pl.stages[k] || 0}</b></button>`).join('')}</div></div>
      <div class="glass"><h3>Follow-ups due</h3>${pl.due.length ? pl.due.map((x) => `<div class="livecall ${dueDay(x.next_follow_up) ? 'w' : ''}"><span><b>${esc(x.name)}</b><br><small class="muted">${esc(stageName(x.stage))} · ${dueDay(x.next_follow_up) ? 'overdue since ' : 'due '}${esc(x.next_follow_up)}</small></span><button class="btn small" data-fu="${esc(x.id)}">Open</button></div>`).join('') : '<p class="muted" style="margin:0">Nothing due in the next 3 days. Set a follow-up date on an organisation and it shows here.</p>'}</div>
    </div>
    <div class="glass" style="margin-bottom:16px"><h3>Call quality and guided support (30 days)</h3>
      ${cq.with_media ? `<div class="kpis" style="margin:0">${kpi(cq.records, 'call records')}${kpi(cq.relayed, 'via relay (TURN)')}${kpi(cq.direct, 'direct connections')}<div class="kpi ${cq.one_way ? 'warnbox' : ''}"><b><span data-n="${cq.one_way}">0</span></b>calls with one-way sound</div>${kpi(cq.sound_blocked, 'phones blocked sound')}${kpi(cq.screen_assisted, 'screen or screenshot assisted')}</div>
      ${cq.no_turn ? `<p class="muted" style="margin:10px 0 0">${cq.no_turn} call${cq.no_turn === 1 ? '' : 's'} ran without a relay server. Set up Cloudflare TURN to help callers on mobile networks connect.</p>` : ''}
      ${cq.recent_trouble.length ? `<div class="lb" style="margin-top:10px">${cq.recent_trouble.map((t) => `<div><span><b>${esc(t.business)}</b> · ${esc(ago(t.created_at))}</span><em>${[t.they_cannot_hear && 'caller could not hear agent', t.we_cannot_hear && 'agent could not hear caller', t.sound_blocked && 'sound blocked', t.mic_silent && 'silent microphone'].filter(Boolean).join(', ')} · ${esc(t.conn || 'unknown')}</em></div>`).join('')}</div>` : '<p class="muted" style="margin:10px 0 0">No one-way sound detected. Every call is checked while it runs.</p>'}`
      : '<p class="muted" style="margin:0">Appears after the first guided call ends. Each call records how it connected and whether both sides could hear.</p>'}</div>
    <div class="kpis">${kpi(o.businesses, 'businesses')}${kpi(o.users, 'user accounts')}${kpi(o.active_businesses_30d, 'active in 30 days')}${kpi(o.new_businesses_7d, 'new this week')}${kpi(o.calls_7d, 'calls (7 days)')}${kpi(o.calls_30d, 'calls (30 days)')}${kpi(o.suspended, 'suspended')}${kpi(wl.total, 'on the waitlist')}</div>
    ${o.roles ? `<div class="kpis">${kpi(o.roles.platform_admins, 'platform admins')}${kpi(o.roles.owners, 'business owners')}${kpi(o.roles.admins, 'business admins')}${kpi(o.roles.agents, 'agents')}${kpi(o.roles.unassigned, 'users with no business')}${kpi(o.roles.open_invites, 'open invite codes')}</div>` : ''}
    <p><button class="btn dark" id="goOnboard">Onboard a new business</button> <button class="btn" id="goUsers">Manage users and roles</button></p>
    <div class="grid2">
      <div class="glass"><h3>Calls per day (14 days)</h3><div class="chart" role="img" aria-label="Calls per day">${o.daily.map((d) => `<div class="col" title="${esc(d.day)}: ${d.calls} calls, ${d.answered} answered"><i style="height:${(d.calls / max) * 100}%"><b style="height:${d.calls ? (d.answered / d.calls) * 100 : 0}%"></b></i><span>${esc(String(d.day).slice(8))}</span></div>`).join('')}</div>
        <div class="legend"><span class="a">All calls</span><span class="b">Answered</span></div></div>
      <div class="glass"><h3>Busiest hours (Lagos time, 30 days)</h3><div class="heat" id="heat"></div><div class="heatx"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div>
        <h3 style="margin-top:18px">Businesses by plan</h3><div class="lb">${Object.entries(o.by_plan).map(([p, n]) => `<div><span><b>${esc(p)}</b></span><em>${n}</em></div>`).join('') || '<span class="muted">None yet.</span>'}</div></div>
    </div>
    <div class="grid2">
      <div class="glass"><h3>Top businesses (30 days)</h3><div class="lb" id="top"></div></div>
      <div class="glass"><h3>Activity</h3><div class="feed" id="feed"></div></div>
    </div>`;
  $('#goOnboard').onclick = () => { openAfter = onboard; open('businesses'); };
  $('#tgt').onclick = async () => { const v = Number(prompt('How many letters of intent are you aiming for?', pl.target)); if (v >= 1) { await api('admin_set_loi_target', { p_target: Math.round(v) }); overview(); } };
  $$('[data-stage]').forEach((x) => (x.onclick = () => { bizStage = x.dataset.stage; open('businesses'); }));
  $$('[data-fu]').forEach((x) => (x.onclick = () => { const id = x.dataset.fu; openAfter = () => bizDetail(id); open('businesses'); }));
  $('#goUsers').onclick = () => open('users');
  paintLive(lv, true);
  $$('#panel .kpi [data-n]').forEach(countUp);
  // The live strip refreshes every 8 seconds, the whole page every minute, and both pause when the tab is hidden.
  liveTimer = setInterval(async () => { if (document.hidden || tab !== 'overview') return; try { const { data } = await sb.rpc('admin_live'); if (data) paintLive(data, false); } catch { /* keep last */ } }, 8000);
  fullTimer = setInterval(() => { if (!document.hidden && tab === 'overview') overview(); }, 60000);
}
let lastFeedAt = '';
function paintLive(lv, first) {
  if (!$('#hero')) return;
  const prev = first ? {} : { waiting: Number(((($('#hero [data-k=waiting]') || {}).dataset) || {}).n), active: Number(((($('#hero [data-k=active]') || {}).dataset) || {}).n) };
  const cell = (k, label, n, cls) => `<div class="big4 ${cls || ''}" data-cell="${k}"><small>${label}</small><b><span data-k="${k}" data-n="${n}" data-from="${first ? 0 : (($('#hero [data-k=' + k + ']') || {}).dataset || {}).n || 0}">0</span></b></div>`;
  $('#hero').innerHTML = cell('waiting', 'Ringing now', lv.waiting, lv.waiting ? 'hot' : '') + cell('active', 'On a call now', lv.active, lv.active ? 'on' : '') + cell('today', 'Calls today', lv.calls_today) + cell('ans', 'Answered today', lv.answered_today) + cell('msg', 'New messages', lv.messages_new);
  $$('#hero [data-n]').forEach(countUp);
  if (!first && lv.waiting > (prev.waiting || 0)) { const c = $('#hero [data-cell=waiting]'); if (c) c.classList.add('flash'); }
  $('#livecalls').innerHTML = lv.live_calls.length
    ? lv.live_calls.map((c) => `<div class="livecall ${c.status === 'waiting' ? 'w' : 'a'}"><span><b>${esc(c.business)}</b><br><small class="muted">${c.status === 'waiting' ? 'Ringing' : 'On a call'}${c.source ? ' · ' + esc(c.source) : ''}</small></span><b>${fmtDur((Date.now() - new Date(c.since)) / 1000)}</b></div>`).join('')
    : '<p class="muted" style="margin:0">No calls right now. New calls appear here the moment they start.</p>';
  const hmax = Math.max(1, ...lv.hours.map((h) => h.n));
  $('#heat').innerHTML = lv.hours.map((h) => `<i style="--a:${(h.n / hmax).toFixed(2)}" title="${h.h}:00 · ${h.n} calls"></i>`).join('');
  const tmax = Math.max(1, ...lv.top.map((t) => t.calls));
  $('#top').innerHTML = lv.top.length ? lv.top.map((t, i) => `<div><span><b>${i + 1}. ${esc(t.name)}</b> <em>${esc(t.plan)}</em></span><em>${t.calls} calls · ${t.calls ? Math.round((t.answered / t.calls) * 100) : 0}% answered</em><u><i style="width:${(t.calls / tmax) * 100}%"></i></u></div>`).join('') : '<span class="muted">No calls yet.</span>';
  const fresh = lastFeedAt;
  $('#feed').innerHTML = lv.feed.length ? lv.feed.map((f) => `<div class="${!first && fresh && f.at > fresh ? 'new' : ''}"><span class="ic">${ICON[f.kind] || '•'}</span><span><b>${esc(f.who)}</b> ${esc(f.what)}</span><span class="t">${ago(f.at)}</span></div>`).join('') : '<span class="muted">Nothing yet.</span>';
  if (lv.feed[0]) lastFeedAt = lv.feed[0].at;
  $('#stamp').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' · refreshes automatically';
}

// ---------------- Businesses ----------------
let bizRows = [], bizSearch = '', bizStage = '';
async function businesses() {
  api('admin_pipeline').then((pl) => { const el = $('#chips'); if (!el) return; const tot = Object.values(pl.stages).reduce((a, b) => a + Number(b), 0);
    el.innerHTML = `<button class="chip ${bizStage === '' ? 'on' : ''}" data-st="">All <b>${tot}</b></button>` + STAGES.map(([k, l]) => `<button class="chip ${bizStage === k ? 'on' : ''}" data-st="${k}">${l} <b>${pl.stages[k] || 0}</b></button>`).join('');
    $$('#chips .chip').forEach((c) => (c.onclick = () => { bizStage = c.dataset.st; businesses(); })); }).catch(() => {});
  $('#panel').innerHTML = `<h2>Businesses and partners</h2><div class="chips" id="chips" style="margin-bottom:12px"></div>
    <div class="row"><input id="q" type="text" class="grow" placeholder="Search name, link or owner email" value="${esc(bizSearch)}" aria-label="Search businesses"><button class="btn small" id="csv">Export CSV</button><button class="btn dark small" id="onb">+ Onboard a business</button></div>
    <div id="detail" style="margin-top:14px"></div><div class="scroll" style="margin-top:14px"><table class="tbl"><thead><tr><th>Business</th><th>Type</th><th>Stage</th><th>Follow-up</th><th>Owner</th><th>Plan</th><th>Calls 30d</th><th>Minutes 30d</th><th>Last call</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="10">Loading…</td></tr></tbody></table></div>
    <p><button class="btn small hidden" id="more">Load more</button></p>`;
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => { bizSearch = $('#q').value; loadBiz(true); }, 350); };
  $('#csv').onclick = () => csv('businesses.csv', bizRows);
  $('#onb').onclick = onboard;
  $('#more').onclick = () => loadBiz(false);
  loadBiz(true);
}

// Create a business for a client and hand over the owner code or confirm the owner.
const guessType = (t) => { t = String(t || '').toLowerCase(); return /ngo|non-?gov|charity|foundation|nonprofit|non-profit/.test(t) ? 'ngo' : /bank|fintech|payment|microfinance|lending|wallet/.test(t) ? 'fintech' : /shop|store|e-?commerce|retail|market/.test(t) ? 'ecommerce' : /church|mosque|faith|ministry/.test(t) ? 'faith' : /school|college|universit/.test(t) ? 'school' : /clinic|hospital|health|pharm/.test(t) ? 'clinic' : t ? 'sme' : ''; };
function onboard(pre) {
  const wl = pre && pre.wl ? pre.wl : null, c = wl ? String(wl.contact || '') : '';
  $('#detail').innerHTML = `<div class="detail"><div class="row" style="justify-content:space-between"><h3 style="margin:0">Onboard a business</h3><button class="btn small ghost" id="close">Close</button></div>
    <p class="muted">Creates the call line for a client. If the owner already has an account and is not in a business, they become the owner now. Otherwise you get a one-time owner code to send them.</p>
    <form id="ob" novalidate><div class="row" style="align-items:flex-start">
      <div class="grow"><label for="obn">Business name</label><input id="obn" type="text" maxlength="80" placeholder="Mama Ngozi's Kitchen" value="${esc(wl ? wl.business : '')}"></div>
      <div class="grow"><label for="obs">Link name</label><input id="obs" type="text" maxlength="40" placeholder="mamangozi" autocapitalize="off"><small class="muted" id="obv"></small></div></div>
      <div class="row" style="align-items:flex-start"><div class="grow"><label for="obpl">Plan</label><select id="obpl">${planOpts('free')}</select></div>
      <div class="grow"><label for="obe">Owner email (optional)</label><input id="obe" type="email" list="obfree" placeholder="owner@theirbusiness.com" value="${c.includes('@') ? esc(c) : ''}"><datalist id="obfree"></datalist></div></div>
      <div class="row" style="align-items:flex-start"><div class="grow"><label for="obty">Type of organisation</label><select id="obty">${typeOpts(wl ? guessType(wl.business_type) : '')}</select></div>
      <div class="grow"><label for="obst">Pipeline stage</label><select id="obst">${stageOpts('pilot')}</select></div></div>
      <label for="obt">Private note (only admins see it)</label><textarea id="obt" maxlength="1000" placeholder="Who they are, how they found us, what was agreed">${wl ? esc('From the waitlist. Contact: ' + c + (wl.business_type ? '. Type: ' + wl.business_type : '') + (wl.team_size ? '. Team: ' + wl.team_size : '') + (wl.calls_per_week ? '. Calls/week: ' + wl.calls_per_week : '')) : ''}</textarea>
      <p class="err" id="oberr" role="alert"></p><button class="btn dark" id="obgo">Create business</button></form></div>`;
  fillFreeUsers('obfree');
  $('#obty').onchange = () => { if ($('#obty').value === 'ngo' && $('#obpl').value === 'free' && plans.some((p) => p.code === 'pilot')) $('#obpl').value = 'pilot'; };
  const upd = () => { $('#obv').textContent = location.host + '/' + ($('#obs').value || '…'); };
  if (wl) { $('#obs').value = slugify(wl.business); upd(); }
  $('#obn').oninput = () => { if (!$('#obs').dataset.edited) { $('#obs').value = slugify($('#obn').value); upd(); } };
  $('#obs').oninput = () => { $('#obs').dataset.edited = '1'; upd(); };
  $('#close').onclick = () => { $('#detail').innerHTML = ''; };
  $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#ob').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#obn').value.trim(), err = $('#oberr'); err.textContent = '';
    if (name.length < 2) { err.textContent = 'Enter the business name.'; return; }
    $('#obgo').disabled = true;
    try {
      const res = await api('admin_create_business', { p_name: name, p_slug: $('#obs').value, p_plan: $('#obpl').value, p_owner_email: $('#obe').value, p_note: $('#obt').value });
      try {
        const extra = { org_type: $('#obty').value, stage: $('#obst').value };
        if (c.includes('@')) extra.contact_email = c; else if (c) extra.contact_phone = c;
        await api('admin_set_partnership', { p_id: res.id, p_data: extra });
        if (wl) { await api('admin_waitlist_convert', { p_id: wl.id, p_business: res.id }); wlRows = wlRows.map((r) => (r.id === wl.id ? { ...r, converted_to: res.id } : r)); }
      } catch { /* the business exists; partnership details can be set from Manage */ }
      onboarded(res, name); loadBiz(true);
    } catch (x) { err.textContent = x.message || 'Could not create the business.'; $('#obgo').disabled = false; }
  };
}
function onboarded(res, name) {
  const url = location.origin + '/' + res.slug;
  const msg = res.invite_code ? inviteMsg(name, res.invite_code, 'owner') : `Hello! Your freecall.ng call line for ${name} is ready: ${url}\nSign in at ${location.origin}/app with ${res.owner_email}.`;
  $('#detail').innerHTML = `<div class="detail ok"><h3>${esc(name)} is live</h3>
    <p>Call link: <a href="${esc(url)}" target="_blank" rel="noopener"><b>${esc(url)}</b></a></p>
    ${res.invite_code ? `<p>The owner has no account yet. Send them this one-time owner code:</p><div class="codebox">${esc(res.invite_code)}</div>` : `<p><b>${esc(res.owner_email)}</b> is now the owner and can sign in at <b>/app</b>.</p>`}
    <p class="muted" style="margin-top:12px">A message you can send:</p><div class="codebox">${esc(msg)}</div>
    <div class="row" style="margin-top:12px"><button class="btn" id="cm">Copy message</button><a class="btn" target="_blank" rel="noopener" href="${esc(waShare(msg))}">Share on WhatsApp</a><button class="btn dark" id="mg">Manage this business</button><button class="btn ghost" id="an">Onboard another</button></div></div>`;
  $('#cm').onclick = () => copy(msg); $('#mg').onclick = () => bizDetail(res.id); $('#an').onclick = onboard;
}
async function loadBiz(reset) {
  if (reset) bizRows = [];
  const rows = await api('admin_businesses', { p_search: bizSearch, p_limit: 50, p_offset: bizRows.length, p_stage: bizStage });
  bizRows = bizRows.concat(rows);
  $('#rows').innerHTML = bizRows.map((b) => `<tr><td><b>${esc(b.name)}</b><br><a href="/${esc(b.slug)}" target="_blank" rel="noopener">/${esc(b.slug)}</a>${b.suspended ? ' <span class="pill stop">suspended</span>' : ''}</td>
    <td>${esc(typeName(b.org_type))}${b.exclude_from_metrics ? '<br><span class="pill">not counted</span>' : ''}</td><td>${stagePill(b.stage)}</td><td>${b.next_follow_up ? `<span class="${dueDay(b.next_follow_up) ? 'err' : ''}">${esc(b.next_follow_up)}</span>` : ''}</td>
    <td>${esc(b.owner_email || '')}</td><td>${esc(b.plan)}</td><td>${b.calls_30d}</td><td>${b.minutes_30d}</td><td>${b.last_call ? esc(fmtTime(b.last_call)) : ''}</td>
    <td><button class="btn small" data-id="${esc(b.id)}">Manage</button></td></tr>`).join('') || '<tr><td colspan="10">No businesses found.</td></tr>';
  $$('#rows button').forEach((b) => (b.onclick = () => bizDetail(b.dataset.id)));
  $('#more').classList.toggle('hidden', rows.length < 50);
}
async function bizDetail(id, scroll = true) {
  const d = await api('admin_business_detail', { p_id: id });
  const b = d.business, invites = d.invites || [];
  $('#detail').innerHTML = `<div class="detail"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(b.name)} <span class="muted">/${esc(b.slug)}</span></h3><button class="btn small ghost" id="close">Close</button></div>
    <p class="muted">Created ${esc(fmtTime(b.created_at))} · ${d.calls_total} calls in total · ${d.calls_30d} in 30 days (${d.answered_30d} answered) · ${d.recordings} recordings · ${d.messages_new} unread messages · ${d.open_invites} open invites</p>
    <div class="row" style="align-items:flex-start">
      <div class="grow"><label for="dnm">Business name</label><input id="dnm" type="text" maxlength="80" value="${esc(b.name)}">
        <label for="dp">Plan</label><select id="dp">${planOpts(b.plan)}</select>
        <label class="check"><input type="checkbox" id="ds" ${b.suspended ? 'checked' : ''}> Suspend this call line (callers cannot reach it)</label></div>
      <div class="grow"><label for="dn">Private admin note</label><textarea id="dn" maxlength="1000">${esc(b.admin_note || '')}</textarea></div></div>
    <p><button class="btn dark" id="dsave">Save changes</button> <button type="button" class="btn small ghost" id="dexp">Set plan end date</button> <a class="btn ghost" href="/${esc(b.slug)}" target="_blank" rel="noopener">Open call page</a></p>

    <h3 style="margin-top:18px">Partnership and letter of intent</h3>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="pt">Type of organisation</label><select id="pt">${typeOpts(b.org_type)}</select></div>
      <div class="grow"><label for="ps">Pipeline stage</label><select id="ps">${stageOpts(b.stage)}</select></div>
      <div class="grow"><label for="psec">Sector</label><input id="psec" type="text" maxlength="80" placeholder="Health, education, relief…" value="${esc(b.sector || '')}"></div></div>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="pst">State</label><input id="pst" type="text" maxlength="60" value="${esc(b.state || '')}"></div>
      <div class="grow"><label for="plg">LGA</label><input id="plg" type="text" maxlength="80" value="${esc(b.lga || '')}"></div></div>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="psn">Person who signs (name)</label><input id="psn" type="text" maxlength="120" value="${esc(b.signatory_name || '')}"></div>
      <div class="grow"><label for="pstt">Their title</label><input id="pstt" type="text" maxlength="120" value="${esc(b.signatory_title || '')}"></div></div>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="pce">Contact email</label><input id="pce" type="email" maxlength="160" value="${esc(b.contact_email || '')}"></div>
      <div class="grow"><label for="pcp">Contact phone or WhatsApp</label><input id="pcp" type="tel" maxlength="40" value="${esc(b.contact_phone || '')}"></div></div>
    <div class="row" style="align-items:flex-start">
      <div class="grow"><label for="pd1">Pilot started</label><input id="pd1" type="date" value="${esc(b.pilot_started_on || '')}"></div>
      <div class="grow"><label for="pd2">LOI requested</label><input id="pd2" type="date" value="${esc(b.loi_requested_on || '')}"></div>
      <div class="grow"><label for="pd3">LOI received</label><input id="pd3" type="date" value="${esc(b.loi_received_on || '')}"></div></div>
    <div class="row" style="align-items:flex-start">
      <div class="grow"><label for="pd4">Pilot agreement signed</label><input id="pd4" type="date" value="${esc(b.mou_signed_on || '')}"></div>
      <div class="grow"><label for="pd5">Accepted recording and privacy terms</label><input id="pd5" type="date" value="${esc(b.terms_accepted_on || '')}"></div>
      <div class="grow"><label for="pd6">Follow up on</label><input id="pd6" type="date" value="${esc(b.next_follow_up || '')}"></div></div>
    <label class="check"><input type="checkbox" id="pex" ${b.exclude_from_metrics ? 'checked' : ''}> Do not count in reports (test or internal account)</label>
    <p><button class="btn dark" id="psave">Save partnership details</button></p>

    <h4 style="margin:16px 0 6px">Signed letter</h4>
    <div class="row" id="loirow">${b.loi_path ? '<button class="btn small" id="loiview">View signed letter</button><button class="btn small ghost" id="loidel">Remove</button>' : '<span class="muted">No file attached yet.</span>'}
      <label class="btn small ghost" style="cursor:pointer">${b.loi_path ? 'Replace file' : 'Attach PDF or photo'}<input id="loifile" type="file" accept="application/pdf,image/jpeg,image/png" class="sr"></label></div>
    <p class="muted" style="margin:4px 0 0">Stored privately. Only platform admins can open it. Up to 10 MB.</p>

    <h4 style="margin:16px 0 6px">Letters and agreements</h4>
    <div class="row"><select id="lt" style="width:auto" aria-label="Which document"><option value="req">Message asking for a letter</option><option value="loi">Letter of support (they sign it)</option><option value="mou">Pilot agreement (draft)</option></select>
      <button class="btn small" id="lcopy">Copy</button><button class="btn small" id="ldl">Download .txt</button>
      <a class="btn small" id="lwa" target="_blank" rel="noopener">WhatsApp</a><a class="btn small" id="lmail">Email</a></div>
    <div class="codebox" id="lp" style="white-space:pre-wrap;max-height:300px;overflow:auto;margin-top:8px"></div>
    <p class="muted" style="margin:4px 0 0">Filled in from the details above, including any you have not saved yet. Fill in anything in [square brackets]. Have a lawyer check the agreement before you use it.</p>

    <h3 style="margin-top:22px">Team and roles</h3>
    <div class="list">${d.members.map((m) => `<div class="item"><span><b>${esc(m.name)}</b> · ${esc(m.email)}${m.banned ? ' <span class="pill stop">blocked</span>' : ''}<br><small class="muted">Last sign-in ${m.last_sign_in_at ? esc(fmtTime(m.last_sign_in_at)) : 'never'}</small></span>
      <span class="row"><select data-role="${esc(m.user_id)}" data-was="${esc(m.role)}" data-email="${esc(m.email)}" aria-label="Role for ${esc(m.email)}" style="width:auto">${roleOpts(m.role)}</select>${m.role !== 'owner' ? `<button class="btn small ghost" data-rm="${esc(m.user_id)}">Remove</button>` : ''}</span></div>`).join('') || '<div class="item muted">Nobody is in this business yet. Add someone below or create an invite code.</div>'}</div>

    <h3 style="margin-top:18px">Add someone who already has an account</h3>
    <form id="ap" class="row" style="align-items:flex-end" novalidate>
      <div class="grow"><label for="ape">Email</label><input id="ape" type="email" list="apfree" placeholder="person@example.com"><datalist id="apfree"></datalist></div>
      <div><label for="apr">Role</label><select id="apr">${roleOpts('agent')}</select></div>
      <div class="grow"><label for="apn">Display name (optional)</label><input id="apn" type="text" maxlength="60"></div>
      <label class="check"><input type="checkbox" id="apm"> Move them if they are in another business</label>
      <button class="btn dark">Add to team</button></form>
    <p class="muted" style="margin-top:6px">Suggestions are accounts that are not in any business yet. Making someone the owner turns the current owner into an admin.</p>

    <h3 style="margin-top:18px">Invite codes (for people without an account)</h3>
    <div class="list">${invites.map((i) => `<div class="item"><span><b>${esc(i.code)}</b> · ${esc(i.role)} · <small class="muted">${esc(fmtTime(i.created_at))}</small></span>
      <span class="row"><button class="btn small" data-cc="${esc(i.code)}" data-cr="${esc(i.role)}">Copy message</button><button class="btn small ghost" data-rv="${esc(i.code)}">Revoke</button></span></div>`).join('') || '<div class="item muted">No open invite codes.</div>'}</div>
    <div class="row" style="margin-top:10px"><select id="ir" style="width:auto" aria-label="Role for the new invite">${roleOpts('agent')}</select><button class="btn" id="ic">Create invite code</button></div>

    <h3 style="margin-top:18px">Recent calls</h3><div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>From</th><th>Status</th><th>Wait (s)</th><th>Length (s)</th><th>Rating</th></tr></thead><tbody>${d.recent_calls.map((c) => `<tr><td>${esc(fmtTime(c.created_at))}</td><td>${esc(c.source || '')}</td><td>${esc(c.status)}</td><td>${val(c.wait_seconds)}</td><td>${val(c.duration_seconds)}</td><td>${c.rating ? '★'.repeat(c.rating) : ''}</td></tr>`).join('') || '<tr><td colspan="6">No calls yet.</td></tr>'}</tbody></table></div>
    <div class="danger"><b>Delete this business</b><p class="muted" style="margin:.3em 0">Removes its team links, calls, messages and invites for good. Recording and voice files stay in Supabase Storage until you delete them there. Type the link name <b>${esc(b.slug)}</b> to confirm.</p>
      <div class="row"><input id="dc" type="text" aria-label="Type the link name to confirm" class="grow"><button class="btn stop" id="ddel">Delete business</button></div></div></div>`;
  if (scroll) $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  fillFreeUsers('apfree');
  const again = () => bizDetail(id, false);
  $('#close').onclick = () => { $('#detail').innerHTML = ''; };
  const pf = () => ({ org_type: $('#pt').value, stage: $('#ps').value, sector: $('#psec').value, state: $('#pst').value, lga: $('#plg').value,
    signatory_name: $('#psn').value, signatory_title: $('#pstt').value, contact_email: $('#pce').value, contact_phone: $('#pcp').value,
    pilot_started_on: $('#pd1').value, loi_requested_on: $('#pd2').value, loi_received_on: $('#pd3').value, mou_signed_on: $('#pd4').value, terms_accepted_on: $('#pd5').value, next_follow_up: $('#pd6').value,
    exclude_from_metrics: $('#pex').checked });
  $('#psave').onclick = async () => { await api('admin_set_partnership', { p_id: id, p_data: pf() }); toast('Partnership details saved'); loadBiz(true); again(); };
  const doc = () => { const m = { ...b, ...pf() }, k = $('#lt').value; return { k, m, text: k === 'req' ? requestMsg(m, location.origin) : k === 'loi' ? loiLetter(m, { calls: d.calls_total }) : mou(m) }; };
  const showDoc = () => { const x = doc(); $('#lp').textContent = x.text; $('#lwa').classList.toggle('hidden', x.k !== 'req'); $('#lmail').classList.toggle('hidden', x.k !== 'req');
    const w = waLink(x.m.contact_phone || ''); $('#lwa').href = w ? w + '?text=' + encodeURIComponent(x.text) : waShare(x.text);
    $('#lmail').href = 'mailto:' + encodeURIComponent(x.m.contact_email || '') + '?subject=' + encodeURIComponent('Letter of support for freecall.ng') + '&body=' + encodeURIComponent(x.text); };
  $('#lt').onchange = showDoc; $$('#pt,#ps,#pst,#plg,#psn,#pstt,#pce,#pcp,#pd1,#psec').forEach((x) => x.addEventListener('input', showDoc)); showDoc();
  $('#lcopy').onclick = () => copy(doc().text);
  $('#ldl').onclick = () => { const x = doc(), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([x.text], { type: 'text/plain' })); a.download = b.slug + '-' + x.k + '.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  if ($('#loiview')) { $('#loiview').onclick = async () => { const { data: u, error } = await sb.storage.from('loi-docs').createSignedUrl(b.loi_path, 300); if (error) return toast(error.message, 5000); window.open(u.signedUrl, '_blank', 'noopener'); };
    $('#loidel').onclick = async () => { if (!confirm('Remove the attached letter?')) return; await sb.storage.from('loi-docs').remove([b.loi_path]); await api('admin_set_partnership', { p_id: id, p_data: { loi_path: '' } }); again(); }; }
  $('#loifile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 10 * 1024 * 1024) return toast('That file is over 10 MB.', 5000);
    const path = id + '/' + Date.now() + '-' + f.name.replace(/[^a-z0-9._-]/gi, '_').slice(0, 60);
    const up = await sb.storage.from('loi-docs').upload(path, f, { contentType: f.type });
    if (up.error) return toast(up.error.message, 6000);
    if (b.loi_path) await sb.storage.from('loi-docs').remove([b.loi_path]);
    await api('admin_set_partnership', { p_id: id, p_data: { loi_path: path, stage: b.stage === 'loi_received' ? b.stage : 'loi_received' } });
    toast('Letter attached'); loadBiz(true); again();
  };
  $('#dsave').onclick = async () => {
    if ($('#dnm').value.trim() !== b.name) await api('admin_rename_business', { p_id: id, p_name: $('#dnm').value });
    await api('admin_set_business', { p_id: id, p_plan: $('#dp').value, p_suspended: $('#ds').checked, p_note: $('#dn').value });
    toast('Saved'); loadBiz(true); again();
  };
  $('#dexp').onclick = async () => {
    const v = prompt('Days from today until this plan ends and the business returns to Free. Enter 0 for no end date.', '30');
    if (v === null) return; const n = parseInt(v, 10); if (isNaN(n) || n < 0) return toast('Enter a number of days.', 4000);
    await api('admin_set_plan_expiry', { p_id: id, p_days: n }); toast(n ? 'Plan ends in ' + n + ' days' : 'Plan end date removed'); loadBiz(true); again();
  };
  $$('[data-role]').forEach((x) => (x.onchange = async () => {
    const to = x.value;
    if (to === 'owner' && !confirm('Make ' + x.dataset.email + ' the owner? The current owner becomes an admin.')) { x.value = x.dataset.was; return; }
    try { await api('admin_set_member_role', { p_business: id, p_user: x.dataset.role, p_role: to }); toast('Role changed'); loadBiz(true); again(); } catch { x.value = x.dataset.was; }
  }));
  $$('[data-rm]').forEach((x) => (x.onclick = async () => { if (confirm('Remove this person from the business?')) { await api('admin_remove_member', { p_business: id, p_user: x.dataset.rm }); loadBiz(true); again(); } }));
  $('#ap').onsubmit = async (e) => {
    e.preventDefault();
    const em = $('#ape').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(em)) { toast('Enter the email of an existing account'); return; }
    await api('admin_assign_user', { p_email: em, p_business: id, p_role: $('#apr').value, p_name: $('#apn').value, p_move: $('#apm').checked });
    toast('Added to the team'); loadBiz(true); again();
  };
  $('#ic').onclick = async () => { const c = await api('admin_create_invite', { p_business: id, p_role: $('#ir').value }); toast('Invite code ' + c + ' created'); again(); };
  $$('[data-cc]').forEach((x) => (x.onclick = () => copy(inviteMsg(b.name, x.dataset.cc, x.dataset.cr))));
  $$('[data-rv]').forEach((x) => (x.onclick = async () => { await api('admin_revoke_invite', { p_code: x.dataset.rv }); again(); }));
  $('#ddel').onclick = async () => { await api('admin_delete_business', { p_id: id, p_confirm_slug: $('#dc').value }); toast('Business deleted'); $('#detail').innerHTML = ''; loadBiz(true); };
}

// ---------------- Call setup check ----------------
async function sysCheck() {
  const box = $('#syscheck'); if (!box) return;
  const j = async (u) => { try { const r = await fetch(u, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } };
  const [ice, ai] = await Promise.all([j('/api/ice'), j('/api/ai')]);
  const hasTurn = !!(ice && ice.relay);
  const row = (ok, title, good, bad) => `<div class="as-line ${ok ? 'ok' : 'bad'}"><b>${title}</b> · ${ok ? good : bad}</div>`;
  box.innerHTML = `<h3>Call setup check</h3>
    ${row(hasTurn, 'Relay server (TURN)', 'Cloudflare TURN is working. Callers on strict mobile networks can connect.', 'Not set up. Calls may fail or have no sound for people on some mobile networks. Add TURN_KEY_ID and TURN_KEY_API_TOKEN in Cloudflare Pages (Settings, Variables and Secrets), then redeploy.')}
    ${row(!!(ai && ai.enabled), 'AI helper', ai && ai.enabled ? 'On (' + esc(ai.provider) + '). Agents can draft steps and summaries.' : 'Off', 'Optional. To switch it on, add ANTHROPIC_API_KEY (or a Workers AI binding named AI), plus SUPABASE_URL and SUPABASE_ANON_KEY, in Cloudflare Pages and redeploy.')}
    <p class="muted" style="margin:10px 0 0">To test the relay yourself, add <b>?relay=1</b> to a call link, for example <b>/yourbusiness?relay=1</b>, on both the caller and agent side. If the call still has sound both ways, the relay works.</p>`;
}

// ---------------- Traction report (for funders) ----------------
let trPeriod = '90', trType = '', trData = null;
const periodFrom = (p) => { if (p === 'all') return null; if (p === 'year') return new Date().getFullYear() + '-01-01'; const d = new Date(); d.setDate(d.getDate() - Number(p)); return d.toISOString().slice(0, 10); };
const periodLabel = { 30: 'Last 30 days', 90: 'Last 90 days', 180: 'Last 6 months', year: 'This year', all: 'All time' };
const weeksSince = (d) => (d ? Math.max(0, Math.floor((Date.now() - new Date(d + 'T12:00:00')) / 604800000)) : '');
async function traction() {
  $('#panel').innerHTML = `<div class="noprint"><h2>Traction report</h2><p class="muted">Real numbers for funders and partners. Test and internal accounts (flagged "Do not count") and declined organisations are left out.</p>
    <div class="row"><select id="trp" aria-label="Period" style="width:auto">${Object.entries(periodLabel).map(([k, l]) => `<option value="${k}" ${k === trPeriod ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="trt" aria-label="Type" style="width:auto">${typeOpts(trType, 'All types')}</select>
      <button class="btn small" id="trcsv">Export CSV</button><button class="btn dark small" id="trpdf">Print or save as PDF</button></div></div><div id="trbody" style="margin-top:14px"><p class="muted">Loading…</p></div>`;
  $('#trp').onchange = () => { trPeriod = $('#trp').value; loadTraction(); };
  $('#trt').onchange = () => { trType = $('#trt').value; loadTraction(); };
  $('#trcsv').onclick = () => trData && csv('traction-' + todayISO() + '.csv', trData.rows.map((r) => ({ organisation: r.name, type: typeName(r.org_type), sector: r.sector || '', state: r.state || '', lga: r.lga || '', stage: stageName(r.stage), joined: String(r.created_at).slice(0, 10), pilot_started: r.pilot_started_on || '', weeks_in_pilot: weeksSince(r.pilot_started_on), calls: r.calls, answered: r.answered, minutes: r.minutes, voicemails: r.voicemails, callback_requests: r.callbacks, average_rating: (r.avg_rating == null ? '' : r.avg_rating), last_call: r.last_call ? String(r.last_call).slice(0, 10) : '' })));
  $('#trpdf').onclick = () => print();
  loadTraction();
}
async function loadTraction() {
  const [t, as] = await Promise.all([api('admin_traction', { p_from: periodFrom(trPeriod), p_to: null, p_org_type: trType }), assistSummary({ p_from: periodFrom(trPeriod), p_to: null, p_org_type: trType })]);
  trData = t;
  const rate = t.calls ? Math.round((t.answered / t.calls) * 100) : 0, mmax = Math.max(1, ...t.monthly.map((m) => m.calls));
  const cap = (x) => (x ? x[0].toUpperCase() + x.slice(1) : x);
  $('#trbody').innerHTML = `<div class="report">
    <div class="rep-head"><h2 style="margin:0">freecall.ng traction report</h2><p class="muted" style="margin:.2em 0 0">${esc(periodLabel[trPeriod])}${trType ? ' · ' + esc(typeName(trType)) + ' only' : ''} · generated ${esc(new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }))} · Fecund Integrated Technology Limited</p></div>
    <div class="kpis" style="margin-top:14px">${kpi(t.orgs, 'organisations on the platform')}${kpi(t.orgs_active, 'using it in this period')}${kpi(t.ngos, 'NGOs')}${kpi(t.loi_received, 'letters of intent received')}
      ${kpi(t.calls, 'calls made')}${kpi(t.answered, 'calls answered')}${kpi(rate, 'answer rate', '%')}${kpi(t.minutes, 'minutes of conversation')}
      ${kpi(Number(t.voicemails) + Number(t.callbacks), 'voicemails and callback requests')}<div class="kpi"><b>${(t.avg_rating == null ? '–' : t.avg_rating)}</b>average rating${t.ratings ? ' (' + t.ratings + ' ratings)' : ''}</div></div>
    ${as.records ? `<h3>Guided support</h3><div class="kpis">${kpi(as.records, 'calls with a record')}${kpi(as.resolved, 'resolved on the call')}${kpi(as.records ? Math.round((as.resolved / as.records) * 100) : 0, 'resolved rate', '%')}${kpi(as.screen_assisted, 'solved with screen or screenshot view')}${kpi(as.escalated, 'escalated')}${kpi(as.follow_up, 'need follow-up')}</div>
      ${as.by_category.length ? `<div class="lb" style="margin-bottom:14px">${as.by_category.map((c) => `<div><span><b>${esc(c.category)}</b></span><em>${c.n} calls · ${c.resolved} resolved</em></div>`).join('')}</div>` : ''}` : ''}
    ${t.monthly.length ? `<h3>Calls per month</h3><div class="chart" role="img" aria-label="Calls per month">${t.monthly.map((m) => `<div class="col" title="${esc(m.m)}: ${m.calls}"><i style="height:${(m.calls / mmax) * 100}%"></i><span>${esc(m.m.slice(0, 3))}</span></div>`).join('')}</div>` : ''}
    <div class="grid2" style="margin-top:16px"><div class="glass"><h3>By type of organisation</h3><div class="lb">${t.by_type.map((x) => `<div><span><b>${esc(typeName(x.type === 'unset' ? '' : x.type))}</b></span><em>${x.orgs} organisations · ${x.calls || 0} calls</em></div>`).join('') || '<span class="muted">None.</span>'}</div></div>
      <div class="glass"><h3>By state</h3><div class="lb">${t.by_state.map((x) => `<div><span><b>${esc(x.state === 'unset' ? 'State not set' : x.state)}</b></span><em>${x.orgs} organisations · ${x.calls || 0} calls</em></div>`).join('') || '<span class="muted">None.</span>'}</div></div></div>
    <h3>Organisations</h3><div class="scroll"><table class="tbl"><thead><tr><th>Organisation</th><th>Type</th><th>State</th><th>Stage</th><th>Weeks in pilot</th><th>Calls</th><th>Answered</th><th>Minutes</th><th>Messages</th><th>Rating</th></tr></thead><tbody>${t.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td>${esc(typeName(r.org_type))}</td><td>${esc(r.state || '')}</td><td>${esc(stageName(r.stage))}</td><td>${weeksSince(r.pilot_started_on)}</td><td>${r.calls}</td><td>${r.answered}</td><td>${r.minutes}</td><td>${Number(r.voicemails) + Number(r.callbacks)}</td><td>${(r.avg_rating == null ? '' : r.avg_rating)}</td></tr>`).join('') || '<tr><td colspan="10">No organisations match.</td></tr>'}</tbody></table></div>
    <p class="muted" style="margin-top:12px;font-size:.85rem">Method: figures come straight from the freecall.ng database. ${t.excluded} test or internal account${t.excluded === 1 ? ' is' : 's are'} not counted. "Using it" means at least one call in the period. Messages are voicemails plus callback requests left by callers.</p></div>`;
  $$('#trbody .kpi [data-n]').forEach(countUp);
}

// ---------------- Users ----------------
let userRows = [], userSearch = '', userRole = '', userMore = false;
async function users() {
  $('#panel').innerHTML = `<h2>Users</h2>
    <div class="row"><input id="q" type="text" class="grow" placeholder="Search email, business or link" value="${esc(userSearch)}" aria-label="Search users">
      <select id="rf" style="width:auto" aria-label="Filter by role"><option value="">All roles</option><option value="owner">Owners</option><option value="admin">Business admins</option><option value="agent">Agents</option><option value="platform">Platform admins</option><option value="none">No business</option></select><button class="btn small" id="csv">Export CSV</button></div>
    <div class="scroll" style="margin-top:14px"><table class="tbl"><thead><tr><th>Email</th><th>Business</th><th>Role</th><th>Joined</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="7">Loading…</td></tr></tbody></table></div>
    <p><button class="btn small hidden" id="more">Load more</button></p>`;
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => { userSearch = $('#q').value; loadUsers(true); }, 350); };
  $('#csv').onclick = () => csv('users.csv', userRows);
  $('#rf').value = userRole; $('#rf').onchange = () => { userRole = $('#rf').value; drawUsers(); };
  $('#more').onclick = () => loadUsers(false);
  loadUsers(true);
}
async function loadUsers(reset) {
  if (reset) userRows = [];
  const rows = await api('admin_users', { p_search: userSearch, p_limit: 50, p_offset: userRows.length });
  userRows = userRows.concat(rows); userMore = rows.length >= 50;
  drawUsers();
}
function drawUsers() {
  const keep = (u) => !userRole || (userRole === 'platform' ? u.is_admin : userRole === 'none' ? !u.business_name : u.role === userRole);
  const list = userRows.filter(keep);
  $('#rows').innerHTML = list.map((u) => `<tr><td>${esc(u.email)}${u.is_admin ? ' <span class="pill warn">platform admin</span>' : ''}</td><td>${u.business_name ? esc(u.business_name) + '<br><small class="muted">/' + esc(u.slug) + '</small>' : '<span class="muted">none</span>'}</td><td>${u.role ? '<span class="pill ' + (u.role === 'owner' ? 'go' : '') + '">' + esc(u.role) + '</span>' : ''}</td>
    <td>${esc(fmtTime(u.created_at))}</td><td>${u.last_sign_in_at ? esc(fmtTime(u.last_sign_in_at)) : 'never'}</td>
    <td>${u.banned ? '<span class="pill stop">blocked</span>' : u.email_confirmed_at ? '<span class="pill go">ok</span>' : '<span class="pill">unconfirmed</span>'}</td>
    <td><div class="row"><button class="btn small" data-as="${esc(u.user_id)}">${u.business_name ? 'Move / role' : 'Assign'}</button>${u.is_admin ? '' : `<button class="btn small ghost" data-ban="${esc(u.user_id)}" data-to="${u.banned ? 0 : 1}">${u.banned ? 'Unblock' : 'Block'}</button><button class="btn small ghost" data-del="${esc(u.user_id)}" data-email="${esc(u.email)}">Delete</button>`}</div></td></tr>`).join('') || '<tr><td colspan="7">No users found' + (userRole ? ' with that filter. Try "Load more" or clear the filter' : '') + '.</td></tr>';
  $$('[data-as]').forEach((b) => (b.onclick = () => assignDialog(userRows.find((u) => u.user_id === b.dataset.as))));
  $$('[data-ban]').forEach((b) => (b.onclick = async () => { await api('admin_set_user_ban', { p_user: b.dataset.ban, p_ban: b.dataset.to === '1' }); toast(b.dataset.to === '1' ? 'User blocked. They are signed out within about an hour.' : 'User unblocked'); loadUsers(true); }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    const e = prompt('Delete this account for good? Type the email address to confirm:\n' + b.dataset.email);
    if (e == null) return;
    await api('admin_delete_user', { p_user: b.dataset.del, p_confirm_email: e }); toast('User deleted'); loadUsers(true);
  }));
  $('#more').classList.toggle('hidden', !userMore);
}

// Pop-up form: put a user into a business with a role (or move them).
async function assignDialog(u) {
  const bl = await api('admin_businesses', { p_search: '', p_limit: 200, p_offset: 0 });
  const old = $('#dlg'); if (old) old.remove();
  const dlg = document.createElement('dialog'); dlg.id = 'dlg';
  dlg.innerHTML = `<form id="af" novalidate><h3>Assign ${esc(u.email)}</h3>
    ${u.business_name ? `<p class="muted">Now in <b>${esc(u.business_name)}</b> as ${esc(u.role)}.</p>` : '<p class="muted">Not in any business yet.</p>'}
    ${bl.length ? `<label for="ab">Business</label><select id="ab">${bl.map((b) => `<option value="${esc(b.id)}" ${b.slug === u.slug ? 'selected' : ''}>${esc(b.name)} (/${esc(b.slug)})</option>`).join('')}</select>
    <label for="ar">Role</label><select id="ar">${roleOpts(u.role || 'agent')}</select>
    <label for="adn">Display name (optional)</label><input id="adn" type="text" maxlength="60" value="${esc(u.display_name || '')}">
    <label class="check"><input type="checkbox" id="am" ${u.business_name ? 'checked' : ''}> Move them if they are in another business</label>` : '<p>No businesses exist yet. Onboard one first.</p>'}
    <p class="err" id="aerr" role="alert"></p>
    <div class="row">${bl.length ? '<button class="btn dark" id="ago">Save</button>' : ''}<button class="btn ghost" type="button" id="ac">Cancel</button></div></form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  $('#ac').onclick = () => dlg.close();
  $('#af').onsubmit = async (e) => {
    e.preventDefault();
    if (!bl.length) return;
    $('#ago').disabled = true; $('#aerr').textContent = '';
    try {
      await api('admin_assign_user', { p_email: u.email, p_business: $('#ab').value, p_role: $('#ar').value, p_name: $('#adn').value, p_move: $('#am').checked });
      dlg.close(); toast('Saved'); loadUsers(true);
    } catch (x) { $('#aerr').textContent = x.message || 'Could not save.'; $('#ago').disabled = false; }
  };
  dlg.showModal();
}

// ---------------- Waitlist ----------------
let wlRows = [], wlTotal = 0, wlFilter = '';
const waLink = (c) => {
  let d = String(c).replace(/[^0-9]/g, '');
  if (d.length === 11 && d.startsWith('0')) d = '234' + d.slice(1); // Nigerian number written with a leading 0
  return d.length >= 8 ? 'https://wa.me/' + d : '';
};
function contactLinks(c) {
  if (c.includes('@')) return `<a href="mailto:${esc(c)}">${esc(c)}</a>`;
  const w = waLink(c);
  return esc(c) + (w ? `<br><a href="${esc(w)}" target="_blank" rel="noopener">WhatsApp</a> · <a href="tel:${esc(c.replace(/[^0-9+]/g, ''))}">Call</a>` : '');
}
async function waitlist() {
  wlRows = []; wlFilter = '';
  $('#panel').innerHTML = `<div class="row" style="justify-content:space-between"><h2 id="wlh">Waitlist</h2><button class="btn small" id="csv">Export CSV</button></div>
    <input id="q" type="text" placeholder="Filter the loaded entries" aria-label="Filter waitlist" style="margin-bottom:12px">
    <div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>Business</th><th>Contact</th><th>Type</th><th>Team</th><th>Calls/week</th><th>Budget</th><th>Source</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="9">Loading…</td></tr></tbody></table></div>
    <p><button class="btn small hidden" id="more">Load more</button></p>`;
  $('#q').oninput = () => { wlFilter = $('#q').value.toLowerCase(); drawWl(); };
  $('#csv').onclick = () => csv('waitlist.csv', wlRows);
  $('#more').onclick = () => loadWl();
  loadWl();
}
async function loadWl() {
  const d = await api('admin_waitlist', { p_limit: 100, p_offset: wlRows.length });
  wlTotal = d.total; wlRows = wlRows.concat(d.rows); drawWl();
}
function drawWl() {
  $('#wlh').textContent = 'Waitlist (' + wlTotal + ')';
  const rows = wlRows.filter((r) => !wlFilter || JSON.stringify(r).toLowerCase().includes(wlFilter));
  $('#rows').innerHTML = rows.map((r) => `<tr><td>${esc(fmtTime(r.created_at))}</td><td><b>${esc(r.business)}</b></td><td>${contactLinks(r.contact)}</td><td>${esc(r.business_type || '')}</td><td>${esc(r.team_size || '')}</td><td>${esc(r.calls_per_week || '')}</td><td>${esc(r.budget || '')}</td><td>${esc(r.src || '')}</td><td>${r.converted_to ? '<span class="pill go">Onboarded</span>' : `<button class="btn small dark" data-onb="${esc(r.id)}">Onboard</button>`} <button class="btn small ghost" data-del="${esc(r.id)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="9">No entries yet.</td></tr>';
  $$('[data-onb]').forEach((b) => (b.onclick = () => { const wl = wlRows.find((r) => r.id === b.dataset.onb); openAfter = () => onboard({ wl }); open('businesses'); }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => { if (!confirm('Delete this entry?')) return; await api('admin_delete_waitlist', { p_id: b.dataset.del }); wlRows = wlRows.filter((r) => r.id !== b.dataset.del); wlTotal--; drawWl(); }));
  $('#more').classList.toggle('hidden', wlRows.length >= wlTotal);
}

// ---------------- Plans ----------------
function plansTab() {
  const row = (p) => `<tr data-code="${esc(p.code)}"><td><b>${esc(p.code)}</b></td><td><input type="text" data-f="name" value="${esc(p.name)}" maxlength="40"></td><td><input type="number" data-f="price" min="0" step="0.01" value="${val(p.price_usd)}"></td><td><input type="number" data-f="agents" min="1" value="${val(p.max_agents)}" placeholder="no limit"></td><td><input type="number" data-f="minutes" min="0" value="${val(p.included_minutes)}" placeholder="no limit"></td><td><input type="number" data-f="retention" min="1" value="${val(p.retention_days)}" placeholder="no limit"></td><td><input type="number" data-f="sort" value="${val(p.sort)}"></td><td><button class="btn small dark" data-save>Save</button></td></tr>`;
  $('#panel').innerHTML = `<h2>Plans</h2><p class="muted">These are the plan definitions. They are stored for pricing and billing but not enforced yet. Leave a limit empty for no limit. Prices are in US dollars.</p>
    <div class="scroll"><table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Price/mo</th><th>Agents</th><th>Minutes</th><th>Recording days</th><th>Order</th><th></th></tr></thead><tbody id="prow">${plans.map(row).join('')}
    <tr id="newrow"><td><input type="text" data-f="code" placeholder="new-code" maxlength="20"></td><td><input type="text" data-f="name" placeholder="Name" maxlength="40"></td><td><input type="number" data-f="price" min="0" step="0.01" value="0"></td><td><input type="number" data-f="agents" min="1" placeholder="no limit"></td><td><input type="number" data-f="minutes" min="0" placeholder="no limit"></td><td><input type="number" data-f="retention" min="1" placeholder="no limit"></td><td><input type="number" data-f="sort" value="9"></td><td><button class="btn small" data-add>Add plan</button></td></tr></tbody></table></div>`;
  const read = (tr, code) => ({ p_code: code, p_name: $('[data-f=name]', tr).value, p_price: Number($('[data-f=price]', tr).value || 0), p_agents: num($('[data-f=agents]', tr).value), p_minutes: num($('[data-f=minutes]', tr).value), p_retention: num($('[data-f=retention]', tr).value), p_sort: Number($('[data-f=sort]', tr).value || 0) });
  $$('[data-save]').forEach((b) => (b.onclick = async () => { const tr = b.closest('tr'); await api('admin_save_plan', read(tr, tr.dataset.code)); plans = await api('admin_plans'); toast('Plan saved'); }));
  $('[data-add]').onclick = async () => { const tr = $('#newrow'); await api('admin_save_plan', read(tr, $('[data-f=code]', tr).value.trim().toLowerCase())); plans = await api('admin_plans'); toast('Plan added'); plansTab(); };
}

// ---------------- Settings ----------------
async function settings() {
  const { data: st } = await sb.rpc('public_settings');
  setTimeout(sysCheck, 0);
  $('#panel').innerHTML = `<h2>Platform settings</h2>
    <div class="card" id="syscheck"><h3>Call setup check</h3><p class="muted">Checking…</p></div>
    <form id="sa" class="card"><h3>Announcement banner</h3><p class="muted">Shown at the top of every business's app. Leave empty to hide it. Use it for maintenance or news.</p>
      <label for="an" class="sr">Announcement</label><textarea id="an" maxlength="300">${esc(st.announcement)}</textarea><p><button class="btn dark">Save announcement</button></p></form>
    <form id="ss" class="card" style="margin-top:16px"><h3>New sign-ups</h3>
      <label class="check"><input type="checkbox" id="so" ${st.signups_open ? 'checked' : ''}> Allow new businesses to be created</label><p class="muted">Turn off to pause growth, for example during a big update. Existing businesses keep working.</p><p><button class="btn dark">Save</button></p></form>`;
  $('#sa').onsubmit = async (e) => { e.preventDefault(); await api('admin_set_setting', { p_key: 'announcement', p_value: $('#an').value.trim() }); toast('Announcement saved'); };
  const cap = await api('admin_beta_cap').catch(() => null);
  if (cap) {
    $('#panel').insertAdjacentHTML('beforeend', `<form id="sc" class="card" style="margin-top:16px"><h3>Beta limit</h3><p class="muted">Stops new businesses once this many exist. Now: ${cap.count} of ${cap.cap}. Raise it as your servers and plan allow (see SCALING.md).</p><label for="cp">Maximum businesses</label><input id="cp" type="number" min="1" max="1000000" value="${esc(cap.cap)}"><p><button class="btn dark">Save limit</button></p></form>`);
    $('#sc').onsubmit = async (e) => { e.preventDefault(); await api('admin_set_setting', { p_key: 'max_businesses', p_value: Number($('#cp').value) }); toast('Limit saved'); settings(); };
  }
  $('#ss').onsubmit = async (e) => { e.preventDefault(); await api('admin_set_setting', { p_key: 'signups_open', p_value: $('#so').checked }); toast('Saved'); };
}

// ---------------- Admins ----------------
async function admins() {
  const list = await api('admin_admins');
  $('#panel').innerHTML = `<h2>Platform admins</h2><div class="list">${list.map((a) => `<div class="item"><span><b>${esc(a.email)}</b><br><small class="muted">Since ${esc(fmtTime(a.since))}</small></span>${list.length > 1 ? `<button class="btn small ghost" data-rv="${esc(a.email)}">Remove admin access</button>` : ''}</div>`).join('')}</div>
    <h3 style="margin-top:22px">Add an admin</h3><p class="muted">The person must already have an account (they sign up in the app first).</p>
    <form id="ad" class="row"><input id="ae" type="email" class="grow" placeholder="person@example.com" aria-label="Email of new admin"><button class="btn dark">Make admin</button></form>`;
  $('#ad').onsubmit = async (e) => { e.preventDefault(); await api('admin_grant', { p_email: $('#ae').value, p_make: true }); toast('Admin added'); admins(); };
  $$('[data-rv]').forEach((b) => (b.onclick = async () => { if (confirm('Remove admin access for ' + b.dataset.rv + '?')) { await api('admin_grant', { p_email: b.dataset.rv, p_make: false }); admins(); } }));
}

// ---------------- Activity log ----------------
async function log() {
  const rows = await api('admin_log_list', { p_limit: 200 });
  $('#panel').innerHTML = `<h2>Admin activity</h2><div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Details</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(fmtTime(r.at))}</td><td>${esc(r.admin_email || '')}</td><td>${esc(r.action)}</td><td>${esc(r.target || '')}</td><td><small>${esc(r.detail ? JSON.stringify(r.detail) : '')}</small></td></tr>`).join('') || '<tr><td colspan="5">Nothing yet.</td></tr>'}</tbody></table></div>`;
}

boot();
