// freecall.ng platform admin: overview, businesses, users, plans, settings, admins, activity log.
import { sb, configured, $, $$, esc, fmtTime, toast, configMissingHTML } from './lib.js';
import { renderAuth, isRecoveryLink } from './auth.js';

const root = $('#root');
let session = null, tab = 'overview', plans = [];
const authOpts = { redirectPath: '/admin', allowSignup: false, signInTitle: 'Admin sign in', brand: 'freecall.ng admin', note: 'Platform admins only.', onPasswordChanged: () => route() };
const TABS = [['overview', 'Overview'], ['businesses', 'Businesses'], ['users', 'Users'], ['waitlist', 'Waitlist'], ['plans', 'Plans'], ['settings', 'Settings'], ['admins', 'Admins'], ['log', 'Activity log']];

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
  const keys = Object.keys(rows[0]), q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[keys.join(','), ...rows.map((r) => keys.map((k) => q(r[k])).join(','))].join('\n')], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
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
  if (!session) return renderAuth(root, authOpts, 'in');
  const { data: ok } = await sb.rpc('is_platform_admin');
  if (!ok) return denied();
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
    <span class="row"><span style="color:#fff;font-size:.85rem">${esc(session.user.email || '')}</span>
    <a class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" href="/app">Business app</a>
    <button class="btn small ghost" style="color:var(--danfo);border-color:var(--danfo)" id="out">Sign out</button></span></div></div><div class="stripe"></div>
    <nav class="tabs" id="tabs" role="tablist"></nav><div class="wrap"><div class="panel" id="panel"></div></div>`;
  $('#out').onclick = signOut;
}
function open(k) {
  tab = k;
  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button role="tab" data-k="${id}" aria-selected="${id === k}">${l}</button>`).join('');
  $$('#tabs button').forEach((b) => (b.onclick = () => open(b.dataset.k)));
  ({ overview, businesses, users, waitlist, plans: plansTab, settings, admins, log }[k])();
}

// ---------------- Overview ----------------
async function overview() {
  $('#panel').innerHTML = '<p class="muted">Loading…</p>';
  const [o, wl] = await Promise.all([api('admin_overview'), api('admin_waitlist', { p_limit: 1 })]);
  const rate = o.calls_30d ? Math.round((o.answered_30d / o.calls_30d) * 100) : 0;
  const max = Math.max(1, ...o.daily.map((d) => d.calls));
  $('#panel').innerHTML = `<h2>Platform overview</h2>
    <div class="kpis">
      <div class="kpi"><b>${o.businesses}</b>businesses</div><div class="kpi"><b>${o.users}</b>user accounts</div>
      <div class="kpi"><b>${o.active_businesses_30d}</b>active in 30 days</div><div class="kpi"><b>${o.new_businesses_7d}</b>new this week</div>
      <div class="kpi"><b>${o.calls_7d}</b>calls (7 days)</div><div class="kpi"><b>${o.calls_30d}</b>calls (30 days)</div>
      <div class="kpi"><b>${rate}%</b>answered (30 days)</div><div class="kpi"><b>${o.minutes_30d}</b>call minutes (30 days)</div>
      <div class="kpi"><b>${o.messages_30d}</b>messages left (30 days)</div><div class="kpi"><b>${o.suspended}</b>suspended</div><div class="kpi"><b>${wl.total}</b>on the waitlist</div>
    </div>
    <h3>Calls per day (last 14 days)</h3>
    <div class="chart" role="img" aria-label="Calls per day">${o.daily.map((d) => `<div class="col" title="${esc(d.day)}: ${d.calls} calls, ${d.answered} answered"><i style="height:${(d.calls / max) * 100}%"><b style="height:${d.calls ? (d.answered / d.calls) * 100 : 0}%"></b></i><span>${esc(String(d.day).slice(8))}</span></div>`).join('')}</div>
    <div class="legend"><span class="a">All calls</span><span class="b">Answered</span></div>
    <h3>Businesses by plan</h3><div class="list">${Object.entries(o.by_plan).map(([p, n]) => `<div class="item"><span><b>${esc(p)}</b></span><span>${n}</span></div>`).join('') || '<div class="item muted">None yet.</div>'}</div>`;
}

// ---------------- Businesses ----------------
let bizRows = [], bizSearch = '';
async function businesses() {
  $('#panel').innerHTML = `<h2>Businesses</h2>
    <div class="row"><input id="q" type="text" class="grow" placeholder="Search name, link or owner email" value="${esc(bizSearch)}" aria-label="Search businesses"><button class="btn small" id="csv">Export CSV</button></div>
    <div id="detail" style="margin-top:14px"></div><div class="scroll" style="margin-top:14px"><table class="tbl"><thead><tr><th>Business</th><th>Owner</th><th>Plan</th><th>Team</th><th>Calls 30d</th><th>Minutes 30d</th><th>Last call</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="8">Loading…</td></tr></tbody></table></div>
    <p><button class="btn small hidden" id="more">Load more</button></p>`;
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => { bizSearch = $('#q').value; loadBiz(true); }, 350); };
  $('#csv').onclick = () => csv('businesses.csv', bizRows);
  $('#more').onclick = () => loadBiz(false);
  loadBiz(true);
}
async function loadBiz(reset) {
  if (reset) bizRows = [];
  const rows = await api('admin_businesses', { p_search: bizSearch, p_limit: 50, p_offset: bizRows.length });
  bizRows = bizRows.concat(rows);
  $('#rows').innerHTML = bizRows.map((b) => `<tr><td><b>${esc(b.name)}</b><br><a href="/${esc(b.slug)}" target="_blank" rel="noopener">/${esc(b.slug)}</a>${b.suspended ? ' <span class="pill stop">suspended</span>' : ''}</td>
    <td>${esc(b.owner_email || '')}</td><td>${esc(b.plan)}</td><td>${b.members}</td><td>${b.calls_30d}</td><td>${b.minutes_30d}</td><td>${b.last_call ? esc(fmtTime(b.last_call)) : ''}</td>
    <td><button class="btn small" data-id="${esc(b.id)}">Manage</button></td></tr>`).join('') || '<tr><td colspan="8">No businesses found.</td></tr>';
  $$('#rows button').forEach((b) => (b.onclick = () => bizDetail(b.dataset.id)));
  $('#more').classList.toggle('hidden', rows.length < 50);
}
async function bizDetail(id) {
  const d = await api('admin_business_detail', { p_id: id });
  const b = d.business;
  $('#detail').innerHTML = `<div class="detail"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(b.name)} <span class="muted">/${esc(b.slug)}</span></h3><button class="btn small ghost" id="close">Close</button></div>
    <p class="muted">Created ${esc(fmtTime(b.created_at))} · ${d.calls_total} calls in total · ${d.calls_30d} in 30 days (${d.answered_30d} answered) · ${d.recordings} recordings · ${d.messages_new} unread messages · ${d.open_invites} open invites</p>
    <div class="row" style="align-items:flex-start">
      <div class="grow"><label for="dp">Plan</label><select id="dp">${plans.map((p) => `<option value="${esc(p.code)}" ${p.code === b.plan ? 'selected' : ''}>${esc(p.name)} (${money(p.price_usd)})</option>`).join('')}</select>
        <label class="check"><input type="checkbox" id="ds" ${b.suspended ? 'checked' : ''}> Suspend this call line (callers cannot reach it)</label></div>
      <div class="grow"><label for="dn">Private admin note</label><textarea id="dn" maxlength="1000">${esc(b.admin_note || '')}</textarea></div></div>
    <p><button class="btn dark" id="dsave">Save changes</button></p>
    <h3>Team</h3><div class="list">${d.members.map((m) => `<div class="item"><span><b>${esc(m.name)}</b> · ${esc(m.email)} · ${esc(m.role)}${m.banned ? ' · <span class="pill stop">blocked</span>' : ''}<br><small class="muted">Last sign-in ${m.last_sign_in_at ? esc(fmtTime(m.last_sign_in_at)) : 'never'}</small></span>${m.role !== 'owner' ? `<button class="btn small ghost" data-rm="${esc(m.user_id)}">Remove from team</button>` : ''}</div>`).join('')}</div>
    <h3 style="margin-top:16px">Recent calls</h3><div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>From</th><th>Status</th><th>Wait (s)</th><th>Length (s)</th><th>Rating</th></tr></thead><tbody>${d.recent_calls.map((c) => `<tr><td>${esc(fmtTime(c.created_at))}</td><td>${esc(c.source || '')}</td><td>${esc(c.status)}</td><td>${val(c.wait_seconds)}</td><td>${val(c.duration_seconds)}</td><td>${c.rating ? '★'.repeat(c.rating) : ''}</td></tr>`).join('') || '<tr><td colspan="6">No calls yet.</td></tr>'}</tbody></table></div>
    <div class="danger"><b>Delete this business</b><p class="muted" style="margin:.3em 0">Removes its team links, calls, messages and invites for good. Recording and voice files stay in Supabase Storage until you delete them there. Type the link name <b>${esc(b.slug)}</b> to confirm.</p>
      <div class="row"><input id="dc" type="text" aria-label="Type the link name to confirm" class="grow"><button class="btn stop" id="ddel">Delete business</button></div></div></div>`;
  $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#close').onclick = () => { $('#detail').innerHTML = ''; };
  $('#dsave').onclick = async () => { await api('admin_set_business', { p_id: id, p_plan: $('#dp').value, p_suspended: $('#ds').checked, p_note: $('#dn').value }); toast('Saved'); loadBiz(true); };
  $$('[data-rm]').forEach((x) => (x.onclick = async () => { if (confirm('Remove this person from the business?')) { await api('admin_remove_member', { p_business: id, p_user: x.dataset.rm }); bizDetail(id); } }));
  $('#ddel').onclick = async () => { await api('admin_delete_business', { p_id: id, p_confirm_slug: $('#dc').value }); toast('Business deleted'); $('#detail').innerHTML = ''; loadBiz(true); };
}

// ---------------- Users ----------------
let userRows = [], userSearch = '';
async function users() {
  $('#panel').innerHTML = `<h2>Users</h2>
    <div class="row"><input id="q" type="text" class="grow" placeholder="Search email, business or link" value="${esc(userSearch)}" aria-label="Search users"><button class="btn small" id="csv">Export CSV</button></div>
    <div class="scroll" style="margin-top:14px"><table class="tbl"><thead><tr><th>Email</th><th>Business</th><th>Role</th><th>Joined</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="7">Loading…</td></tr></tbody></table></div>
    <p><button class="btn small hidden" id="more">Load more</button></p>`;
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => { userSearch = $('#q').value; loadUsers(true); }, 350); };
  $('#csv').onclick = () => csv('users.csv', userRows);
  $('#more').onclick = () => loadUsers(false);
  loadUsers(true);
}
async function loadUsers(reset) {
  if (reset) userRows = [];
  const rows = await api('admin_users', { p_search: userSearch, p_limit: 50, p_offset: userRows.length });
  userRows = userRows.concat(rows);
  $('#rows').innerHTML = userRows.map((u) => `<tr><td>${esc(u.email)}${u.is_admin ? ' <span class="pill warn">admin</span>' : ''}</td><td>${u.business_name ? esc(u.business_name) + '<br><small class="muted">/' + esc(u.slug) + '</small>' : '<span class="muted">none</span>'}</td><td>${esc(u.role || '')}</td>
    <td>${esc(fmtTime(u.created_at))}</td><td>${u.last_sign_in_at ? esc(fmtTime(u.last_sign_in_at)) : 'never'}</td>
    <td>${u.banned ? '<span class="pill stop">blocked</span>' : u.email_confirmed_at ? '<span class="pill go">ok</span>' : '<span class="pill">unconfirmed</span>'}</td>
    <td>${u.is_admin ? '' : `<div class="row"><button class="btn small ghost" data-ban="${esc(u.user_id)}" data-to="${u.banned ? 0 : 1}">${u.banned ? 'Unblock' : 'Block'}</button><button class="btn small ghost" data-del="${esc(u.user_id)}" data-email="${esc(u.email)}">Delete</button></div>`}</td></tr>`).join('') || '<tr><td colspan="7">No users found.</td></tr>';
  $$('[data-ban]').forEach((b) => (b.onclick = async () => { await api('admin_set_user_ban', { p_user: b.dataset.ban, p_ban: b.dataset.to === '1' }); toast(b.dataset.to === '1' ? 'User blocked. They are signed out within about an hour.' : 'User unblocked'); loadUsers(true); }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    const e = prompt('Delete this account for good? Type the email address to confirm:\n' + b.dataset.email);
    if (e == null) return;
    await api('admin_delete_user', { p_user: b.dataset.del, p_confirm_email: e }); toast('User deleted'); loadUsers(true);
  }));
  $('#more').classList.toggle('hidden', rows.length < 50);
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
  $('#rows').innerHTML = rows.map((r) => `<tr><td>${esc(fmtTime(r.created_at))}</td><td><b>${esc(r.business)}</b></td><td>${contactLinks(r.contact)}</td><td>${esc(r.business_type || '')}</td><td>${esc(r.team_size || '')}</td><td>${esc(r.calls_per_week || '')}</td><td>${esc(r.budget || '')}</td><td>${esc(r.src || '')}</td><td><button class="btn small ghost" data-del="${esc(r.id)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="9">No entries yet.</td></tr>';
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
  $('#panel').innerHTML = `<h2>Platform settings</h2>
    <form id="sa" class="card"><h3>Announcement banner</h3><p class="muted">Shown at the top of every business's app. Leave empty to hide it. Use it for maintenance or news.</p>
      <label for="an" class="sr">Announcement</label><textarea id="an" maxlength="300">${esc(st.announcement)}</textarea><p><button class="btn dark">Save announcement</button></p></form>
    <form id="ss" class="card" style="margin-top:16px"><h3>New sign-ups</h3>
      <label class="check"><input type="checkbox" id="so" ${st.signups_open ? 'checked' : ''}> Allow new businesses to be created</label><p class="muted">Turn off to pause growth, for example during a big update. Existing businesses keep working.</p><p><button class="btn dark">Save</button></p></form>`;
  $('#sa').onsubmit = async (e) => { e.preventDefault(); await api('admin_set_setting', { p_key: 'announcement', p_value: $('#an').value.trim() }); toast('Announcement saved'); };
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
