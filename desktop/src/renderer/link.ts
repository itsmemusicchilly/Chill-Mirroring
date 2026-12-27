import type { ComputerMessage, PhoneMessage } from '../shared/protocol.ts';

export class PhoneLink {
  readonly deviceId: string;
  stream = new MediaStream();
  #send: (m: ComputerMessage) => void;
  #onTrack: () => void;
  #pc: RTCPeerConnection | null = null;
  // Ice that arrived before the remote description; null once it is set.
  #waiting: RTCIceCandidateInit[] | null = [];

  // onTrack is how the page learns the stream has something to show.
  constructor(deviceId: string, send: (m: ComputerMessage) => void, onTrack: () => void = () => {}) {
    this.deviceId = deviceId;
    this.#send = send;
    this.#onTrack = onTrack;
  }

  async handle(m: PhoneMessage): Promise<void> {
    if (m.type === 'offer') return this.#answer(m.sdp);
    if (m.type !== 'ice') return;
    const candidate = { candidate: m.candidate, sdpMid: m.sdpMid, sdpMLineIndex: m.sdpMLineIndex };
    if (this.#waiting) this.#waiting.push(candidate);
    else await this.#add(candidate);
  }

  close(): void {
    this.#pc?.close();
    this.#pc = null;
  }

  async #answer(sdp: string): Promise<void> {
    const old = this.#pc;
    old?.close();
    const pc = new RTCPeerConnection();
    this.#pc = pc;
    if (old) {
      this.#waiting = [];
      // A phone that returns sends tracks with their old IDs, and a stream ignores an ID it already holds.
      this.stream = new MediaStream();
    }

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || this.#pc !== pc) return;
      this.#send({ type: 'ice', candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
    };
    pc.ontrack = ({ track }) => {
      if (this.#pc !== pc) return;
      this.stream.addTrack(track);
      this.#onTrack();
    };

    await pc.setRemoteDescription({ type: 'offer', sdp });
    if (this.#pc !== pc) return;
    const queued = this.#waiting ?? [];
    this.#waiting = null;
    for (const candidate of queued) await this.#add(candidate);

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (this.#pc !== pc) return;
    this.#send({ type: 'answer', sdp: answer.sdp ?? '' });
  }

  async #add(candidate: RTCIceCandidateInit): Promise<void> {
    // One candidate the browser rejects must not end the call.
    await this.#pc?.addIceCandidate(candidate).catch(() => {});
  }
}
