// WebRTC call between a customer and an agent. Signalling goes over Supabase Realtime Broadcast.
// Besides voice, one data channel carries: audio health reports, guide steps, screen-view requests and screenshots.
// Screen sharing is view only: the customer sends video, the agent only receives it and can never control anything.
import { sb, getIceServers, banner, retryPlay, lowData } from './lib.js';

const now = () => Date.now();
const defaultPlaying = () => { const a = typeof document !== 'undefined' && document.getElementById('remote'); return a ? !a.paused && !!a.srcObject : true; };

// Pulls levels and the connection type out of getStats(). No WebAudio is used anywhere, because creating
// AudioContexts on a phone can silence or mute call audio.
function readStats(report, prev) {
  const o = { inBytes: 0, outBytes: 0, inE: null, inD: null, inL: null, outE: null, outD: null, outL: null, conn: null };
  let pairId = null; const byId = {};
  report.forEach((r) => {
    byId[r.id] = r;
    if (r.type === 'inbound-rtp' && r.kind === 'audio') {
      o.inBytes += r.bytesReceived || 0;
      if (r.totalAudioEnergy != null) { o.inE = (o.inE || 0) + r.totalAudioEnergy; o.inD = (o.inD || 0) + (r.totalSamplesDuration || 0); }
      if (r.audioLevel != null) o.inL = Math.max(o.inL || 0, r.audioLevel);
    } else if (r.type === 'outbound-rtp' && r.kind === 'audio') o.outBytes += r.bytesSent || 0;
    else if (r.type === 'media-source' && r.kind === 'audio') {
      if (r.totalAudioEnergy != null) { o.outE = (o.outE || 0) + r.totalAudioEnergy; o.outD = (o.outD || 0) + (r.totalSamplesDuration || 0); }
      if (r.audioLevel != null) o.outL = Math.max(o.outL || 0, r.audioLevel);
    } else if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId;
  });
  let pair = pairId && byId[pairId];
  if (!pair) report.forEach((r) => { if (r.type === 'candidate-pair' && (r.selected || (r.nominated && r.state === 'succeeded'))) pair = r; });
  if (pair) {
    const l = byId[pair.localCandidateId], rm = byId[pair.remoteCandidateId];
    const types = [l && l.candidateType, rm && rm.candidateType];
    o.conn = types.includes('relay') ? 'relay' : types.every((t) => t === 'host') ? 'local' : 'direct';
  }
  const lvl = (cur, e, d, L, pe, pd) => (e != null && pe != null && d > pd ? Math.sqrt(Math.max(0, e - pe) / (d - pd)) : L != null ? L : null);
  o.inLevel = lvl(o, o.inE, o.inD, o.inL, prev.inE, prev.inD);
  o.outLevel = lvl(o, o.outE, o.outD, o.outL, prev.outE, prev.outD);
  return o;
}

export class CallPeer {
  constructor({ callId, role, localStream, onRemoteStream, onState, onHangup, onStats, onVideo, onCtl, isPlaying, onPeerAway }) {
    Object.assign(this, { callId, role, localStream, onRemoteStream, onState, onHangup, onStats, onVideo, onCtl, onPeerAway });
    this.isPlaying = isPlaying || defaultPlaying;
    this.pc = null; this.ch = null; this.dc = null; this.pending = []; this.readyTimer = null; this.lostTimer = null; this.closed = false;
    this.statsTimer = null; this.prev = {}; this.neg = false; this.negAgain = null; this.triedRestart = false;
    this.imgs = {}; this.remote = null; this.conn = null; this.hasTurn = false; this.shareSender = null;
    this.badOut = 0; this.badIn = 0; this.outPeak = 0; this.connectedAt = 0; this.tick = 0; this.maxIn = 0; this.maxOut = 0;
    this.flags = { theyCannotHear: false, weCannotHear: false, theyBlocked: false, blocked: false, micSilent: false };
    this.ever = { theyCannotHear: false, weCannotHear: false, theyBlocked: false, micSilent: false };
    this.relayOnly = typeof location !== 'undefined' && new URLSearchParams(location.search).get('relay') === '1';
  }

  async start() {
    this.ice = await getIceServers();
    this.hasTurn = this.ice.some((s) => [].concat(s.urls).some((u) => /^turns?:/i.test(u)));
    this.ch = sb.channel('call-' + this.callId, { config: { broadcast: { self: false } } });
    this.ch.on('broadcast', { event: 'sig' }, ({ payload }) => this.onSignal(payload).catch((e) => console.warn('signal', e)));
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Could not reach the call server. Check your connection.')), 10000);
      this.ch.subscribe((st) => {
        if (st === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') { clearTimeout(t); reject(new Error('Could not reach the call server.')); }
      });
    });
    this.installLifecycle();
    if (this.role === 'agent') {
      this.send({ t: 'ready' });
      this.readyTimer = setInterval(() => this.send({ t: 'ready' }), 1500);
    }
  }

  send(m) { if (this.ch && !this.closed) this.ch.send({ type: 'broadcast', event: 'sig', payload: m }); }

  // The caller (offerer) adds its microphone straight away. The agent (answerer) attaches its microphone to the
  // caller's audio line after reading the offer, so a second, unused audio line can never swallow its voice.
  makePc(addTracks = true) {
    const pc = new RTCPeerConnection({ iceServers: this.ice, iceTransportPolicy: this.relayOnly ? 'relay' : 'all', bundlePolicy: 'max-bundle' });
    if (addTracks) this.localStream.getTracks().forEach((t) => pc.addTrack(t, this.localStream));
    if (lowData()) setTimeout(() => { try { pc.getSenders().forEach((s) => { if (s.track && s.track.kind === 'audio') { const p = s.getParameters(); p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}]; p.encodings[0].maxBitrate = 16000; s.setParameters(p).catch(() => {}); } }); } catch { /* ignore */ } }, 0);
    if (this.role === 'customer') this.setupDc(pc.createDataChannel('fc', { ordered: true }));
    else pc.ondatachannel = (e) => this.setupDc(e.channel);
    pc.ontrack = (e) => {
      if (e.track.kind === 'video') { this.onVideo && this.onVideo((e.streams && e.streams[0]) || new MediaStream([e.track])); return; }
      const stream = (e.streams && e.streams[0]) || new MediaStream([e.track]);
      this.remoteStream = stream;
      this.onRemoteStream && this.onRemoteStream(stream);
    };
    pc.onicecandidate = (e) => { if (e.candidate) this.send({ t: 'ice', c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      clearTimeout(this.lostTimer);
      if (s === 'connected') { this.connectedAt = this.connectedAt || now(); this.onState && this.onState('connected'); this.startStats(); this.holdScreen(); this.mediaSession(); }
      else if (s === 'disconnected') {
        this.lostTimer = setTimeout(() => { this.kickRestart(); this.lostTimer = setTimeout(() => this.onState && this.onState('lost'), 10000); }, 3000);
      } else if (s === 'failed') {
        if (!this.triedRestart) { this.triedRestart = true; this.kickRestart(); this.lostTimer = setTimeout(() => this.onState && this.onState('failed'), 10000); }
        else this.onState && this.onState('failed');
      }
    };
    this.pc = pc;
    return pc;
  }

  // ---- data channel ----
  setupDc(dc) {
    this.dc = dc;
    dc.onopen = () => this.onCtl && this.onCtl({ k: 'dc-open' });
    dc.onmessage = (e) => { try { this.handle(JSON.parse(e.data)); } catch { /* ignore */ } };
  }
  ctl(m) {
    if (this.closed) return;
    if (this.dc && this.dc.readyState === 'open') { try { this.dc.send(JSON.stringify(m)); return; } catch { /* fall through */ } }
    this.send({ t: 'ctl', m });
  }
  async dcSend(m) {
    for (let i = 0; i < 200 && this.dc && this.dc.bufferedAmount > 262144; i++) await new Promise((r) => setTimeout(r, 25));
    if (!this.dc || this.dc.readyState !== 'open') throw new Error('Not connected yet.');
    this.dc.send(JSON.stringify(m));
  }
  // Send a picture (already shrunk) in small pieces.
  async sendImage(blob) {
    const id = Math.random().toString(36).slice(2, 9), buf = new Uint8Array(await blob.arrayBuffer()), SZ = 9000, n = Math.ceil(buf.length / SZ);
    for (let i = 0; i < n; i++) {
      let s = ''; const sub = buf.subarray(i * SZ, (i + 1) * SZ);
      for (let j = 0; j < sub.length; j++) s += String.fromCharCode(sub[j]);
      await this.dcSend({ k: 'img', id, n, i, m: blob.type || 'image/jpeg', d: btoa(s) });
    }
    return id;
  }
  handle(m) {
    if (!m || !m.k) return;
    if (m.k === 'hs') { this.remote = { ...m, t: now() }; this.judge(); return; }
    if (m.k === 'away') { this.peerAway = !!m.on; this.onPeerAway && this.onPeerAway(!!m.on); return; }
    if (m.k === 'reneg') { if (this.role === 'customer') this.renegotiate({ iceRestart: true }); return; }
    if (m.k === 'img') {
      const e = this.imgs[m.id] || (this.imgs[m.id] = { parts: [], got: 0, n: m.n, m: m.m });
      if (!e.parts[m.i]) { e.parts[m.i] = Uint8Array.from(atob(m.d), (c) => c.charCodeAt(0)); e.got++; }
      if (e.got >= e.n) { delete this.imgs[m.id]; this.onCtl && this.onCtl({ k: 'img', id: m.id, blob: new Blob(e.parts, { type: e.m }) }); }
      return;
    }
    this.onCtl && this.onCtl(m);
  }

  async flush() {
    const list = this.pending; this.pending = [];
    for (const c of list) { try { await this.pc.addIceCandidate(c); } catch { /* ignore */ } }
  }

  async onSignal(m) {
    if (!m || this.closed) return;
    const pc = this.pc;
    if (m.t === 'ready' && this.role === 'customer' && !pc) {
      const p = this.makePc();
      await p.setLocalDescription(await p.createOffer());
      this.send({ t: 'offer', sdp: p.localDescription.toJSON() });
    } else if (m.t === 'offer' && this.role === 'agent') {
      clearInterval(this.readyTimer);
      const p = this.pc || this.makePc(false);
      if (p.signalingState !== 'stable') return;
      await p.setRemoteDescription(m.sdp);
      this.attachMic(p);
      await this.flush();
      await p.setLocalDescription(await p.createAnswer());
      this.send({ t: 'answer', sdp: p.localDescription.toJSON() });
    } else if (m.t === 'answer' && this.role === 'customer' && pc && pc.signalingState === 'have-local-offer') {
      await pc.setRemoteDescription(m.sdp);
      await this.flush();
      this.neg = false;
      if (this.negAgain) { const o = this.negAgain; this.negAgain = null; this.renegotiate(o); }
    } else if (m.t === 'ice') {
      if (pc && pc.remoteDescription) { try { await pc.addIceCandidate(m.c); } catch { /* ignore */ } }
      else this.pending.push(m.c);
    } else if (m.t === 'ctl') this.handle(m.m);
    else if (m.t === 'bye') this.onHangup && this.onHangup();
  }

  // Only the caller makes offers, so the two sides can never clash. Used for screen sharing and to restart a broken link.
  async renegotiate(opts = {}) {
    const pc = this.pc; if (!pc || this.role !== 'customer' || this.closed) return;
    if (this.neg || pc.signalingState !== 'stable') { this.negAgain = { ...(this.negAgain || {}), ...opts }; return; }
    this.neg = true;
    try {
      await pc.setLocalDescription(await pc.createOffer(opts));
      this.send({ t: 'offer', sdp: pc.localDescription.toJSON() });
      setTimeout(() => { if (this.neg && pc.signalingState === 'have-local-offer') this.neg = false; }, 12000);
    } catch (e) { this.neg = false; console.warn('renegotiate', e); }
  }
  kickRestart() {
    if (this.closed) return;
    if (this.role === 'customer') this.renegotiate({ iceRestart: true }); else this.ctl({ k: 'reneg' });
  }

  // ---- microphone ----
  attachMic(pc) {
    const track = this.localStream.getAudioTracks()[0];
    if (!track) return;
    const tr = pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'audio');
    if (tr) {
      tr.direction = 'sendrecv';
      tr.sender.replaceTrack(track).catch(() => {});
      try { tr.sender.setStreams(this.localStream); } catch { /* older browsers */ }
    } else pc.addTrack(track, this.localStream);
  }
  audioSender() { return this.pc && this.pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'audio'); }
  // Swap to another microphone in the middle of a call.
  async replaceMic(newStream) {
    const track = newStream.getAudioTracks()[0], tr = this.audioSender();
    if (!track) throw new Error('No microphone found.');
    track.enabled = this.localStream.getAudioTracks().every((t) => t.enabled);
    if (tr) await tr.sender.replaceTrack(track);
    this.localStream.getTracks().forEach((t) => t.stop());
    this.localStream = newStream; this.outPeak = 0; this.connectedAt = now(); this.badOut = 0;
  }
  // "Reconnect sound": re-attach the microphone, restart the network path, and ask the other side to retry playback.
  reconnectAudio() {
    if (this.pc) { const tr = this.audioSender(), t = this.localStream.getAudioTracks()[0]; if (tr && t) tr.sender.replaceTrack(t).catch(() => {}); }
    this.badOut = 0; this.badIn = 0; this.ctl({ k: 'play' }); this.kickRestart();
  }
  setMuted(muted) { this.localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; }); }

  // ---- screen sharing (customer sends, agent only watches) ----
  async startShare(stream) {
    const vt = stream.getVideoTracks()[0];
    if (!vt || !this.pc) throw new Error('Not connected yet.');
    try { vt.contentHint = 'detail'; } catch { /* ignore */ }
    vt.onended = () => this.stopShare();
    this.shareStream = stream;
    this.shareSender = this.pc.addTrack(vt, stream);
    try { const p = this.shareSender.getParameters(); if (p.encodings && p.encodings[0]) { p.encodings[0].maxBitrate = 1500000; p.encodings[0].maxFramerate = 12; await this.shareSender.setParameters(p); } } catch { /* optional */ }
    await this.renegotiate();
    this.ctl({ k: 'share', on: true });
  }
  async stopShare() {
    if (!this.shareStream) return;
    this.shareStream.getTracks().forEach((t) => t.stop());
    try { this.pc && this.shareSender && this.pc.removeTrack(this.shareSender); } catch { /* ignore */ }
    this.shareStream = null; this.shareSender = null;
    this.ctl({ k: 'share', on: false });
    await this.renegotiate();
  }

  // ---- health: is sound really flowing, and does the other side really hear us? ----
  startStats() {
    if (this.statsTimer) return;
    this.statsTimer = setInterval(() => this.poll(), 500);
  }
  async poll() {
    if (!this.pc || this.closed) return;
    let o;
    try { o = readStats(await this.pc.getStats(), this.prev); } catch { return; }
    const p = this.prev, receiving = o.inBytes > (p.inBytes || 0), sending = o.outBytes > (p.outBytes || 0);
    this.prev = { inE: o.inE, inD: o.inD, outE: o.outE, outD: o.outD, inBytes: o.inBytes, outBytes: o.outBytes };
    if (o.conn && o.conn !== this.conn) this.conn = o.conn;
    const inL = o.inLevel, outL = o.outLevel;
    if (inL != null) this.maxIn = Math.max(this.maxIn, inL);
    if (outL != null) { this.maxOut = Math.max(this.maxOut, outL); this.outPeak = Math.max(this.outPeak, outL); }
    this.tick++;
    if (this.tick % 6 === 0 && !document.hidden) this.ensureMic(); // every 3 seconds while visible
    if (this.tick % 2 === 0) { // once a second
      this.ctl({ k: 'hs', i: +this.maxIn.toFixed(3), o: +this.maxOut.toFixed(3), p: !!this.isPlaying(), rx: receiving });
      this.mine = { i: this.maxIn, o: this.maxOut }; this.maxIn = 0; this.maxOut = 0;
      this.judge();
    }
    const muted = this.localStream.getAudioTracks().every((t) => !t.enabled);
    this.flags.micSilent = !muted && this.connectedAt && now() - this.connectedAt > 8000 && this.outPeak < 0.01 && outL != null;
    this.flags.blocked = !this.isPlaying();
    if (this.flags.micSilent) this.ever.micSilent = true;
    this.onStats && this.onStats({
      inLevel: inL || 0, outLevel: outL || 0, receiving, sending, conn: this.conn, hasTurn: this.hasTurn, muted,
      remote: this.remote && now() - this.remote.t < 5000 ? { inLevel: this.remote.i, playing: this.remote.p } : null,
      ...this.flags,
    });
  }
  // Compares what we send with what the other side reports receiving.
  judge() {
    const m = this.mine, r = this.remote; if (!m || !r || now() - r.t > 4000) return;
    if (m.o > 0.03) { this.badOut = r.i < 0.006 ? this.badOut + 1 : 0; }
    if (r.o > 0.03) { this.badIn = m.i < 0.006 ? this.badIn + 1 : 0; }
    this.flags.theyCannotHear = this.badOut >= 3;
    this.flags.weCannotHear = this.badIn >= 3;
    this.flags.theyBlocked = r.p === false;
    for (const k of ['theyCannotHear', 'weCannotHear', 'theyBlocked']) if (this.flags[k]) this.ever[k] = true;
  }


  // ---- leaving the screen: keep sound working, tell the other person, recover when we come back ----
  // Phones switch the microphone off while a page is hidden or the screen is locked, and some leave it dead afterwards.
  // So: (1) keep the screen awake, (2) tell the other side we stepped away, (3) get a fresh microphone on return.
  installLifecycle() {
    if (this.lifeOn || typeof document === 'undefined') return;
    this.lifeOn = true;
    this.onVis = () => this.visibilityChanged();
    document.addEventListener('visibilitychange', this.onVis);
    window.addEventListener('pageshow', this.onVis);
    window.addEventListener('focus', this.onVis);
  }
  visibilityChanged() {
    if (this.closed) return;
    const hidden = document.hidden;
    this.ctl({ k: 'away', on: hidden });
    if (!hidden) {
      this.holdScreen();
      this.ensureMic();
      retryPlay(); // the other person's voice may have been paused while we were away
      this.kickIfDead();
    }
  }
  kickIfDead() { // after a long absence the network path may have gone stale
    const pc = this.pc; if (!pc || this.closed) return;
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.iceConnectionState === 'disconnected') this.kickRestart();
  }
  async ensureMic() {
    if (this.fixingMic || this.closed) return;
    const t = this.localStream && this.localStream.getAudioTracks()[0];
    if (t && t.readyState === 'live' && !t.muted) { banner('fc-mic', ''); return; }
    this.fixingMic = true;
    try {
      const userMuted = !!t && !t.enabled;
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (userMuted) s.getAudioTracks().forEach((x) => { x.enabled = false; });
      await this.replaceMic(s);
      banner('fc-mic', '');
    } catch {
      banner('fc-mic', 'Your microphone is off. Tap here to turn it back on.', () => { this.ensureMic(); });
    } finally { this.fixingMic = false; }
  }
  async holdScreen() {
    try {
      if (!('wakeLock' in navigator) || this.closed || document.hidden) return;
      if (this.wake && !this.wake.released) return;
      this.wake = await navigator.wakeLock.request('screen');
    } catch { /* not allowed on this phone: nothing to do */ }
  }
  mediaSession() {
    try {
      if (!('mediaSession' in navigator)) return;
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'freecall call in progress', artist: 'freecall.ng' });
      navigator.mediaSession.playbackState = 'playing';
      navigator.mediaSession.setActionHandler('pause', () => { retryPlay(); });
      navigator.mediaSession.setActionHandler('play', () => { retryPlay(); });
    } catch { /* optional */ }
  }

  close(notify = true) {
    if (this.closed) return;
    if (notify) this.send({ t: 'bye' });
    this.closed = true;
    clearInterval(this.readyTimer); clearTimeout(this.lostTimer); clearInterval(this.statsTimer);
    if (this.lifeOn) { document.removeEventListener('visibilitychange', this.onVis); window.removeEventListener('pageshow', this.onVis); window.removeEventListener('focus', this.onVis); this.lifeOn = false; }
    try { this.wake && this.wake.release(); } catch { /* ignore */ }
    banner('fc-away', ''); banner('fc-mic', '');
    try { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none'; } catch { /* ignore */ }
    try { this.shareStream && this.shareStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { this.dc && this.dc.close(); } catch { /* ignore */ }
    try { this.pc && this.pc.close(); } catch { /* ignore */ }
    const ch = this.ch;
    setTimeout(() => { try { ch && sb.removeChannel(ch); } catch { /* ignore */ } }, 600);
    this.localStream.getTracks().forEach((t) => t.stop());
  }
}
