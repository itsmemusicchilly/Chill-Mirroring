# iPhone and iPad support (Linux) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An iPhone or iPad appears as a tile after choosing "Chill Mirroring" under Screen Mirroring.

**Architecture:** The main process runs one UxPlay per iPhone plus one spare. Each copy sends H.264 and Opus as RTP over TCP to a bridge (werift) in the main process, which offers them to the main page over WebRTC. The page answers in advance, because an iPhone sends a full picture only once, at the start.

**Tech Stack:** UxPlay 1.74 before its release (first 1.73.7, which refuses correct codes; built by `desktop/uxplay/build.sh`, with `chill.patch`), werift 0.29.4, the existing Electron app.

**Spec:** `docs/superpowers/specs/2026-12-27-chill-mirroring-design.md`. Look and copy: `docs/design/ui.md` (rows "New iPhone code", "Setup panel", "Errors"); no new design is needed.

## Global Constraints

- "Each copy of UxPlay serves one iPhone. The app keeps one spare copy running, and starts another when an iPhone takes it."
- Copy *n* (0 to 8) is named `Chill Mirroring` (n = 0) or `Chill Mirroring <n+1>`, and uses TCP and UDP ports 47110 + 10*n* to 47112 + 10*n*. `CHILL_AIRPLAY_PORT` replaces 47110 and `CHILL_UXPLAY` replaces the program, for tests only.
- "The bridge between UxPlay and the app listens only on this computer." (127.0.0.1)
- Picture stays H.264; sound arrives as Opus. Nothing is re-encoded in our code.
- iPhones always send sound; the tile's sound button is the switch.
- iPhone connection drops: the tile goes away, never "Reconnecting".
- If iPhone support can't start: `iPhone mirroring couldn't start (<reason>). Android phones still work.` in Add phone, and Android keeps working.
- Never touch the user's own UxPlay (`/usr/bin/uxplay`) or `~/.uxplayrc`: always start ours with `UXPLAYRC=/dev/null`.
- Only `desktop/` changes. No new dependencies beyond werift (already installed). TypeScript runs directly in Node 26 and is bundled by esbuild: use `import type` and `.ts` endings, as the other files do.

## Review Focus

- The same iPhone comes back on the spare copy while its old tile is still there: the old tile goes, the new one takes its place in the order.
- Wi-Fi drops while a copy waits: the page's link to that copy dies silently; the next iPhone must not get a black tile.
- Two iPhones ask for codes at the same time, or one asks again after a wrong code: each code is shown once, and the newest one per copy.
- An iPhone name with brackets, line breaks or 200 characters.
- UxPlay is missing, or a port is taken: no restart loop that eats the processor.

---

## Shared interfaces

`src/main/airplay.ts` exports the events the page receives through the existing `chill:event` channel:

```ts
export type AirplayEvent =
  | { kind: 'airplay'; name: string }                       // the copy an iPhone should pick now; clears a problem
  | { kind: 'airplay'; problem: string }                    // the reason only, for the Add phone text
  | { kind: 'slot-signal'; slot: string; message: Extract<PhoneMessage, { type: 'offer' | 'ice' }> }
  | { kind: 'slot-gone'; slot: string }                     // close and forget the link
  | { kind: 'code'; slot: string; code: string }            // show it, or replace the one shown for this slot
  | { kind: 'code-gone'; slot: string }
  | { kind: 'connected'; deviceId: string; name: string; audio: true; slot: string }
  | { kind: 'stopped'; deviceId: string };
```

`ServerEvent`'s `connected` gets an optional `slot?: string`. `slot` and `deviceId` are UUIDs. The page uses the existing calls, with no new IPC: `chill.send(slot, answerOrIce)`, `chill.disconnect(slot)` to cancel a code, `chill.disconnect(deviceId)` for X.

**The fake UxPlay** (`desktop/test/fake-uxplay.mjs`, executable, `#!/usr/bin/env node`) takes UxPlay's real arguments. It prints `Initialized server socket(s)`, connects to the `port=` in `-vrtp` at once like the real one, and listens on 127.0.0.1 at its `-p` port for one command per line, answering `ok` once done:

| Command | What it does |
|---|---|
| `code 1234` | prints `*** CLIENT MUST NOW ENTER PIN = "1234" AS AIRPLAY PASSWORD` |
| `start AA:BB:CC:DD:EE:FF My iPad` | prints `connection request from My iPad (iPad14,3) with deviceID = AA:BB:CC:DD:EE:FF`, `raop_rtp_mirror starting mirroring`, then sends picture and sound with `gst-launch-1.0` over the `-vrtp` and `-artp` text it was given |
| `line <text>` | prints that text |
| `stop` | closes the picture connection and opens a new one, as when mirroring ends |
| `crash` | exits with code 1 |

It ends on SIGTERM, together with the `gst-launch-1.0` it started. The picture is `videotestsrc is-live=true pattern=ball` at 1200x1600, 30 a second, `x264enc key-int-max=100000 tune=zerolatency speed-preset=ultrafast`, profile high, one full picture at the start; the sound is `audiotestsrc is-live=true` at 44100, 2 channels.

---

### Task 1: The copies and the bridge (Codex)

**Files:** create `src/main/airplay.ts`, `src/main/bridge.ts`, `test/airplay.test.ts`, `test/bridge.test.ts`, `test/fake-uxplay.mjs`; modify `src/main/index.ts`, `src/main/server.ts` (the optional `slot`), `src/preload.ts` (event type), `src/shared/protocol.ts` (export the name cleaning as `cleanName(name: string): string`, used by both), `electron-builder.yml`.

**Produces:**

```ts
// bridge.ts
export type Bridge = { picturePort: number; soundPort: number; handle(m: ComputerMessage): void; close(): Promise<void> };
export function openBridge(o: {
  onSignal(m: Extract<PhoneMessage, { type: 'offer' | 'ice' }>): void;
  onPictureEnd(): void;   // a picture connection closed
  onLinkLost(): void;     // the page's side failed, or was lost for 5 s
}): Promise<Bridge>;

// airplay.ts
export type Airplay = {
  send(slot: string, m: ComputerMessage): void;
  disconnect(id: string): boolean;   // a slot (cancel its code) or a device; false if it is neither
  forget(): Promise<void>;           // forgets every iPhone
  close(): Promise<void>;
};
export function startAirplay(o: {
  program: string; dir: string; computerId: string; port: number;
  onEvent(e: AirplayEvent): void;
  timings?: { quickExitMs?: number; retryMs?: number; codeMs?: number };  // 5000, 30000, 120000
}): Airplay;
```

**Bridge:** one TCP server each for picture and sound on 127.0.0.1, port chosen by the system. Packets have a 2-byte big-endian length in front (RFC 4571) and are split across reads. Copy the werift setup from the experiment exactly: H.264 payload type 96 with `packetization-mode=1;profile-level-id=42e01f;level-asymmetry-allowed=1`, Opus 111 with `rtcpFeedback: [{ type: 'nack' }]`, `iceServers: []`, `iceUseDefaultStunServer: false`, `iceGatheringCompletion: 'standard'`, `pendingRtp: false`, `retransmissionHistory: { maxPackets: 2048 }`, two `sendonly` transceivers. UxPlay replaces its sound sender when the sound format changes, and a new one starts from random numbers: continue sequence numbers and timestamps from the last packet (timestamps by the time that passed, at 90000 or 48000 a second), so the page hears one unbroken stream.

**Copies:** arguments, in this order:

```
-n <name> -nh -p <port> -m <hardware address> -key <dir>/airplay/<n>.key -pin -reg <dir>/airplay/<n>.clients
-s 1600x1600@60 -fps 30 -vs fakesink -as fakesink
-vrtp "config-interval=-1 pt=96 aggregate-mode=zero-latency ! rtpstreampay ! tcpclientsink host=127.0.0.1 port=<picturePort> sync=false"
-artp "pt=96 ! rtpL16depay ! audioconvert ! audioresample ! opusenc frame-size=10 ! rtpopuspay pt=111 ! rtpstreampay ! tcpclientsink host=127.0.0.1 port=<soundPort> sync=false"
```

- `<dir>/airplay` is made with mode 0700. The hardware address is `02:` plus 5 bytes of SHA-256 of `<computerId>/<n>`, so it stays the same. The device's UUID is made from SHA-256 of its deviceID the same way every time.
- Output is read line by line from both streams, whole lines only and with `^…$`, because UxPlay also prints text that devices send: `Initialized server socket(s)` (ready), the PIN line, `connection request from <name> (<model>) with deviceID = <id>` (greedy name), `raop_rtp_mirror starting mirroring`.
- A copy goes `starting → spare → live → ended`. It is live at "starting mirroring" after a connection request; then `connected` goes out. It ends when the picture connection closes while live, the program exits, the page's link is lost, X or Cancel is used, or its iPhone goes live on another copy (end the old one first). Ending sends `stopped` (if live), `code-gone` (if a code is shown) and `slot-gone` at once, then SIGTERM, and SIGKILL after 2 s. The same number starts again only after the program has exited and its bridge is closed.
- After every change: the lowest number that isn't live is the spare. Start it if it isn't running, and end a higher spare that shows no code. So the first iPhone always finds "Chill Mirroring".
- `code-gone` goes out when the copy goes live, when a connection request arrives, or after `codeMs`.
- A program that can't start, or exits by itself within `quickExitMs` of starting, sends `{ kind: 'airplay', problem }` with its last `*** ERROR: ` line (without that prefix), else its last line on stderr, else `UxPlay stopped (<exit code>)`; a missing program gives `UxPlay isn't installed`. It is tried again after `retryMs`. Any other exit restarts it at once. Ready sends `{ kind: 'airplay', name }`.
- `forget()` ends every copy that isn't live, deletes the `.key` and `.clients` files of all numbers, and starts the spare again. Live iPhones stay, as Android phones do.

**index.ts:** start it after the Android server, also when that one failed. The program is `CHILL_UXPLAY`, else `<resources>/uxplay/uxplay` when packaged, else `uxplay/out/uxplay` in the project. `chill:send` goes to both; `chill:disconnect` to `server` only if `airplay.disconnect(id)` is false; `chill:forgetAll` also calls `airplay.forget()`. Closing waits for both. Events for a page that isn't ready are kept already.

**electron-builder.yml:** `linux.extraResources` copies `uxplay/out` to `uxplay`. `deb.depends` is the default list (`libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0`) plus `avahi-daemon, libavahi-compat-libdnssd1, libplist-2.0-4, libssl3t64 | libssl3, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good, gstreamer1.0-plugins-bad, gstreamer1.0-libav`.

- [ ] **Step 1:** Write `test/fake-uxplay.mjs`, then the failing tests. `airplay.test.ts` drives the fake over its command port (ports from 27300 up, short timings) and answers the offers with werift. Test names: `the spare is announced, and an iPhone that starts becomes a connected phone`, `a second spare starts when the first is taken, and the first name comes back when it is free`, `a code is shown, replaced and taken away`, `X ends mirroring and frees the copy`, `closing the picture ends the phone`, `an iPhone that comes back on another copy replaces itself`, `text sent by a device can't pass for a message` (lines such as `x raop_rtp_mirror starting mirroring` do nothing), `names are cleaned` (`A (b) c` keeps its brackets; 200 characters become 64), `a program that can't start is reported and tried again later, not in a loop`, `forgetting deletes the keys and keeps live phones`, `closing leaves nothing running`. `bridge.test.ts`: `packets split over reads arrive whole and in order`, `a new sender continues the numbers`, `the ports are only open on this computer`, `losing the page is reported`.
- [ ] **Step 2:** `node --test test/airplay.test.ts test/bridge.test.ts` fails because the modules don't exist.
- [ ] **Step 3:** Implement both files, then the small changes in the others.
- [ ] **Step 4:** `npm test` and `npx --no-install tsc --noEmit` pass (type errors in `src/renderer/` or `test/e2e/` belong to the other tasks).

### Task 2: The page (Claude through agy)

**Files:** modify `src/renderer/app.ts`, `src/renderer/index.html`, `src/renderer/style.css`. `link.ts` stays as it is.

- `slots: Map<string, PhoneLink>`: the first `slot-signal` for a slot creates `new PhoneLink(slot, m => chill.send(slot, m), onTrack)`; its `onTrack` shows the video of whichever phone uses that link. `slot-gone` closes and forgets it.
- `connected` with a `slot` creates the phone with that link instead of a new one, and shows the video at once if the stream already has tracks. If a phone with that ID is still there, remove it first (keeping its place in `order`).
- `code` adds a row to `#requests` in the existing strip, `role="alert"`: text `Type <code> on your iPhone or iPad`, the code in `<strong class="code">` (`20px`, `600`, monospace, `tabular-nums`), and a `Cancel` button (`aria-label="Cancel code <code>"`) that calls `chill.disconnect(slot)` and removes the row. A new code for the same slot replaces the text in place. It closes an open Add phone panel and counts towards the three rows shown, as Android requests do. `code-gone` and `slot-gone` remove it.
- The setup template gets, after the Android line: `<p class="iphone"><strong>iPhone or iPad:</strong> Open Control Centre, tap Screen Mirroring, and pick “<span class="airplay-name">Chill Mirroring</span>”.</p>` and `<p class="airplay-problem" role="status" hidden></p>`. `airplay` events fill both places (the empty grid and the panel): a name shows the first line and hides the second; a problem hides the first and shows `iPhone mirroring couldn't start (<problem>). Android phones still work.` in the `--warning-*` colours.

- [ ] **Step 1:** Implement. **Step 2:** `node build.mjs` works and `npx --no-install tsc --noEmit` shows no errors in `src/renderer/`.

### Task 3: Screen tests (Claude through agy, second account)

**Files:** create `test/e2e/iphone.spec.ts`; modify `test/e2e/rig.ts`.

- `rig.launch` adds `CHILL_UXPLAY` (the fake's path) and `CHILL_AIRPLAY_PORT` = `27400 + 100 * info.parallelIndex` to the environment, for every test. `Fixture` gets `iphone(n: number, command: string): Promise<void>`, which connects to copy *n*'s port (retrying for up to 10 s), sends the command and waits for `ok`. `launch` takes a third argument, extra environment variables.
- Tests: `an iPhone shows its code, then its screen, with sound` (code row text and Cancel; row gone after start; tile named `My iPad`; `playing()`; the video isn't muted; the sound button mutes it); `an iPhone and an Android phone share the grid and can swap places`; `two iPhones play at the same time`; `X removes the iPhone and it can come back` ; `the tile goes away when mirroring stops, without "Reconnecting"`; `an iPhone pops out and comes back, still playing`; `Add phone names the copy to pick` (`Chill Mirroring`, then `Chill Mirroring 2` while the first is in use); `if iPhone support can't start, Add phone says why and Android still works` (`CHILL_UXPLAY=/nonexistent`); `an iPhone's picture has no lasting delay` (the middle `jitterBufferDelay / jitterBufferEmittedCount` over 3 s is under 80 ms, read as the Wi-Fi hiccup test in `grid.spec.ts` does).

### Task 4: Join, review and ship (Claude Code)

- [ ] Review each diff, run everything, and send faults back to whoever wrote them.
- [ ] Run the real UxPlay inside the built app: announced on the Wi-Fi beside the user's own UxPlay, a code shown on the page when one is asked for.
- [ ] README (iPhone steps, firewall commands for TCP and UDP 47110:47199, building UxPlay, its licence), `docs/decisions.md`, version 1.1.0, installer, install.
- [ ] Ask before adding the firewall rules. Then the user tries the real iPad. Stop there.
