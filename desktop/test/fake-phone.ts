import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import WebSocket from 'ws';
import type { ComputerMessage, PhoneMessage } from '../src/shared/protocol.ts';

export type FakePhone = {
  name: string;
  deviceId: string;
  readonly connected: Promise<void>;
  stop(): Promise<void>;
  dropNetwork(): Promise<void>;
  reconnect(): Promise<void>;
  rotate(): Promise<void>;
  hiccup(ms: number): Promise<void>;
  dispose(): Promise<void>;
};

type PhonePage = Window & {
  phoneSend(message: PhoneMessage): Promise<void>;
  phoneConnected(): Promise<void>;
  phoneMessage(message: ComputerMessage): Promise<void>;
  phoneClose(): void;
  phoneRotate(): void;
  phoneHiccup(ms: number): void;
};

async function initialise(page: Page, number: number, audio: boolean) {
  await page.evaluate(({ number, audio }) => {
    const api = window as unknown as PhonePage;
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 1600;
    document.body.append(canvas);
    const context = canvas.getContext('2d')!;
    let frame = 0;
    function draw() {
      context.fillStyle = '#123456';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#fff';
      context.font = '120px sans-serif';
      context.fillText(String(number), 60, 150);
      context.fillStyle = '#ffb442';
      context.fillRect((frame++ * 12) % (canvas.width - 100), canvas.height / 2, 100, 100);
    }
    draw();
    setInterval(draw, 1000 / 30);
    const stream = canvas.captureStream(30);
    if (audio) {
      const sound = new AudioContext();
      const oscillator = sound.createOscillator();
      const destination = sound.createMediaStreamDestination();
      oscillator.frequency.value = 220 + number * 30;
      oscillator.connect(destination);
      oscillator.start();
      void sound.resume();
      for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    }

    // Holds the encoded pictures back for a while and then sends them all at once, like a Wi-Fi hiccup.
    const hold = new Worker(URL.createObjectURL(new Blob([`
      let held = Promise.resolve();
      onmessage = ({ data }) => { held = new Promise(done => setTimeout(done, data)); };
      onrtctransform = ({ transformer: { readable, writable } }) => readable.pipeThrough(new TransformStream({
        async transform(picture, out) { await held; out.enqueue(picture); },
      })).pipeTo(writable);
    `])));
    api.phoneHiccup = ms => hold.postMessage(ms);

    let peer: RTCPeerConnection | undefined;
    let candidates: RTCIceCandidateInit[] = [];
    api.phoneClose = () => {
      peer?.close();
      peer = undefined;
      candidates = [];
    };
    api.phoneRotate = () => {
      [canvas.width, canvas.height] = [canvas.height, canvas.width];
      draw();
    };
    api.phoneMessage = async message => {
      if (message.type === 'accepted') {
        api.phoneClose();
        const connection = new RTCPeerConnection({ iceServers: [] });
        peer = connection;
        for (const track of stream.getTracks()) {
          const sender = connection.addTrack(track, stream);
          if (track.kind === 'video') sender.transform = new RTCRtpScriptTransform(hold);
        }
        connection.onicecandidate = event => {
          if (event.candidate && peer === connection) {
            const { candidate, sdpMid, sdpMLineIndex } = event.candidate;
            void api.phoneSend({ type: 'ice', candidate, sdpMid, sdpMLineIndex });
          }
        };
        connection.onconnectionstatechange = () => {
          if (connection.connectionState === 'connected' && peer === connection) void api.phoneConnected();
        };
        const offer = await connection.createOffer();
        await connection.setLocalDescription(offer);
        await api.phoneSend({ type: 'offer', sdp: offer.sdp! });
      } else if (message.type === 'answer' && peer) {
        await peer.setRemoteDescription({ type: 'answer', sdp: message.sdp });
        for (const candidate of candidates.splice(0)) await peer.addIceCandidate(candidate);
      } else if (message.type === 'ice') {
        if (peer?.remoteDescription) await peer.addIceCandidate(message);
        else candidates.push(message);
      } else if (message.type === 'stop' || message.type === 'declined') {
        api.phoneClose();
      }
    };
  }, { number, audio });
}

async function makePhone(browser: Browser, name: string, number: number, audio: boolean, port: number, audioTrack: boolean): Promise<FakePhone> {
  const page = await browser.newPage();
  const deviceId = randomUUID();
  let token: string | undefined;
  let socket: WebSocket | undefined;
  let resolveConnected: () => void;
  let rejectConnected: (error: unknown) => void;
  let connected: Promise<void>;
  function resetConnected() {
    connected = new Promise<void>((resolve, reject) => {
      resolveConnected = resolve;
      rejectConnected = reject;
    });
    void connected.catch(() => {});
  }
  resetConnected();
  await page.exposeFunction('phoneSend', (message: PhoneMessage) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  });
  await page.exposeFunction('phoneConnected', () => resolveConnected());
  await initialise(page, number, audioTrack);

  let delivery = Promise.resolve();
  async function close(sendStop: boolean) {
    const old = socket;
    socket = undefined;
    if (old) {
      if (sendStop && old.readyState === WebSocket.OPEN) old.send(JSON.stringify({ type: 'stop' }));
      await new Promise<void>(resolve => {
        if (old.readyState === WebSocket.CLOSED) return resolve();
        old.once('close', resolve);
        old.close();
      });
    }
    await delivery.catch(() => {});
    await page.evaluate(() => (window as unknown as PhonePage).phoneClose());
  }

  async function reconnect() {
    if (socket) await close(false);
    resetConnected();
    const ws = new WebSocket(`wss://127.0.0.1:${port}/`, { rejectUnauthorized: false });
    socket = ws;
    ws.on('error', error => { if (socket === ws) rejectConnected(error); });
    ws.on('message', data => {
      if (socket !== ws) return;
      const message = JSON.parse(data.toString()) as ComputerMessage;
      if (message.type === 'accepted') token = message.token;
      if (message.type === 'declined') rejectConnected(new Error('Phone declined'));
      delivery = delivery.then(async () => {
        if (socket === ws) await page.evaluate(m => (window as unknown as PhonePage).phoneMessage(m), message);
      }).catch(error => { if (socket === ws) rejectConnected(error); });
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.send(JSON.stringify({ type: 'hello', v: 1, deviceId, name, audio, token }));
  }

  try {
    await reconnect();
    return {
      name, deviceId, get connected() { return connected; },
      stop: () => close(true),
      dropNetwork: () => close(false),
      reconnect,
      rotate: () => page.evaluate(() => (window as unknown as PhonePage).phoneRotate()),
      hiccup: ms => page.evaluate(ms => (window as unknown as PhonePage).phoneHiccup(ms), ms),
      dispose: async () => { await close(true); await page.close(); },
    };
  } catch (error) {
    await page.close();
    throw error;
  }
}

export async function startFakePhones(o: { count: number; audio: boolean; names?: string[]; port: number; audioTrack?: boolean }): Promise<FakePhone[]> {
  if (o.count === 0) return [];
  const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  const phones: FakePhone[] = [];
  try {
    for (let i = 0; i < o.count; i++) {
      phones.push(await makePhone(browser, o.names?.[i] ?? `Phone ${i + 1}`, i + 1, o.audio, o.port, o.audioTrack ?? o.audio));
    }
    let remaining = phones.length;
    for (const phone of phones) {
      const dispose = phone.dispose;
      let disposed = false;
      phone.dispose = async () => {
        if (disposed) return;
        disposed = true;
        try { await dispose(); }
        finally { if (--remaining === 0) await browser.close(); }
      };
    }
    return phones;
  } catch (error) {
    await Promise.allSettled(phones.map(phone => phone.dispose()));
    await browser.close();
    throw error;
  }
}
