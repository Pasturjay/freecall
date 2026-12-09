// Agent-side helpers for a live call: sound check, view-only screen panel, guide steps, AI suggestions and the resolution record.
import { sb, $, $$, esc, toast, listMics, micStream, aiEnabled, aiCall } from './lib.js';
import { verticalFor, OUTCOMES } from './playbooks.js';

const uid = () => Math.random().toString(36).slice(2, 8);

export function createAssist(a, biz, hooks = {}) {
  const V = verticalFor(biz.org_type);
  const S = { steps: [], sent: false, category: '', heardOk: false, listenOk: false, shareSecs: 0, shareT0: 0, shots: 0, aiUsed: false, shared: false, lastStats: null, lightbox: null };
  const peer = () => a.peer;

  const html = () => `
  <div class="as-card" id="asSound"><div class="row" style="justify-content:space-between"><b>Sound check</b><span class="pill" id="asConn">Connecting…</span></div>
    <div class="as-line" id="asHear">Caller hears you: checking, please speak</div>
    <div class="as-line" id="asListen">You hear the caller: checking</div>
    <p class="warn2 hidden" id="asWarn"></p>
    <div class="row" style="margin-top:8px"><select id="asMic" aria-label="Microphone" style="width:auto;max-width:100%"></select><button class="btn small" id="asRe">Reconnect sound</button></div>
    <small class="muted" id="asTurn"></small></div>

  <div class="as-card" id="asView"><b>Screen view <span class="pill go">view only</span></b>
    <p class="muted" style="margin:.3em 0 8px">Ask the caller to show their screen. You can only look. You cannot click, type or control anything on their device. Nothing is recorded.</p>
    <div class="row"><button class="btn small" id="asAskShare">Ask to see their screen</button><button class="btn small" id="asAskShot">Ask for a screenshot</button><button class="btn small ghost hidden" id="asStopShare">Ask them to stop</button></div>
    <p class="muted" id="asViewMsg" style="margin:8px 0 0"></p>
    <div class="sv hidden" id="asVideoBox"><video id="asVideo" autoplay playsinline muted></video><button class="btn small" id="asFull">Full screen</button></div>
    <div class="shots" id="asShots"></div></div>

  <div class="as-card" id="asGuide"><b>Guide the caller step by step</b>
    <p class="warn2" style="margin:.4em 0">${esc(V.caution)}</p>
    <div class="row"><select id="asCat" aria-label="Type of problem" style="width:auto;max-width:100%"><option value="">Choose the type of problem…</option>${V.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('')}</select><button class="btn small" id="asLoad">Load starter steps</button></div>
    <div class="hidden" id="asAi" style="margin-top:8px"><label for="asAiText">Describe the problem and let AI draft the steps</label>
      <div class="row"><input id="asAiText" type="text" maxlength="400" placeholder="e.g. caller cannot see their transfer receipt" style="flex:1"><button class="btn small" id="asAiGo">Suggest steps</button></div>
      <small class="muted">Only what you type here is sent. Check every step before you send it.</small></div>
    <ol class="steps" id="asList"></ol>
    <div class="row"><input id="asNew" type="text" maxlength="220" placeholder="Add a step, then press Enter" style="flex:1"><button class="btn small" id="asAdd">Add</button></div>
    <div class="row" style="margin-top:8px"><button class="btn go small" id="asSend">Send steps to the caller</button><small class="muted" id="asSent"></small></div></div>`;

  const renderSteps = () => {
    $('#asList').innerHTML = S.steps.map((s, i) => `<li class="${s.done ? 'done' : ''}"><span class="n">${i + 1}</span><input type="text" value="${esc(s.t)}" data-i="${i}" maxlength="220" aria-label="Step ${i + 1}"><span class="tick" title="${s.done ? 'The caller ticked this' : ''}">${s.done ? '✓' : ''}</span><button class="btn small ghost" data-x="${i}" aria-label="Remove step ${i + 1}">×</button></li>`).join('') || '<li class="muted">No steps yet. Load starter steps or add your own.</li>';
    $$('#asList input').forEach((x) => (x.oninput = () => { S.steps[+x.dataset.i].t = x.value; S.sent = false; $('#asSent').textContent = ''; }));
    $$('#asList [data-x]').forEach((x) => (x.onclick = () => { S.steps.splice(+x.dataset.x, 1); S.sent = false; renderSteps(); }));
  };
  const addStep = (t) => { t = String(t || '').trim(); if (!t) return; S.steps.push({ id: uid(), t: t.slice(0, 220), done: false }); S.sent = false; renderSteps(); };

  const mount = async () => {
    renderSteps();
    $('#asNew').onkeydown = (e) => { if (e.key === 'Enter') { addStep(e.target.value); e.target.value = ''; } };
    $('#asAdd').onclick = () => { addStep($('#asNew').value); $('#asNew').value = ''; };
    $('#asCat').onchange = () => { S.category = $('#asCat').value; };
    $('#asLoad').onclick = () => {
      const c = V.categories.find((x) => x.id === $('#asCat').value); if (!c) return toast('Choose the type of problem first.');
      S.category = c.id; S.steps = c.steps.map((t) => ({ id: uid(), t, done: false })); S.sent = false; renderSteps();
    };
    $('#asSend').onclick = () => {
      if (!S.steps.length) return toast('Add at least one step first.');
      peer().ctl({ k: 'steps', title: (V.categories.find((x) => x.id === S.category) || {}).label || 'Steps to follow', steps: S.steps.map(({ id, t }) => ({ id, t })) });
      S.sent = true; $('#asSent').textContent = 'Sent. You will see a tick when the caller finishes a step.';
    };
    $('#asAskShare').onclick = () => { peer().ctl({ k: 'share?' }); msg('Request sent. The caller chooses whether to share.'); };
    $('#asAskShot').onclick = () => { peer().ctl({ k: 'shot?' }); msg('Asked for a screenshot.'); };
    $('#asStopShare').onclick = () => { peer().ctl({ k: 'share-stop' }); };
    $('#asFull').onclick = () => { const v = $('#asVideo'); (v.requestFullscreen || v.webkitRequestFullscreen || (() => {})).call(v); };
    $('#asRe').onclick = () => { peer().reconnectAudio(); toast('Reconnecting sound…'); };
    $('#asMic').onchange = async () => {
      try { const s = await micStream($('#asMic').value); await peer().replaceMic(s); a.stream = s; hooks.onMicSwap && hooks.onMicSwap(s); toast('Microphone switched.'); }
      catch { toast('Could not switch microphone.'); }
    };
    const mics = await listMics();
    const cur = a.stream && a.stream.getAudioTracks()[0] && a.stream.getAudioTracks()[0].getSettings().deviceId;
    $('#asMic').innerHTML = mics.map((m, i) => `<option value="${esc(m.deviceId)}" ${m.deviceId === cur ? 'selected' : ''}>${esc(m.label || 'Microphone ' + (i + 1))}</option>`).join('') || '<option>Default microphone</option>';
    if (await aiEnabled()) {
      $('#asAi').classList.remove('hidden');
      $('#asAiGo').onclick = async () => {
        const text = $('#asAiText').value.trim(); if (text.length < 4) return toast('Describe the problem first.');
        const b = $('#asAiGo'); b.disabled = true; b.textContent = 'Thinking…';
        try {
          const r = await aiCall('steps', { vertical: biz.org_type || 'other', category: ((V.categories.find((x) => x.id === S.category) || {}).label) || '', text });
          S.steps = r.steps.map((t) => ({ id: uid(), t, done: false })); S.sent = false; S.aiUsed = true; renderSteps();
          toast(r.caution ? r.caution : 'Steps drafted. Please check them.', 5000);
        } catch (e) { toast(e.message, 5000); }
        b.disabled = false; b.textContent = 'Suggest steps';
      };
    }
  };

  const msg = (t) => { const e = $('#asViewMsg'); if (e) e.textContent = t; };
  const line = (id, ok, text) => { const e = $('#' + id); if (!e) return; e.textContent = text; e.className = 'as-line ' + (ok === true ? 'ok' : ok === false ? 'bad' : ''); };

  const onStats = (st) => {
    S.lastStats = st;
    if (!$('#asHear')) return;
    const pill = $('#asConn');
    pill.textContent = st.conn === 'relay' ? 'Relayed connection' : st.conn === 'local' ? 'Same network' : st.conn ? 'Direct connection' : 'Connecting…';
    pill.className = 'pill ' + (st.conn ? 'go' : '');
    $('#asTurn').textContent = !st.hasTurn && st.conn !== 'relay' ? 'No relay server is set up, so callers on some mobile networks may not connect. See the setup notes.' : '';
    if (st.outLevel > 0.02 && st.remote && st.remote.inLevel > 0.01) S.heardOk = true;
    if (st.inLevel > 0.01) S.listenOk = true;
    if (st.theyCannotHear) { S.heardOk = false; line('asHear', false, 'Caller cannot hear you'); }
    else if (st.remote && st.remote.playing === false) line('asHear', false, 'Caller’s phone is blocking the sound');
    else line('asHear', S.heardOk ? true : null, S.heardOk ? 'Caller hears you' : 'Caller hears you: checking, please speak');
    if (st.weCannotHear) line('asListen', false, 'You cannot hear the caller');
    else line('asListen', S.listenOk ? true : null, S.listenOk ? 'You hear the caller' : 'You hear the caller: waiting for them to speak');
    const w = $('#asWarn'); let t = '';
    if (st.theyCannotHear) t = 'Your voice is not reaching the caller. Tap Reconnect sound. If that does not help, choose another microphone above.';
    else if (st.remote && st.remote.playing === false) t = 'The caller’s phone is blocking sound. Ask them to tap “Turn on call sound” on their screen.';
    else if (st.micSilent) t = 'Your microphone is silent. Choose another microphone above or check it is not muted in your system settings.';
    else if (st.weCannotHear || st.blocked) t = 'You may not be hearing the caller. Tap the yellow sound button, check your volume, then tap Reconnect sound.';
    w.textContent = t; w.classList.toggle('hidden', !t);
    const set = (id, v) => { const e = $('#' + id + ' i'); if (e) e.style.transform = 'scaleX(' + Math.min(1, (v || 0) * 4) + ')'; };
    set('lvR', st.inLevel); set('lvL', st.muted ? 0 : st.outLevel);
  };

  const onVideo = (stream) => {
    const v = $('#asVideo'); if (!v) return;
    v.srcObject = stream; v.play().catch(() => {});
    $('#asVideoBox').classList.remove('hidden'); $('#asStopShare').classList.remove('hidden');
    S.shared = true; if (!S.shareT0) S.shareT0 = Date.now(); msg('The caller is sharing their screen. You can only view it.');
  };
  const endShareView = () => {
    if (S.shareT0) { S.shareSecs += Math.round((Date.now() - S.shareT0) / 1000); S.shareT0 = 0; }
    const v = $('#asVideo'); if (v) v.srcObject = null;
    if ($('#asVideoBox')) { $('#asVideoBox').classList.add('hidden'); $('#asStopShare').classList.add('hidden'); }
  };
  const lightbox = (url) => {
    const o = document.createElement('div'); o.className = 'lightbox'; o.innerHTML = `<img src="${url}" alt="Screenshot from the caller"><button class="btn">Close</button>`;
    o.onclick = () => o.remove(); document.body.appendChild(o);
  };
  const onCtl = (m) => {
    if (m.k === 'share' && m.on === false) { endShareView(); msg('The caller stopped sharing.'); }
    else if (m.k === 'share-no') msg(m.why === 'unsupported' ? 'Their device cannot share its screen. Ask for a screenshot instead.' : 'The caller chose not to share. You can ask for a screenshot instead.');
    else if (m.k === 'step') { const s = S.steps.find((x) => x.id === m.id); if (s) { s.done = !!m.done; if ($('#asList')) renderSteps(); } }
    else if (m.k === 'img') {
      S.shots++; const url = URL.createObjectURL(m.blob);
      $('#asShots').insertAdjacentHTML('afterbegin', `<img src="${url}" alt="Screenshot ${S.shots} from the caller" class="shot">`);
      $('#asShots img').onclick = () => lightbox(url); lightbox(url); msg('Screenshot received. Tap it to enlarge.');
    }
  };

  // What gets saved with the call record.
  const media = () => { const p = peer(), f = (p && p.ever) || {}; return { conn: (p && p.conn) || null, turn: !!(p && p.hasTurn), theyCannotHear: !!f.theyCannotHear, weCannotHear: !!f.weCannotHear, theyBlocked: !!f.theyBlocked, micSilent: !!f.micSilent, shareSecs: S.shareSecs + (S.shareT0 ? Math.round((Date.now() - S.shareT0) / 1000) : 0) }; };
  const snapshot = () => ({ category: S.category ? (V.categories.find((x) => x.id === S.category) || {}).label : '', steps: S.steps.map((s) => ({ t: s.t, done: !!s.done })), media: media(), screen_shared: S.shared, screenshots: S.shots, ai_used: S.aiUsed });
  return { html, mount, onStats, onVideo, onCtl, snapshot, V, S, endShareView };
}

// ---- The record form shown after a call ends ----
export function showResolution(box, callId, snap, notes, biz, done) {
  const V = verticalFor(biz.org_type);
  const cats = V.categories.map((c) => c.label);
  let aiUsed = !!snap.ai_used, tags = [];
  box.innerHTML = `<div class="active" style="margin-top:14px"><b>Record how this call went</b>
    <p class="muted" style="margin:.3em 0 8px">This stays with the call so your team can see what was done and how it ended.</p>
    <label for="rcCat">Type of problem</label><select id="rcCat"><option value="">Not set</option>${cats.map((c) => `<option ${c === snap.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <label>How did it end?</label><div class="chips" id="rcOut">${OUTCOMES.map(([k, l]) => `<button class="chip" data-o="${k}" type="button">${l}</button>`).join('')}</div>
    <label for="rcSum">Summary</label><textarea id="rcSum" maxlength="4000" placeholder="What was the problem, what did you do, and how did it end?">${esc(notes || '')}</textarea>
    <div class="row hidden" id="rcAiRow"><button class="btn small" id="rcAi" type="button">Write the summary with AI</button><small class="muted">Uses your notes and the steps you sent. Check it before saving.</small></div>
    <small class="muted">${snap.steps.length} step${snap.steps.length === 1 ? '' : 's'} sent${snap.screen_shared ? ' · screen viewed' : ''}${snap.screenshots ? ' · ' + snap.screenshots + ' screenshot' + (snap.screenshots === 1 ? '' : 's') : ''}</small>
    <div class="row" style="margin-top:10px"><button class="btn go" id="rcSave">Save record</button><button class="btn ghost" id="rcSkip">Skip for now</button></div></div>`;
  let outcome = '';
  $$('#rcOut .chip').forEach((c) => (c.onclick = () => { outcome = c.dataset.o; $$('#rcOut .chip').forEach((x) => x.classList.toggle('on', x === c)); }));
  aiEnabled().then((on) => { if (on && $('#rcAiRow')) $('#rcAiRow').classList.remove('hidden'); });
  $('#rcAi').onclick = async () => {
    const b = $('#rcAi'); b.disabled = true; b.textContent = 'Writing…';
    try {
      const r = await aiCall('summary', { vertical: biz.org_type || 'other', categories: cats, notes: ($('#rcSum').value || notes || ''), steps: snap.steps.map((s) => s.t), outcome, screen: snap.screen_shared || snap.screenshots > 0 });
      $('#rcSum').value = r.summary + (r.follow_up ? '\n\nFollow-up: ' + r.follow_up : ''); tags = r.tags || []; aiUsed = true;
      if (r.category && cats.includes(r.category) && !$('#rcCat').value) $('#rcCat').value = r.category;
    } catch (e) { toast(e.message, 5000); }
    b.disabled = false; b.textContent = 'Write the summary with AI';
  };
  const save = async (skip) => {
    const data = { ...snap, category: $('#rcCat').value || snap.category || '', outcome: skip ? 'pending' : outcome || 'pending', summary: $('#rcSum').value.trim(), tags, ai_used: aiUsed };
    if (!skip && !outcome) return toast('Choose how the call ended.');
    const { error } = await sb.rpc('save_resolution', { p_call: callId, p_data: data });
    if (error) return toast('Could not save: ' + error.message, 5000);
    box.innerHTML = ''; toast(skip ? 'Saved as pending.' : 'Record saved.'); done && done();
  };
  $('#rcSave').onclick = () => save(false);
  $('#rcSkip').onclick = () => save(true);
  return { saveSilently: () => sb.rpc('save_resolution', { p_call: callId, p_data: { ...snap, outcome: 'pending', summary: ($('#rcSum') && $('#rcSum').value.trim()) || notes || '' } }) };
}
