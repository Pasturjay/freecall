// Caller-side helpers: steps from the agent, view-only screen sharing with consent, screenshots, and sound fixes.
import { $, $$, esc, toast, listMics, micStream, retryPlay, canShareScreen, shrinkImage } from './lib.js';

export function createCallerAssist(getPeer) {
  const S = { sharing: false, heard: false, asked: false };
  const peer = () => getPeer();
  const can = canShareScreen();

  const html = () => `
  <div class="as-card hidden" id="csSteps"><b id="csTitle">Steps from the agent</b><ol class="csteps" id="csList"></ol><small class="muted">Tick each step when you finish it.</small></div>
  <div class="as-card hidden" id="csAsk"></div>
  <details class="as-card" id="csShare"><summary><b>Share your screen or send a photo</b></summary>
    <p class="muted" style="margin:.3em 0 8px">The agent can only look. They cannot click, type or control anything on your device, and nothing is recorded. You can stop at any time. Before you start, close anything that shows your PIN, password, one-time code or card number.</p>
    <div class="row">${can ? '<button class="btn" id="csGo">Share my screen</button>' : ''}<label class="btn ${can ? 'ghost' : ''}" style="cursor:pointer">Send a screenshot or photo<input id="csFile" type="file" accept="image/*" class="sr"></label></div>
    ${can ? '' : '<p class="muted" style="margin:8px 0 0">Phones cannot share the screen from a browser. Take a screenshot with your phone buttons, then send it here.</p>'}
    <p class="muted" id="csMsg" style="margin:8px 0 0"></p></details>
  <div class="sharebar hidden" id="csBar"><span><i></i> Your screen is being shared (view only)</span><button class="btn small stop" id="csStop">Stop sharing</button></div>
  <details class="as-card" id="csSound"><summary><b>Sound problems?</b> <span class="muted" id="csHeard"></span></summary>
    <p class="muted" style="margin:.4em 0">If you cannot hear the agent, or they cannot hear you, try these.</p>
    <div class="row"><button class="btn small" id="csRe">Reconnect sound</button><button class="btn small" id="csPlay">Turn on call sound</button></div>
    <label for="csMic">Microphone</label><select id="csMic"></select></details>`;

  const msg = (t) => { const e = $('#csMsg'); if (e) e.textContent = t; };

  const startShare = async () => {
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 12 }, audio: false });
      await peer().startShare(s); S.sharing = true;
      $('#csBar').classList.remove('hidden'); $('#csAsk').classList.add('hidden'); msg('Sharing. Tap Stop sharing when you are done.');
      s.getVideoTracks()[0].addEventListener('ended', () => { S.sharing = false; $('#csBar') && $('#csBar').classList.add('hidden'); msg('Sharing stopped.'); });
    } catch (e) {
      msg(e && e.name === 'NotAllowedError' ? 'You chose not to share.' : 'Could not start sharing.');
      peer().ctl({ k: 'share-no', why: 'declined' });
    }
  };
  const stopShare = async () => { await peer().stopShare(); S.sharing = false; $('#csBar').classList.add('hidden'); msg('Sharing stopped.'); };
  const sendShot = async (file) => {
    if (!file) return;
    msg('Sending…');
    try { await peer().sendImage(await shrinkImage(file)); msg('Sent. The agent can see it now.'); $('#csAsk').classList.add('hidden'); }
    catch (e) { msg(e.message || 'Could not send that picture.'); }
  };

  const ask = (kind) => {
    const box = $('#csAsk'); if (!box) return;
    box.classList.remove('hidden'); box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); try { navigator.vibrate && navigator.vibrate(120); } catch { /* ignore */ }
    if (kind === 'share' && can) {
      box.innerHTML = `<b>The agent would like to see your screen</b><p class="muted" style="margin:.3em 0 8px">They can only look. They cannot control your device. You choose what to share and can stop at any time.</p><div class="row"><button class="btn go" id="csYes">Share my screen</button><button class="btn ghost" id="csNo">Not now</button></div>`;
      $('#csYes').onclick = startShare; $('#csNo').onclick = () => { box.classList.add('hidden'); getPeer().ctl({ k: 'share-no', why: 'declined' }); };
    } else {
      if (kind === 'share') getPeer().ctl({ k: 'share-no', why: 'unsupported' });
      box.innerHTML = `<b>The agent would like a screenshot</b><p class="muted" style="margin:.3em 0 8px">Take a screenshot of what you see, then choose it here. You can also take a photo of the screen.</p><label class="btn go" style="cursor:pointer">Choose a screenshot or photo<input type="file" accept="image/*" class="sr" id="csFile2"></label> <button class="btn ghost" id="csNo">Not now</button>`;
      $('#csFile2').onchange = (e) => sendShot(e.target.files[0]); $('#csNo').onclick = () => box.classList.add('hidden');
    }
  };

  const renderSteps = (m) => {
    $('#csSteps').classList.remove('hidden'); $('#csTitle').textContent = m.title || 'Steps from the agent';
    $('#csList').innerHTML = m.steps.map((s) => `<li><label><input type="checkbox" data-id="${esc(s.id)}"> <span>${esc(s.t)}</span></label></li>`).join('');
    $$('#csList input').forEach((c) => (c.onchange = () => { c.closest('li').classList.toggle('done', c.checked); getPeer().ctl({ k: 'step', id: c.dataset.id, done: c.checked }); }));
    $('#csSteps').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); try { navigator.vibrate && navigator.vibrate(80); } catch { /* ignore */ }
  };

  const mount = async () => {
    if ($('#csGo')) $('#csGo').onclick = startShare;
    $('#csFile').onchange = (e) => sendShot(e.target.files[0]);
    $('#csStop').onclick = stopShare;
    $('#csRe').onclick = () => { peer().reconnectAudio(); retryPlay(); toast('Reconnecting sound…'); };
    $('#csPlay').onclick = () => { retryPlay(); toast('Sound turned on.'); };
    const mics = await listMics();
    const cur = peer().localStream.getAudioTracks()[0] && peer().localStream.getAudioTracks()[0].getSettings().deviceId;
    $('#csMic').innerHTML = mics.map((m, i) => `<option value="${esc(m.deviceId)}" ${m.deviceId === cur ? 'selected' : ''}>${esc(m.label || 'Microphone ' + (i + 1))}</option>`).join('') || '<option>Default microphone</option>';
    $('#csMic').onchange = async () => { try { await peer().replaceMic(await micStream($('#csMic').value)); toast('Microphone switched.'); } catch { toast('Could not switch microphone.'); } };
  };

  const onCtl = (m) => {
    if (m.k === 'share?') ask('share');
    else if (m.k === 'shot?') ask('shot');
    else if (m.k === 'share-stop' && S.sharing) stopShare();
    else if (m.k === 'steps' && Array.isArray(m.steps)) renderSteps(m);
    else if (m.k === 'play') retryPlay();
  };

  // Returns text for the warning line, or '' when all is well.
  const onStats = (st) => {
    const set = (id, v) => { const e = $('#' + id + ' i'); if (e) e.style.transform = 'scaleX(' + Math.min(1, (v || 0) * 4) + ')'; };
    set('lvR', st.inLevel); set('lvL', st.muted ? 0 : st.outLevel);
    if (st.outLevel > 0.02 && st.remote && st.remote.inLevel > 0.01) S.heard = true;
    const h = $('#csHeard'); if (h) h.textContent = S.heard ? '· the agent can hear you' : '';
    if (st.blocked || st.weCannotHear) retryPlay();
    if (st.theyCannotHear) return 'The agent may not be hearing you. Open “Sound problems?” below and tap Reconnect sound.';
    if (st.blocked) return 'Your phone is blocking the agent’s voice. Tap the yellow “Turn on call sound” button.';
    if (st.weCannotHear) return 'You may not be hearing the agent. Raise your volume, then open “Sound problems?” and tap Reconnect sound.';
    if (st.micSilent) return 'We cannot hear your microphone. Check it is not muted, or choose another one under “Sound problems?”.';
    return '';
  };
  return { html, mount, onCtl, onStats };
}
