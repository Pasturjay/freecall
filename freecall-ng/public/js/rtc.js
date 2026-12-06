// WebRTC voice call between a customer and an agent. Signalling goes over Supabase Realtime Broadcast.
import { sb, getIceServers } from './lib.js';

export class CallPeer {
  constructor({ callId, role, localStream, onRemoteStream, onState, onHangup }) {
    Object.assign(this, { callId, role, localStream, onRemoteStream, onState, onHangup });
    this.pc = null; this.ch = null; this.pending = []; this.readyTimer = null; this.lostTimer = null; this.closed = false;
  }

  async start() {
    this.ice = await getIceServers();
    this.ch = sb.channel('call-' + this.callId, { config: { broadcast: { self: false } } });
    this.ch.on('broadcast', { event: 'sig' }, ({ payload }) => this.onSignal(payload).catch((e) => console.warn('signal', e)));
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Could not reach the call server. Check your connection.')), 10000);
      this.ch.subscribe((st) => {
        if (st === 'SUBSCRIBED') { clearTimeout(t); resolve(); }
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') { clearTimeout(t); reject(new Error('Could not reach the call server.')); }
      });
    });
    if (this.role === 'agent') {
      // Keep telling the caller we are here until their offer arrives.
      this.send({ t: 'ready' });
      this.readyTimer = setInterval(() => this.send({ t: 'ready' }), 1500);
    }
  }

  send(m) { if (this.ch && !this.closed) this.ch.send({ type: 'broadcast', event: 'sig', payload: m }); }

  makePc() {
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    this.localStream.getTracks().forEach((t) => pc.addTrack(t, this.localStream));
    pc.ontrack = (e) => this.onRemoteStream && this.onRemoteStream(e.streams[0] || new MediaStream([e.track]));
    pc.onicecandidate = (e) => { if (e.candidate) this.send({ t: 'ice', c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      clearTimeout(this.lostTimer);
      if (s === 'connected') this.onState && this.onState('connected');
      else if (s === 'disconnected') this.lostTimer = setTimeout(() => this.onState && this.onState('lost'), 8000);
      else if (s === 'failed') this.onState && this.onState('failed');
    };
    this.pc = pc;
    return pc;
  }

  async flush() {
    const list = this.pending; this.pending = [];
    for (const c of list) { try { await this.pc.addIceCandidate(c); } catch { /* ignore */ } }
  }

  async onSignal(m) {
    if (!m || this.closed) return;
    if (m.t === 'ready' && this.role === 'customer' && !this.pc) {
      const pc = this.makePc();
      await pc.setLocalDescription(await pc.createOffer());
      this.send({ t: 'offer', sdp: pc.localDescription.toJSON() });
    } else if (m.t === 'offer' && this.role === 'agent') {
      if (this.pc && this.pc.remoteDescription) return;
      clearInterval(this.readyTimer);
      const pc = this.pc || this.makePc();
      await pc.setRemoteDescription(m.sdp);
      // Make sure our microphone is on the negotiated line, so the caller can hear us.
      const mic = this.localStream.getAudioTracks()[0];
      pc.getTransceivers().forEach((t) => { if (t.receiver && t.receiver.track && t.receiver.track.kind === 'audio') { try { t.direction = 'sendrecv'; } catch { /* ignore */ } if (mic && t.sender.track !== mic) t.sender.replaceTrack(mic).catch(() => {}); } });
      await this.flush();
      await pc.setLocalDescription(await pc.createAnswer());
      this.send({ t: 'answer', sdp: pc.localDescription.toJSON() });
    } else if (m.t === 'answer' && this.role === 'customer' && this.pc && !this.pc.remoteDescription) {
      await this.pc.setRemoteDescription(m.sdp);
      await this.flush();
    } else if (m.t === 'ice') {
      if (this.pc && this.pc.remoteDescription) { try { await this.pc.addIceCandidate(m.c); } catch { /* ignore */ } }
      else this.pending.push(m.c);
    } else if (m.t === 'bye') {
      this.onHangup && this.onHangup();
    }
  }

  setMuted(muted) { this.localStream.getAudioTracks().forEach((t) => { t.enabled = !muted; }); }

  close(notify = true) {
    if (this.closed) return;
    if (notify) this.send({ t: 'bye' });
    this.closed = true;
    clearInterval(this.readyTimer); clearTimeout(this.lostTimer);
    try { this.pc && this.pc.close(); } catch { /* ignore */ }
    const ch = this.ch;
    setTimeout(() => { try { ch && sb.removeChannel(ch); } catch { /* ignore */ } }, 600); // let the bye message leave first
    this.localStream.getTracks().forEach((t) => t.stop());
  }
}
