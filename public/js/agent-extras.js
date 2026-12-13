// Agent app extras: department routing for the queue, and caller history + follow-ups while on a call.
import { sb, esc, fmtTime, fmtDur, toast } from './lib.js';
let myDepts = null, uid = null;
async function loadDepts() {
  if (myDepts) return myDepts;
  const { data: { session } } = await sb.auth.getSession(); uid = session && session.user.id;
  const { data } = uid ? await sb.from('member_departments').select('department_id').eq('user_id', uid) : { data: [] };
  myDepts = new Set((data || []).map((r) => r.department_id)); return myDepts;
}
// Agents in a department only ring for that department's callers. Agents with no department take every call.
window.fcRoute = async (list) => {
  const mine = await loadDepts(); if (!mine.size || !list.length) return list;
  const { data } = await sb.from('calls').select('id,department_id').in('id', list.map((c) => c.id));
  const dep = new Map((data || []).map((r) => [r.id, r.department_id]));
  return list.filter((c) => { const d = dep.get(c.id); return !d || mine.has(d); });
};
function box() {
  let b = document.getElementById('fcctx');
  if (!b) { const ab = document.getElementById('activeBox'); if (!ab) return null; b = document.createElement('div'); b.id = 'fcctx'; b.className = 'card'; b.style.margin = '12px 0'; ab.insertAdjacentElement('afterend', b); }
  return b;
}
window.fcActive = async (callId) => {
  const b = box(); if (!b) return;
  if (!callId) { b.remove(); return; }
  const { data, error } = await sb.rpc('caller_context', { p_call_id: callId });
  if (error || !data) { b.remove(); return; }
  const cu = data.customer || {}, calls = data.calls || [], fu = data.follow_ups || [];
  b.innerHTML = `<b>${calls.length ? 'Returning caller' : 'New caller'}</b>${cu.name ? ' · ' + esc(cu.name) : ''}${cu.phone ? ' · ' + esc(cu.phone) : ''}
    <p class="muted" style="margin:.3em 0">${cu.call_count || 1} call${(cu.call_count || 1) === 1 ? '' : 's'} so far</p>
    ${fu.length ? '<p style="margin:.4em 0"><b>Open follow-ups</b></p>' + fu.map((f) => `<div class="item"><span>${esc(f.text)}${f.due_at ? ' (due ' + esc(fmtTime(f.due_at)) + ')' : ''}</span><button class="btn small" data-done="${esc(f.id)}">Done</button></div>`).join('') : ''}
    ${calls.length ? '<p style="margin:.6em 0 .2em"><b>Earlier calls</b></p>' + calls.map((c) => `<div class="item muted"><span>${esc(fmtTime(c.created_at))}${c.department ? ' · ' + esc(c.department) : ''} · ${c.duration_seconds ? esc(fmtDur(c.duration_seconds)) : esc(c.status)}${c.rating ? ' · ' + c.rating + '/5' : ''}${c.notes ? '<br>' + esc(c.notes.slice(0, 160)) : ''}</span></div>`).join('') : ''}
    <p style="margin:.8em 0 .3em"><b>Customer notes</b></p><textarea id="cuNotes" rows="2" style="width:100%">${esc(cu.notes || '')}</textarea>
    <p style="margin:.6em 0 .3em"><b>Add a follow-up</b></p><div class="row"><input id="fuText" maxlength="500" placeholder="e.g. Call back about the refund" style="flex:1"><input id="fuDue" type="date"><button class="btn small" id="fuAdd">Add</button></div>`;
  b.onclick = async (e) => { const d = e.target.closest('[data-done]'); if (d) { await sb.from('follow_ups').update({ done: true, done_at: new Date().toISOString() }).eq('id', d.dataset.done); d.closest('.item').remove(); } };
  const n = b.querySelector('#cuNotes'); if (n && cu.id) n.onblur = async () => { await sb.from('customers').update({ notes: n.value.slice(0, 2000) }).eq('id', cu.id); };
  const add = b.querySelector('#fuAdd'); if (add && cu.id) add.onclick = async () => {
    const t = b.querySelector('#fuText').value.trim(), due = b.querySelector('#fuDue').value; if (!t) return;
    const { data: me } = await sb.auth.getSession();
    const { error: e2 } = await sb.from('follow_ups').insert({ business_id: cu.business_id, customer_id: cu.id, call_id: callId, text: t, due_at: due ? new Date(due).toISOString() : null, created_by: me.session.user.id });
    if (e2) return toast(e2.message); b.querySelector('#fuText').value = ''; toast('Follow-up saved');
  };
};
