# Chill Mirroring, Plan 1: Linux app and Android app

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's own rules, the agent named in each task writes the code; Claude Code runs commands, reviews every diff, tests and commits.

**Goal:** Mirror several Android phones, with optional sound, to a Linux app that shows them in a grid or in separate windows, and prove that iPhones can be added next.

**Architecture:** An Electron app accepts phones over a TLS WebSocket and receives picture and sound over WebRTC. One page owns every connection; pop-out windows are children of that page, so a stream moves without reconnecting. The Android app captures the screen and phone sound and sends them with WebRTC.

**Tech Stack:** Electron 45, TypeScript 7, esbuild, `ws`, `bonjour-service`, `selfsigned`; Kotlin, `io.github.webrtc-sdk:android:150.7871.10`, OkHttp; `node --test`, Playwright with installed Google Chrome, JUnit 4.

**Spec:** `docs/superpowers/specs/2026-12-27-chill-mirroring-design.md`

## The three plans

1. **This one:** both proofs, Linux app, Android app (spec build steps 1 and 2).
2. **iPhone support on Linux** (step 3). Written after Task 1 shows what works.
3. **Windows and Mac packages** (step 4).

## Global Constraints

- View-only. No recording, no internet relay, no resizing of single tiles.
- Android 10 (API 29) minimum; `compileSdk` and `targetSdk` 34. Package name `com.chill.mirroring`.
- Signalling on TCP 47100; network name `_chillmirroring._tcp`.
- Video at most 1600 pixels on the long side, 30 frames per second.
- Microphone audio must never leave the phone. Missing captured sound becomes silence. With Share sound off, no audio track exists and the microphone is never opened.
- Every new Android phone needs Accept on the computer. Phone names are shown with `textContent` only.
- Electron: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- The app never changes firewall settings.
- Only the libraries listed above, plus `werift` in Task 1.

## Review Focus

1. **Someone reuses a known phone's ID without its token:** the Accept prompt appears again and the real phone's tile is untouched. (Task 4)
2. **Wi-Fi vanishes with no goodbye:** the tile says "Reconnecting" within 8 seconds and goes 10 seconds later. (Task 4)
3. **A phone drops while popped out or being dragged:** its window closes, and the other phones keep playing in the same order. (Task 7)
4. **Two phones have the same name:** both appear, and buttons affect only their own phone. (Task 6)
5. **Port 47100 is taken, or the settings file is damaged:** the app opens and says what is wrong. (Tasks 4 and 6)

## Files

```
desktop/
  src/shared/   protocol.ts  layout.ts  order.ts
  src/main/     index.ts  server.ts  trust.ts  settings.ts  cert.ts  discovery.ts
  src/preload.ts
  src/renderer/ index.html  style.css  app.ts  link.ts  grid.ts  popout.ts
  test/         *.test.ts (unit)   e2e/*.spec.ts   fake-phone.ts
android/app/src/main/java/com/chill/mirroring/
  MainActivity.kt  ShareService.kt  Signaling.kt  Protocol.kt  Trust.kt  Audio.kt  CaptureSize.kt  Discovery.kt
proofs/         throwaway code from Tasks 1 and 2, deleted in Task 10
```

## Before Task 1

- [ ] Claude Code runs `git init`, adds a `.gitignore` (`node_modules/`, `dist/`, `build/`, `.gradle/`, `local.properties`, `*.apk`, `*.deb`) and commits the spec and this plan. Commits stay on this computer; nothing is pushed.

## Who does what

| Agent | Tasks | Quota left on 2026-12-27 |
|---|---|---|
| Codex | 1, 3, 4, the main-process part of 6; reviews 8 and 9 | not shown by the tool |
| `agy3` (Claude Sonnet 5.5) | All Android work: 2, 8, 9 | Claude 100% |
| `agy5` (Claude Sonnet 5.5) | The Linux screens: 6, 7 | Claude 96% |
| `agy2` | Gemini 4 Hydrogen: 5. Claude Sonnet 5.5, read-only: reviews 4, 6 and 7 | Gemini 99%, Claude 44% |
| Claude Code | Runs commands, checks every change, commits, 10 | |

- `agy2` writes only the design, because it has the least Claude quota left.
- No two agents write in the same folder at the same time. `agy3` stays in `android/`, `agy5` in `desktop/src/renderer/`, and Codex in the rest of `desktop/`.
- If one runs out, its tasks go to another of these three `agy` accounts, then down the user's fallback chain. Grok and the main `agy` account were logged out on 2026-12-27.

## Order

| Stage | Running at the same time |
|---|---|
| A | Task 1 (Codex), Task 2 (`agy3`) |
| B | Task 3 (Codex), Task 5 (`agy2`), Task 8 (`agy3`) |
| C | Task 4 (Codex), Task 9 steps 1 and 2 (`agy3`) |
| D | Task 6 (`agy5` and Codex) |
| E | Task 7 (`agy5`), Task 9 step 3 on the emulator (`agy3` fixes what fails) |
| F | Task 10 (Claude Code) |

If either proof in stage A fails, stop and bring the options to the user.

---

### Task 1: Prove an iPhone-style stream reaches an Electron page

**Agent:** Codex. **Files:** `proofs/iphone-feed/`

UxPlay itself can't be built yet: it needs system packages that only the user can install. This proves the uncertain part without it. An iPhone may send a full picture (keyframe) only at the start, so the test stream must do the same.

- [ ] **Step 1:** Send H.264 High profile, 1080x2340, 30 fps, **with only one keyframe at the start** (`x264enc key-int-max=100000 tune=zerolatency`), through `rtph264pay config-interval=1` to `udpsink` on 127.0.0.1. Send a 440 Hz tone through `rtpL16pay pt=96 ! rtpL16depay ! audioconvert ! audioresample ! opusenc ! rtpopuspay pt=111` to a second port. This is the text UxPlay will be given.
- [ ] **Step 2:** In an Electron main process, relay both ports with `werift` to an `RTCPeerConnection` in the page. Connect the page before the stream starts.
- [ ] **Step 3:** Run for 60 seconds. Pass means `getStats()` shows over 1,500 decoded frames, no freeze over 1 second, and an audio level above 0.
- [ ] **Step 4:** Write the result in `proofs/iphone-feed/RESULT.md`, including what happens if the page connects late.

### Task 2: Prove phone sound can replace the microphone

**Agent:** Claude via `agy3`. **Files:** `proofs/android-sound/`

- [ ] **Step 1:** Make a minimal Android app that starts screen capture, builds an `AudioRecord` with `AudioPlaybackCaptureConfiguration`, and overwrites each block in `JavaAudioDeviceModule.Builder.setAudioBufferCallback`. Use stereo input. Turn off hardware echo cancelling and noise suppression, and set `googEchoCancellation`, `googNoiseSuppression` and `googAutoGainControl` to `false`. A debug-only screen plays a 440 Hz tone.
- [ ] **Step 2:** Run it on the `chill_phone` emulator, connected to a second in-app peer connection. Allow capture for the test with `adb shell appops set <package> PROJECT_MEDIA allow`.
- [ ] **Step 3:** Pass means the received sound peaks at 440 Hz (within 10 Hz) while the tone plays, and is all zeros when it stops.
- [ ] **Step 4:** Write `proofs/android-sound/RESULT.md`.

### Task 3: Shared rules: messages, layouts, order

**Agent:** Codex. **Files:** create `desktop/package.json`, `desktop/tsconfig.json`, `desktop/src/shared/*.ts`; test `desktop/test/{protocol,layout,order}.test.ts`

**Interfaces (produces):**

```ts
// protocol.ts
export const PORT = 47100, MAX_MESSAGE_BYTES = 65536;
export type Ice = { type: 'ice'; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };
export type PhoneMessage =
  | { type: 'hello'; v: 1; deviceId: string; name: string; audio: boolean; token?: string }
  | { type: 'offer'; sdp: string } | Ice | { type: 'stop' };
export type ComputerMessage =
  | { type: 'pending' } | { type: 'accepted'; token: string } | { type: 'declined' }
  | { type: 'answer'; sdp: string } | Ice | { type: 'stop' };
export function parsePhoneMessage(raw: string): PhoneMessage | null;
// layout.ts
export type LayoutName = 'standard' | 'side' | 'big';
export function layoutRows(name: LayoutName, count: number): { big: boolean; rows: number[] };
// order.ts: saved order includes phones that are not connected
export function placePhone(order: string[], id: string): string[];
export function swapPhones(order: string[], a: string, b: string): string[];
```

- [ ] **Step 1: Write failing tests**

```ts
const standard = { 1: [1], 2: [2], 3: [2,1], 4: [2,2], 5: [3,2], 6: [3,3], 7: [3,3,1], 8: [3,3,2], 9: [3,3,3], 10: [4,4,2] };
for (const [n, rows] of Object.entries(standard)) assert.deepEqual(layoutRows('standard', +n), { big: false, rows });
assert.deepEqual(layoutRows('side', 5), { big: false, rows: [5] });
assert.deepEqual(layoutRows('big', 1), { big: true, rows: [] });
assert.deepEqual(layoutRows('big', 4), { big: true, rows: [1,1,1] });   // rows = the phones beside the big one
assert.deepEqual(layoutRows('big', 6), { big: true, rows: [2,2,1] });
assert.deepEqual(placePhone(['a','b'], 'a'), ['a','b']);
assert.deepEqual(placePhone(['a'], 'b'), ['a','b']);
assert.deepEqual(swapPhones(['a','gone','b'], 'a', 'b'), ['b','gone','a']);
```

  `parsePhoneMessage` returns `null` for: invalid JSON, an unknown `type`, `v` other than 1, a `deviceId` that isn't a UUID, a name that is empty after trimming, and `audio` that isn't a boolean. It strips control characters from names and cuts them to 64 characters.
- [ ] **Step 2:** Run `npm test` in `desktop/`. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement the three files. Standard uses `Math.ceil(Math.sqrt(count))` phones per row.
- [ ] **Step 4:** Run `npm test` and `npx tsc --noEmit`. Expected: PASS. Commit.

### Task 4: Connection server, permission and settings

**Agent:** Codex; Claude via `agy2` reviews. **Files:** create `desktop/src/main/{server,trust,settings,cert,discovery}.ts`; test `desktop/test/{server,trust,settings}.test.ts`

**Interfaces (produces):**

```ts
export type Settings = { computerId: string; layout: LayoutName; view: 'grid' | 'windows'; order: string[];
  trusted: Record<string, { name: string; tokenHash: string }> };
export function loadSettings(dir: string): { settings: Settings; warning?: string };
export function saveSettings(dir: string, s: Settings): void;           // write a temp file, then rename
export function loadOrCreateCert(dir: string): Promise<{ key: string; cert: string }>; // key file mode 0600
export function issueToken(s: Settings, deviceId: string, name: string): string;       // 32 random bytes; stores only the SHA-256
export function isTrusted(s: Settings, deviceId: string, token?: string): boolean;     // timingSafeEqual
export type ServerEvent =
  | { kind: 'request'; connId: string; name: string } | { kind: 'request-gone'; connId: string }
  | { kind: 'connected'; deviceId: string; name: string; audio: boolean }
  | { kind: 'signal'; deviceId: string; message: PhoneMessage }
  | { kind: 'dropped' | 'stopped'; deviceId: string };
export type PhoneServer = { accept(connId: string): void; decline(connId: string): void;
  send(deviceId: string, m: ComputerMessage): void; disconnect(deviceId: string): void; close(): Promise<void> };
export function startServer(o: { port: number; key: string; cert: string;
  isTrusted(id: string, token?: string): boolean; issueToken(id: string, name: string): string;
  onEvent(e: ServerEvent): void }): Promise<PhoneServer>;               // rejects with code EADDRINUSE
export function advertise(o: { name: string; computerId: string; port: number }): () => void; // TXT: v=1, id=<computerId>
```

- [ ] **Step 1: Write failing tests**, using real `ws` clients on a random port:
  - `new phone gets pending, then accepted with a token, only after accept()`
  - `signals before acceptance are ignored`
  - `known phone with its token connects without a request event`
  - `known deviceId with a wrong or missing token raises a request and leaves the live phone connected`
  - `the same trusted phone connecting again replaces its old connection without a dropped event`
  - `a phone that stops answering pings is dropped within 8 seconds` (ping every 3 seconds, drop after 2 misses)
  - `no hello within 5 seconds, a message over 65536 bytes, or a 4th waiting request closes that connection only`
  - `loadSettings on damaged JSON returns defaults plus a warning and keeps the bad file as settings.broken.json`
- [ ] **Step 2:** Run `npm test`. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `npm test`. Expected: PASS. Commit.

### Task 5: Visual design

**Agent:** Gemini 4 Hydrogen via `agy2`. **Files:** `docs/design/ui.md`

- [ ] **Step 1:** Ask for colours, type, spacing, icons and every state for: main window, tile, layout menu, Add phone panel, Accept prompt, Reconnecting tile, pop-out window, and the Android screen. Light and dark. Give it the spec's sketch, layouts, states table and exact wording.
- [ ] **Step 2:** Check that it keeps the spec's behaviour, that text contrast is at least 4.5:1, and that every control has a visible keyboard focus. Commit.

### Task 6: The grid

**Agent:** Claude via `agy5`; Codex writes `main/index.ts`, `preload.ts` and `fake-phone.ts`; Claude via `agy2` reviews. **Files:** create those plus `desktop/src/renderer/{index.html,style.css,app.ts,link.ts,grid.ts}`; test `desktop/test/e2e/grid.spec.ts`

**Interfaces:**
- Consumes: everything from Tasks 3 and 4.
- Produces:

```ts
// preload.ts -> window.chill
type Chill = { onEvent(cb: (e: ServerEvent | { kind: 'problem'; text: string }) => void): void;
  accept(connId: string): void; decline(connId: string): void;
  send(deviceId: string, m: ComputerMessage): void; disconnect(deviceId: string): void;
  getState(): Promise<{ layout: LayoutName; view: 'grid' | 'windows'; order: string[]; addresses: string[] }>;
  saveState(s: { layout: LayoutName; view: 'grid' | 'windows'; order: string[] }): void; forgetAll(): void };
// link.ts
export class PhoneLink { constructor(deviceId: string, send: (m: ComputerMessage) => void);
  readonly stream: MediaStream; handle(m: PhoneMessage): Promise<void>; close(): void }
// grid.ts: moves existing <video> elements, never recreates them
export function renderGrid(root: HTMLElement, tiles: HTMLElement[], layout: LayoutName): void;
// fake-phone.ts: Chrome pages sending an animated canvas and a tone
export function startFakePhones(o: { count: number; audio: boolean; names?: string[] }): Promise<FakePhone[]>;
// FakePhone: stop(), dropNetwork(), rotate()
```

- [ ] **Step 1: Write failing Playwright tests** against the real app:
  - `an empty grid shows the Android steps and this computer's address` (iPhone steps are added in Plan 2, so the app never offers something that doesn't work yet)
  - `Forget all phones makes a known phone ask for permission again`
  - `Accept shows the phone; Decline does not`
  - `9 phones form 3 rows of 3; 7 form 3, 3 and 1 across the full width`
  - `switching layout and dragging one tile onto another keeps every video playing` (same `<video>` elements, `currentTime` still rising)
  - `Ctrl+ArrowRight swaps the focused tile with the next`
  - `order and layout survive a restart, and a returning phone takes its old place`
  - `the sound button mutes one phone only, and says "no sound" when the phone shares none`
  - `two phones with the same name both appear; X on one leaves the other`
  - `a lost phone shows "Reconnecting", then leaves after 10 seconds; one that returns keeps its tile`
  - `if port 47100 is taken, the window says so`
- [ ] **Step 2:** Run `npm run e2e`. Expected: FAIL. **Step 3:** Implement from `docs/design/ui.md`. Use `backgroundThrottling: false`, `autoplayPolicy: 'no-user-gesture-required'`, and turn off Chromium's `WebRtcHideLocalIpsWithMdns` feature in the app and in `fake-phone.ts`, because Android can't look up the hidden addresses. **Step 4:** Run `npm run e2e`. Expected: PASS. Claude Code also checks screenshots at 3, 7 and 9 phones. Commit.

### Task 7: Separate windows

**Agent:** Claude via `agy5`; Claude via `agy2` reviews. **Files:** create `desktop/src/renderer/popout.ts`; modify `app.ts`, `main/index.ts`; test `desktop/test/e2e/windows.spec.ts`

**Interfaces (produces):** `popOut(tile: HTMLElement, title: string, onClosed: () => void): { close(): void }`, using `window.open('about:blank')` and moving the tile into it. `main/index.ts` allows only `about:blank` children.

- [ ] **Step 1: Write failing tests:**
  - `popping out keeps the video playing, and closing the window returns the tile to its place`
  - `Windows view opens one window per phone, a new phone gets its own, and Grid brings all back`
  - `a phone that drops while popped out has its window closed after 10 seconds; the others keep playing in order`
  - `closing the main window closes everything`
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run. Expected: PASS. Commit.

### Task 8: Android connection code

**Agent:** Claude via `agy3`; Codex reviews. **Files:** create the Gradle project (Gradle 8.9, Android plugin 8.2.1, JDK 21), `Protocol.kt`, `Trust.kt`, `Signaling.kt`, `Audio.kt`, `CaptureSize.kt`; test `android/app/src/test/java/com/chill/mirroring/*Test.kt`

**Interfaces (produces):**

```kotlin
sealed interface ComputerMessage // Pending, Accepted(token), Declined, Answer(sdp), Ice(...), Stop
fun parseComputerMessage(raw: String): ComputerMessage?
fun replaceMicrophone(buffer: ByteBuffer, size: Int, read: (ByteBuffer, Int) -> Int)
fun captureSize(width: Int, height: Int): Pair<Int, Int>
class PinnedTrustManager(expected: String?, onFirstSeen: (String) -> Unit) : X509TrustManager
class Signaling(host: String, port: Int, pin: String?, listener: Listener) { fun send(json: JSONObject); fun close() }
// Listener: onFirstCertificate(sha256), onMessage(ComputerMessage), onIdentityChanged(), onLost()
```

- [ ] **Step 1: Write failing tests:**

```kotlin
// the buffer starts full of "microphone" bytes (0x55)
replaceMicrophone(buf, 960) { b, _ -> b.put(ByteArray(960) { 1 }); 960 }  // -> all 1
replaceMicrophone(buf, 960) { b, _ -> b.put(ByteArray(400) { 1 }); 400 }  // -> 400 of 1, then 560 of 0
replaceMicrophone(buf, 960) { _, _ -> -3 }                                // -> all 0
replaceMicrophone(buf, 960) { _, _ -> error("capture died") }             // -> all 0, does not throw
assertEquals(720 to 1600, captureSize(1080, 2400))
assertEquals(1600 to 720, captureSize(2400, 1080))
assertEquals(720 to 1280, captureSize(720, 1280))                         // never enlarges; always even numbers
```

  Also: a different certificate from the pinned one is refused and calls `onIdentityChanged`; with no pin, the first certificate is reported once.
- [ ] **Step 2:** Run `./gradlew testDebugUnitTest`. Expected: FAIL. **Step 3:** Implement. `replaceMicrophone` zeroes the whole block before reading. Hostname checks are off only because the exact certificate is pinned. **Step 4:** Run. Expected: PASS. Commit.

### Task 9: Android sharing and screen

**Agent:** Claude via `agy3`; Codex reviews. **Files:** create `ShareService.kt`, `Discovery.kt`, `MainActivity.kt`, layouts, strings, `AndroidManifest.xml`

**Consumes:** Task 8, and what Task 2 learned.

- [ ] **Step 1:** Build `ShareService`, a foreground service of type `mediaProjection`, plus `microphone` only when sharing sound. It says hello, waits for Accept, then sends the offer. It uses `captureSize` again on rotation. After a lost connection it retries every second for 20 seconds (the computer can take 8 seconds to notice, then waits 10) with the same `deviceId` and token, keeping the same capture. Stop, Android's own stop button and screen lock all send `stop`.
- [ ] **Step 2:** Build the screen from `docs/design/ui.md`: found computers, "Type an address", the Share sound switch, Start sharing, then the computer's name and Stop. Messages: waiting for Accept, declined, can't reach the computer, and "This computer's identity has changed" with Forget and Cancel. When sound is on, suggest turning the phone's volume down.
- [ ] **Step 3:** Run on the `chill_phone` emulator, typing the address `10.0.2.2`, with the real Linux app. Check: picture, tone, sound off (no audio track and no microphone indicator), rotation, Stop, and network off and on within 10 seconds. Commit.

### Task 10: Whole-app check, install file and README

**Agent:** Claude Code (checks and README); Codex fixes what it finds. **Files:** create `README.md`, `desktop/electron-builder.yml`; delete `proofs/`

- [ ] **Step 1:** Run nine simulated phones for 10 minutes, switching layouts and windows. Pass: no freeze over 2 seconds. If it fails, have the computer ask for 1280 pixels above four phones, and test again.
- [ ] **Step 2:** Build a `.deb` and a debug APK. Install and open the `.deb` only after the user agrees.
- [ ] **Step 3:** Write the README: installing both apps, sharing a screen, the limits, and firewall commands that open TCP 47100 and UDP 5353 to the local network only.
- [ ] **Step 4:** The user tries a real Android phone: picture, sound on and off, rotation, reconnecting. Record what was and wasn't tested. Commit.

The spec's 30-minute check with a real iPhone belongs to Plan 2.
