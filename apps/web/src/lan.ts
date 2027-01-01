import type { Command } from '@nmrc/protocol';

// The cloud has already pinned this offer to the authenticated socket. Never use
// external ICE servers, relay candidates, media tracks, or local HTTP endpoints.
function localOffer(sdp: string): boolean {
  if (!sdp || sdp.length > 12288) return false;
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter(line => line.startsWith('m='));
  const hosts = lines.filter(line => line.startsWith('a=candidate:'));
  return media.length === 1 && media[0]?.startsWith('m=application ') === true && hosts.length > 0 &&
    hosts.every(line => {
      const fields = line.split(' ');
      const ip = fields[4]?.split('.').map(Number);
      return fields[2]?.toLowerCase() === 'udp' && fields[7] === 'host' &&
        ip?.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
        (ip[0] === 10 || ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31 || ip[0] === 192 && ip[1] === 168);
    });
}

const basic = new Set(['play','pause','playPause','next','previous','toggleMute','setVolume']);

export class LanLink {
  private pc?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private id?: string;
  private timer?: number;
  private requested = false;
  private lastPong = 0;

  constructor(private signal: (message: unknown) => boolean,
              private receive: (data: string) => void) {}

  handle(msg: { type: string; peerId?: string; sdp?: string }): void {
    if (msg.type === 'lan.close') {
      if (!this.id || msg.peerId === this.id) this.close(false);
      return;
    }
    if (document.hidden || typeof RTCPeerConnection === 'undefined') return;
    if (msg.type === 'lan.available' && !this.requested && !this.pc) {
      this.requested = this.signal({type:'mobile.lan.open'});
      if (this.requested) this.timer = window.setTimeout(() => this.close(), 12000);
    } else if (msg.type === 'lan.offer' && this.requested && !this.pc &&
               typeof msg.peerId === 'string' && typeof msg.sdp === 'string') {
      this.id = msg.peerId;
      void this.answer(msg.sdp);
    }
  }

  private async answer(sdp: string): Promise<void> {
    const peerId = this.id;
    try {
      if (!localOffer(sdp)) return this.close();
      const pc = this.pc = new RTCPeerConnection({iceServers: []});
      pc.onconnectionstatechange = () => {
        if (pc === this.pc && ['failed','disconnected','closed'].includes(pc.connectionState)) this.close();
      };
      pc.ondatachannel = ({channel}) => {
        if (pc !== this.pc || channel.label !== 'orange.lan.v1' || this.channel) {
          channel.close();
          return;
        }
        this.channel = channel;
        channel.onerror = channel.onclose = () => { if (pc === this.pc) this.close(); };
        channel.onmessage = event => {
          if (pc !== this.pc || document.hidden || typeof event.data !== 'string' || event.data.length > 16384) return;
          if (event.data === 'pong') this.lastPong = performance.now();
          else if (this.lastPong) this.receive(event.data);
        };
        channel.onopen = () => {
          if (pc !== this.pc) return;
          window.clearTimeout(this.timer);
          const opened = performance.now();
          const ping = () => {
            if (pc !== this.pc) return;
            if (document.hidden || performance.now() - (this.lastPong || opened) > 4500) return this.close();
            try { channel.send('ping'); } catch { return this.close(); }
            this.timer = window.setTimeout(ping, 2000);
          };
          ping();
        };
      };
      await pc.setRemoteDescription({type:'offer',sdp});
      const answer = await pc.createAnswer();
      if (this.pc !== pc) return;
      await pc.setLocalDescription(answer);
      if (this.pc !== pc) return;
      // The browser initiates connectivity checks. Do not copy any phone addresses to signaling.
      const safe = answer.sdp?.split(/\r?\n/).filter(l => !l.startsWith('a=candidate:'))
        .map(l => l.startsWith('c=') ? 'c=IN IP4 0.0.0.0' : l).join('\r\n');
      if (!safe || !this.signal({type:'mobile.lan.answer',peerId,sdp:safe})) this.close();
    } catch { if (peerId === this.id) this.close(); }
  }

  // Never replay a command after the data channel accepted it: a dropped
  // confirmation must not turn one tap on Next into two skips.
  tryCommand(command: Command): boolean {
    const channel = this.channel;
    if (!basic.has(command.name) || !channel || channel.readyState !== 'open' ||
        document.hidden || !this.lastPong || performance.now() - this.lastPong > 4000) return false;
    try {
      channel.send(JSON.stringify({type:'mobile.command',command}));
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  close(notify = true): void {
    window.clearTimeout(this.timer);
    const {pc, channel, id} = this;
    this.pc = this.channel = this.id = undefined;
    this.requested = false;
    this.lastPong = 0;
    channel?.close();
    pc?.close();
    if (notify && id) this.signal({type:'mobile.lan.close',peerId:id});
  }
}
