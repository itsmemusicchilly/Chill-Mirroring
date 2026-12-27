#!/usr/bin/env node
import { createServer, connect } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const arg = name => args[args.indexOf(name) + 1];
const history = join(dirname(arg('-key')), 'history.jsonl');
function record(event) {
  appendFileSync(history, JSON.stringify({ event, pid: process.pid, args, env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('GST_') || key === 'CHILL_STDIN')) }) + '\n');
}
record('start');
process.on('exit', () => record('exit'));
const picturePipeline = arg('-vrtp').split(' ! ');
const soundPipeline = arg('-artp').split(' ! ');
const picturePort = Number(/port=(\d+)/.exec(arg('-vrtp'))[1]);
const children = new Set();
const clients = new Set();
let picture;
let ending = false;

async function openPicture() {
  picture = connect(picturePort, '127.0.0.1');
  picture.on('error', () => {});
  await once(picture, 'connect');
}

function gst(pipeline, output) {
  const child = spawn('gst-launch-1.0', ['-q', ...pipeline.join(' ! ').split(/\s+/)], {
    stdio: ['ignore', output ? 'pipe' : 'ignore', 'inherit'],
  });
  children.add(child);
  child.on('error', console.error);
  child.once('close', () => children.delete(child));
  if (output) child.stdout.pipe(output, { end: false });
}

async function stopMedia(closePicture = true) {
  await Promise.all([...children].map(async child => {
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    // Finish before the copy manager has to force-kill this fake.
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 500);
    try { await closed; }
    finally { clearTimeout(timer); }
  }));
  if (closePicture) picture.destroy();
}

async function finish(code) {
  if (ending) return;
  ending = true;
  for (const client of clients) client.destroy();
  server.close();
  await stopMedia();
  // Keep the process alive briefly to expose overlapping waiting copies.
  await new Promise(resolve => setTimeout(resolve, 200));
  process.exit(code);
}

async function command(line) {
  if (line.startsWith('code ')) {
    console.log(`*** CLIENT MUST NOW ENTER PIN = "${line.slice(5)}" AS AIRPLAY PASSWORD`);
  } else if (line.startsWith('start ')) {
    const [, id, name] = /^start (\S+) (.*)$/.exec(line);
    console.log(`connection request from ${name} (iPad14,3) with deviceID = ${id}`);
    record('live');
    console.log('raop_rtp_mirror starting mirroring');
    // Keep the picture socket open from startup, as UxPlay does.
    gst(['videotestsrc is-live=true pattern=ball', 'video/x-raw,format=I420,width=1200,height=1600,framerate=30/1',
      'x264enc key-int-max=100000 tune=zerolatency speed-preset=ultrafast', 'video/x-h264,profile=high',
      'rtph264pay ' + picturePipeline[0], ...picturePipeline.slice(1, -1), 'fdsink fd=1 sync=false'], picture);
    gst(['audiotestsrc is-live=true', 'audio/x-raw,rate=44100,channels=2,format=S16BE',
      'rtpL16pay ' + soundPipeline[0], ...soundPipeline.slice(1)]);
  } else if (line.startsWith('line ')) {
    console.log(line.slice(5));
  } else if (line === 'stop') {
    await stopMedia(false);
  } else if (line === 'crash') {
    await stopMedia(false);
  }
}

const server = createServer({ allowHalfOpen: true }, socket => {
  clients.add(socket);
  socket.on('error', () => {});
  socket.on('close', () => clients.delete(socket));
  const lines = createInterface({ input: socket });
  lines.on('line', line => {
    lines.close();
    command(line).then(() => socket.end('ok\n', () => {
      if (line === 'crash') void finish(1);
      else if (line === 'stop' && !ending) {
        picture.destroy();
        void openPicture().catch(() => {});
      }
    }), error => {
      console.error(error);
      socket.destroy();
    });
  });
});
server.on('error', error => {
  console.error('*** ERROR: ' + error.message);
  void finish(1);
});
process.on('SIGTERM', () => void finish(0));
if (process.env.CHILL_STDIN === '1') {
  // What the computer writes, as received, next to the history.
  process.stdin.on('data', chunk => appendFileSync(join(dirname(arg('-key')), 'stdin.jsonl'), JSON.stringify({ pid: process.pid, text: chunk.toString() }) + '\n'));
  process.stdin.on('end', () => void finish(0));
  process.stdin.resume();
}
await openPicture();
for (const flag of ['-key', '-reg']) if (args.includes(flag) && !existsSync(arg(flag))) writeFileSync(arg(flag), '');
server.listen(Number(arg('-p')), '127.0.0.1', () => process.stdout.write('Initialized server socket(s)\r\n'));
