const { app, BrowserWindow, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const dgram = require('node:dgram');
const net = require('node:net');
const { RTCPeerConnection, MediaStreamTrack, useH264, useOPUS } = require('werift');

app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const transport = process.env.TRANSPORT || 'udp';
const duration = Number(process.env.DURATION || 60);
const lateJoin = process.env.LATE_JOIN === '1';
const host = '127.0.0.1';
const pc = new RTCPeerConnection({
    codecs: {
        video: [useH264({ payloadType: 96, parameters: `packetization-mode=1;profile-level-id=${process.env.PROFILE || '640034'};level-asymmetry-allowed=1` })],
        audio: [useOPUS({ payloadType: 111, rtcpFeedback: [{ type: 'nack' }] })],
    },
    iceServers: [],
    iceUseDefaultStunServer: false,
    iceGatheringCompletion: 'standard',
    pendingRtp: false,
    retransmissionHistory: { maxPackets: 2048 },
});
const videoTrack = new MediaStreamTrack({ kind: 'video' });
const audioTrack = new MediaStreamTrack({ kind: 'audio' });
pc.addTransceiver(videoTrack, { direction: 'sendonly' });
pc.addTransceiver(audioTrack, { direction: 'sendonly' });

let win, sender, firstPacket, watchdog;
let finished = false;
const closers = [];
const error = err => console.error(err);

function startSender() {
    if (sender || finished) return;
    sender = spawn('sh', [path.join(__dirname, 'sender.sh')], { stdio: 'inherit' });
    sender.on('error', error);
}

function receive(track, packet) {
    if (finished) return;
    try {
        if (!firstPacket) {
            firstPacket = Date.now();
            win.webContents.send('first-packet', firstPacket);
            clearTimeout(watchdog);
            watchdog = setTimeout(() => finish(emptyResult).catch(error), (duration + 1) * 1000);
        }
        track.writeRtp(packet);
    } catch (err) { error(err); }
}

function listen(port, track) {
    return new Promise((resolve, reject) => {
        if (transport === 'tcp') {
            const sockets = new Set();
            const server = net.createServer(socket => {
                sockets.add(socket);
                socket.on('close', () => sockets.delete(socket));
                socket.on('error', error);
                let pending = Buffer.alloc(0);
                socket.on('data', chunk => {
                    pending = Buffer.concat([pending, chunk]);
                    while (pending.length >= 2) {
                        const length = pending.readUInt16BE(0);
                        if (pending.length < length + 2) break;
                        if (length) receive(track, pending.subarray(2, length + 2));
                        pending = pending.subarray(length + 2);
                    }
                });
            });
            closers.push(() => {
                for (const socket of sockets) socket.destroy();
                server.close();
            });
            server.on('error', reject);
            server.listen(port, host, resolve);
        } else {
            const socket = dgram.createSocket('udp4');
            closers.push(() => socket.close());
            socket.on('error', reject);
            socket.on('message', packet => receive(track, packet));
            socket.bind(port, host, () => {
                try { socket.setRecvBufferSize(4 * 1024 * 1024); }
                catch (err) { error(err); }
                console.log(`UDP ${port} receive buffer: ${socket.getRecvBufferSize()} bytes`);
                resolve();
            });
        }
    });
}

async function finish(result) {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    console.log('RESULT:' + JSON.stringify(result));
    for (const close of closers) {
        try { close(); } catch (err) { error(err); }
    }
    if (sender && sender.exitCode === null && sender.signalCode === null) {
        await new Promise(resolve => {
            const timeout = setTimeout(resolve, 1000);
            sender.once('exit', () => { clearTimeout(timeout); resolve(); });
            if (!sender.kill('SIGTERM')) { clearTimeout(timeout); resolve(); }
        });
    }
    await pc.close();
    app.quit();
}

const emptyResult = {
    framesDecoded: 0, keyFramesDecoded: 0, framesDropped: 0, freezeCount: 0,
    totalFreezesDuration: 0, longestFreezeMs: 0, frameWidth: 0, frameHeight: 0,
    packetsLost: 0, nackCount: 0, pliCount: 0, maxAudioLevel: 0,
    codec: null, decoderImplementation: null, videoCurrentTime: 0,
};

app.whenReady().then(async () => {
    win = new BrowserWindow({
        width: 480, height: 850, show: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true, nodeIntegration: false,
            backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
        },
    });
    ipcMain.on('answer', (_, answer) => pc.setRemoteDescription(answer).catch(error));
    ipcMain.on('ice-to-main', (_, candidate) => pc.addIceCandidate(candidate).catch(error));
    ipcMain.on('connected', () => { if (!lateJoin) startSender(); });
    ipcMain.on('result', (_, result) => finish(result).catch(error));
    pc.onIceCandidate.subscribe(candidate => {
        win.webContents.send('ice-to-page', candidate ? candidate.toJSON() : null);
    });
    watchdog = setTimeout(() => finish(emptyResult).catch(error), (duration + 11) * 1000);
    win.webContents.setAudioMuted(true); // don't play the test tone out loud
    await win.loadFile(path.join(__dirname, 'page.html'));
    win.webContents.send('config', duration);
    await Promise.all([listen(Number(process.env.VPORT || 5500), videoTrack), listen(Number(process.env.APORT || 5502), audioTrack)]);
    if (lateJoin) {
        startSender();
        await new Promise(resolve => setTimeout(resolve, 5000));
    }
    if (finished) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    win.webContents.send('offer', offer.toJSON());
}).catch(error);

app.on('before-quit', () => {
    if (sender && sender.exitCode === null && sender.signalCode === null) sender.kill('SIGTERM');
});
