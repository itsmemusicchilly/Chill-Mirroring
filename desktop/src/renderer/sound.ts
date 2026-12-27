const RATE = 44100;
const FRAME_US = Math.round(480 / RATE * 1e6);
const AHEAD = 0.1;
const MAX_AHEAD = 0.3;
// AAC-ELD, which the codec string alone cannot say.
const CONFIG: AudioDecoderConfig = {
  codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, description: new Uint8Array([0xf8, 0xe8, 0x50, 0x00]),
};

// One context for all phones; browsers limit how many may exist.
let shared: AudioContext | undefined;

export class PhoneSound {
  #decoder: AudioDecoder | undefined;
  #sources = new Set<AudioBufferSourceNode>();
  #next = 0;
  #time = 0;
  #dropping = false;
  #closed = false;
  #warned = false;

  play(data: Uint8Array): void {
    if (this.#closed) return;
    if (!this.#decoder) this.#decoder = this.#open();
    try {
      this.#decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.#time, data }));
      this.#time += FRAME_US;
    } catch (err) {
      this.#fail(err);
    }
  }

  close(): void {
    this.#closed = true;
    for (const source of this.#sources) {
      source.onended = null;
      try { source.stop(); } catch { /* not started */ }
    }
    this.#sources.clear();
    if (this.#decoder?.state !== 'closed') this.#decoder?.close();
    this.#decoder = undefined;
  }

  #open(): AudioDecoder {
    const decoder = new AudioDecoder({
      output: audio => this.#schedule(audio),
      error: err => {
        if (this.#decoder === decoder) this.#decoder = undefined;
        this.#fail(err);
      },
    });
    decoder.configure(CONFIG);
    return decoder;
  }

  #fail(err: unknown): void {
    this.#decoder = undefined;
    // A bad stream fails on every frame.
    if (this.#warned) return;
    this.#warned = true;
    console.error(err);
  }

  #schedule(audio: AudioData): void {
    try {
      if (this.#closed) return;
      shared ??= new AudioContext({ sampleRate: RATE });
      const ctx = shared;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      if (this.#next < now) this.#next = now + AHEAD;
      const lead = this.#next - now;
      if (lead > MAX_AHEAD) this.#dropping = true;
      else if (lead <= AHEAD) this.#dropping = false;
      if (this.#dropping) return;

      const buffer = ctx.createBuffer(audio.numberOfChannels, audio.numberOfFrames, audio.sampleRate);
      for (let c = 0; c < audio.numberOfChannels; c++) {
        audio.copyTo(buffer.getChannelData(c), { planeIndex: c, format: 'f32-planar' });
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => this.#sources.delete(source);
      source.start(this.#next);
      this.#sources.add(source);
      this.#next += buffer.duration;
    } catch (err) {
      this.#fail(err);
    } finally {
      audio.close();
    }
  }
}
