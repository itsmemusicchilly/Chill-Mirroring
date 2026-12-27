const video = document.querySelector('video');
const pc = new RTCPeerConnection({ iceServers: [] });
const stream = new MediaStream();

let duration = 60;
let firstPacket;
let deadline;
let poll;
let finished = false;
let lastFrame;
let longestFreezeMs = 0;
let maxAudioLevel = 0;
let stats = {
  framesDecoded: 0,
  keyFramesDecoded: 0,
  framesDropped: 0,
  freezeCount: 0,
  totalFreezesDuration: 0,
  frameWidth: 0,
  frameHeight: 0,
  packetsLost: 0,
  nackCount: 0,
  pliCount: 0,
  codec: null,
  decoderImplementation: null
};

video.requestVideoFrameCallback(function frame(now) {
  if (lastFrame !== undefined) longestFreezeMs = Math.max(longestFreezeMs, now - lastFrame);
  lastFrame = now;
  if (!finished) video.requestVideoFrameCallback(frame);
});

pc.ontrack = ({ track }) => {
  stream.addTrack(track);
  // set here, not at load: an empty stream keeps the page's load event waiting forever
  if (!video.srcObject) video.srcObject = stream;
  video.play().catch(console.error);
};
pc.onconnectionstatechange = () => {
  if (pc.connectionState === 'connected') relay.connected();
};
pc.onicecandidate = ({ candidate }) => {
  if (candidate) relay.ice(candidate.toJSON());
};

const pendingIce = [];
relay.onIce(async (candidate) => {
  if (!candidate) return;
  if (!pc.remoteDescription) pendingIce.push(candidate);
  else await pc.addIceCandidate(candidate).catch(console.error);
});
relay.onOffer(async (offer) => {
  try {
    await pc.setRemoteDescription(offer);
    for (const candidate of pendingIce.splice(0)) await pc.addIceCandidate(candidate);
    for (const transceiver of pc.getTransceivers()) transceiver.direction = 'recvonly';
    await pc.setLocalDescription(await pc.createAnswer());
    relay.answer(pc.localDescription.toJSON());
  } catch (error) {
    console.error(error);
  }
});

async function collectStats() {
  const report = await pc.getStats();
  const inbound = [...report.values()].filter((entry) => entry.type === 'inbound-rtp');
  const picture = inbound.find((entry) => entry.kind === 'video') || {};
  for (const entry of inbound) {
    if (entry.kind === 'audio') maxAudioLevel = Math.max(maxAudioLevel, entry.audioLevel || 0);
  }
  stats = {
    framesDecoded: picture.framesDecoded || 0,
    keyFramesDecoded: picture.keyFramesDecoded || 0,
    framesDropped: picture.framesDropped || 0,
    freezeCount: picture.freezeCount || 0,
    totalFreezesDuration: picture.totalFreezesDuration || 0,
    frameWidth: picture.frameWidth || video.videoWidth || 0,
    frameHeight: picture.frameHeight || video.videoHeight || 0,
    packetsLost: inbound.reduce((sum, entry) => sum + (entry.packetsLost || 0), 0),
    nackCount: picture.nackCount || 0,
    pliCount: picture.pliCount || 0,
    codec: report.get(picture.codecId)?.mimeType || null,
    decoderImplementation: picture.decoderImplementation || null
  };
}

async function finish() {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  clearInterval(poll);
  await collectStats().catch(console.error);
  if (lastFrame !== undefined) longestFreezeMs = Math.max(longestFreezeMs, performance.now() - lastFrame);
  relay.result({ ...stats, longestFreezeMs: Math.round(longestFreezeMs), maxAudioLevel, videoCurrentTime: video.currentTime });
  pc.close();
}

relay.onConfig((seconds) => {
  duration = seconds;
  poll = setInterval(() => collectStats().catch(console.error), 1000);
  deadline = setTimeout(finish, (duration + 10) * 1000);
});
relay.onFirstPacket((timestamp) => {
  if (firstPacket !== undefined || finished) return;
  firstPacket = timestamp;
  clearTimeout(deadline);
  deadline = setTimeout(finish, Math.max(0, firstPacket + duration * 1000 - Date.now()));
});
