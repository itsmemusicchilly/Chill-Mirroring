import { createServer } from 'node:net';
import type { Socket, Server } from 'node:net';
import { RTCPeerConnection, MediaStreamTrack, RtpPacket, useH264, useOPUS } from 'werift';
import type { ComputerMessage, PhoneMessage } from '../shared/protocol.ts';

export type Bridge = {
  picturePort: number; soundPort: number;
  handle(m: ComputerMessage): void;
  close(): Promise<void>;
};

export async function openBridge(o: {
  onSignal(m: Extract<PhoneMessage, { type: 'offer' | 'ice' }>): void;
  onPictureEnd(): void;
  onLinked(): void;
  onLinkLost(): void;
}): Promise<Bridge> {
  const pc = new RTCPeerConnection({
    codecs: {
      video: [useH264({ payloadType: 96, parameters: 'packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1' })],
      audio: [useOPUS({ payloadType: 111, rtcpFeedback: [{ type: 'nack' }] })],
    },
    iceServers: [], iceUseDefaultStunServer: false, iceGatheringCompletion: 'standard',
    pendingRtp: false, retransmissionHistory: { maxPackets: 2048 },
  });
  const video = new MediaStreamTrack({ kind: 'video' });
  const audio = new MediaStreamTrack({ kind: 'audio' });
  pc.addTransceiver(video, { direction: 'sendonly' });
  pc.addTransceiver(audio, { direction: 'sendonly' });

  let closed = false;
  let lost = false;
  let linked = false;
  let linkTimer: ReturnType<typeof setTimeout> | undefined;
  let lossTimer: ReturnType<typeof setTimeout> | undefined;
  function linkLost() {
    if (closed || lost) return;
    lost = true;
    clearTimeout(linkTimer);
    clearTimeout(lossTimer);
    o.onLinkLost();
  }
  pc.connectionStateChange.subscribe(state => {
    if (closed || lost) return;
    clearTimeout(lossTimer);
    if (state === 'failed' || state === 'closed') linkLost();
    else if (state === 'disconnected') lossTimer = setTimeout(linkLost, 5000);
    else if (state === 'connected' && !linked) {
      linked = true;
      clearTimeout(linkTimer);
      // Only watch the negotiated transports; BUNDLE retires the others.
      for (const transport of pc.dtlsTransports) transport.onStateChange.subscribe(next => {
        if (next === 'closed' || next === 'failed') linkLost();
      });
      o.onLinked();
    }
  });
  pc.onIceCandidate.subscribe(candidate => {
    if (candidate && !closed) o.onSignal({
      type: 'ice', candidate: candidate.candidate,
      sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null,
    });
  });

  const sockets = new Set<Socket>();
  const servers: Server[] = [];
  function listen(track: MediaStreamTrack, rate: number, picture: boolean): Promise<number> {
    let active: Socket | undefined;
    let last: { socket: Socket; ssrc: number; sequence: number; timestamp: number; time: number } | undefined;
    let sequenceOffset = 0;
    let timestampOffset = 0;
    const server = createServer(socket => {
      sockets.add(socket);
      active = socket;
      socket.on('error', () => {});
      socket.on('close', () => {
        sockets.delete(socket);
        if (picture && !closed) o.onPictureEnd();
      });
      let pending = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        if (closed || active !== socket) return;
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 2) {
          const length = pending.readUInt16BE(0);
          if (pending.length < length + 2) break;
          const data = pending.subarray(2, length + 2);
          pending = pending.subarray(length + 2);
          if (length < 12 || data[0]! >> 6 !== 2) continue;
          try {
            const packet = RtpPacket.deSerialize(data);
            const h = packet.header;
            const time = performance.now();
            // Keep one input timeline for werift when UxPlay replaces a sender.
            if (last && (last.socket !== socket || last.ssrc !== h.ssrc)) {
              sequenceOffset = (last.sequence + 1 - h.sequenceNumber) & 65535;
              timestampOffset = (last.timestamp + Math.max(1, Math.round((time - last.time) * rate / 1000)) - h.timestamp) >>> 0;
            }
            h.sequenceNumber = (h.sequenceNumber + sequenceOffset) & 65535;
            h.timestamp = (h.timestamp + timestampOffset) >>> 0;
            last = { socket, ssrc: h.ssrc, sequence: h.sequenceNumber, timestamp: h.timestamp, time };
            track.writeRtp(packet);
          } catch (error) { console.error('AirPlay RTP failed', error); }
        }
      });
    });
    servers.push(server);
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        server.on('error', linkLost);
        const address = server.address();
        if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('Could not listen for AirPlay RTP'));
      });
    });
  }

  let closing: Promise<void> | undefined;
  function close() {
    if (closing) return closing;
    closed = true;
    clearTimeout(linkTimer);
    clearTimeout(lossTimer);
    for (const socket of sockets) socket.destroy();
    closing = Promise.all([
      pc.close(),
      ...servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))),
    ]).then(() => {});
    return closing;
  }

  try {
    const [picturePort, soundPort] = await Promise.all([listen(video, 90000, true), listen(audio, 48000, false)]);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!lost && !linked) linkTimer = setTimeout(linkLost, 10000);
    o.onSignal({ type: 'offer', sdp: pc.localDescription!.sdp });
    let handling = Promise.resolve();
    return {
      picturePort, soundPort, close,
      handle(m) {
        handling = handling.then(async () => {
          if (closed) return;
          if (m.type === 'answer') await pc.setRemoteDescription(m);
          else if (m.type === 'ice') await pc.addIceCandidate({
            candidate: m.candidate, sdpMid: m.sdpMid ?? undefined, sdpMLineIndex: m.sdpMLineIndex ?? undefined,
          });
        }).catch(error => {
          if (!closed && m.type === 'answer') {
            console.error('AirPlay answer failed', error);
            linkLost();
          }
        });
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
