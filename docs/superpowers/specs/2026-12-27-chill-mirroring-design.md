# Chill Mirroring: design

Date: 2026-12-27
Status: approved 2026-12-27

## What it is

A computer app that shows several iPhone and Android screens at the same time, on Linux, Windows and Mac. Android phones connect through our own small app. iPhones use their normal Screen Mirroring button.

The reason for building it hasn't been stated. This design assumes one person watching several of their own phones on one computer, for personal use. Publishing or selling it would change the licensing section.

## What was asked for

- Mirror both iPhone and Android.
- Choose whether to share sound.
- Connect several phones at once.
- Show them as a grid or as individual windows.
- Rearrange the tiles.
- No ADB on Android.
- Run on Windows and Mac as well as Linux.

## Not included

- Controlling phones from the computer. Everything is view-only.
- Recording or screenshots.
- Mirroring over the internet. Phones and computer must be on the same network.
- Resizing single tiles by hand. The chosen layout sets the sizes.
- App store releases.

## What would make it a failure

- The phone's microphone is ever sent to the computer.
- Someone on the same Wi-Fi can put a screen on your computer without you accepting it.
- One phone dropping out disturbs the others.

## Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| Our own Android app | One install per phone, view-only. Works on all three systems, with sound | **Picked by the user** |
| Our app plus ADB | Adds mouse and keyboard control, but needs USB debugging and more setup | Not now; can be added later |
| Mirroring360's phone app | Sound needs a rooted phone, and it is made for Splashtop's own receiver | Rejected |
| Miracast | No Mac support, awkward on Linux | Rejected |
| Google Cast | Phones expect a certified receiver | Rejected |

## The computer app

### Grid view

```
+----------------------------------------------------------------+
| Chill Mirroring  [Grid | Windows]  [Layout: Standard v]        |
|                                                   [Add phone]  |
+----------------------------------------------------------------+
|  +-------------------------+    +-------------------------+    |
|  |         Pixel 8         |    |         iPhone          |    |
|  |     [sound][pop][x]     |    |     [sound][pop][x]     |    |
|  +-------------------------+    +-------------------------+    |
|  +--------------------------------------------------------+    |
|  |                        Galaxy S                        |    |
|  |                   [no sound][pop][x]                   |    |
|  +--------------------------------------------------------+    |
+----------------------------------------------------------------+
```

**Layouts.** The user picks one from the Layout menu, and it is remembered:

| Layout | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
|---|---|---|---|---|---|---|---|
| **Standard** (default, as the user asked) | 2+1 | 2+2 | 3+2 | 3+3 | 3+3+1 | 3+3+2 | 3+3+3 |
| **Side by side** | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| **One big** | 1 big, 2 | 1 big, 3 | 1 big, 4 | 1 big, 5 | 1 big, 6 | 1 big, 7 | 1 big, 8 |

Numbers read from top to bottom.

- **Standard:** two phones per row up to 4 phones, three per row from 5 to 9, and four per row from 10 to 16 (the square root of the number of phones, rounded up). Rows fill from the top, and a shorter last row stretches to the full width.
- **One big:** the first phone fills the left half and the rest share the right half. Up to three others are stacked in one column; more than three go two per row.
- With one phone, every layout shows it full size. With two, Standard puts them side by side.

- Each phone keeps its shape and is centred as large as fits in its place. A sideways phone suits the wide bottom place best.
- Drag a tile onto another to swap the two, in any layout. With the keyboard: focus a tile, then use Ctrl+arrow keys (Cmd on Mac) to swap it with the one before or after.
- The order is remembered per phone, so a phone that reconnects returns to its place.
- **Sound button:** mutes or unmutes that phone on the computer. It shows "no sound" and is disabled when the phone isn't sharing any.
- **Pop out button:** moves that phone into its own window. Closing that window puts the tile back in the grid.
- **X button:** disconnects the phone. For an iPhone this restarts its copy of UxPlay, which ends mirroring on the phone.

### Windows view

Every phone gets its own window that can be moved and resized freely. The main window stays open. Closing a phone's window always puts it back in the main window, in either view. Switching back to Grid returns them all. The last view used is remembered, and a newly connected phone follows it. Closing the main window quits the app.

### Add phone

A panel with two short sets of steps:

- **Android:** install the app from its APK file (copied to the phone, since it isn't on an app store), open it, pick this computer. Also shows this computer's address for typing in by hand.
- **iPhone:** open Control Centre, tap Screen Mirroring, pick the name shown (for example "Chill Mirroring 2").

This panel is also what an empty grid shows.

### States

| Situation | What appears |
|---|---|
| New Android phone | "Pixel 8 wants to share its screen" with Accept and Decline |
| New iPhone | A 4-digit code to type on the iPhone |
| Android connection drops | The phone keeps retrying. The tile says "Reconnecting" for 10 seconds, then goes away |
| iPhone connection drops | The tile goes away; start Screen Mirroring again on the iPhone |
| Sharing stopped on the phone | The tile goes away at once |
| iPhone support can't start | A message in Add phone saying why; Android keeps working |

## The Android app

One screen with three parts:

1. Computers found on the network, plus "Type an address" for networks that block discovery.
2. A **Share sound** switch, remembered between uses.
3. **Start sharing**, which leads to Android's own "allow" prompt.

While sharing, it shows the computer's name and a Stop button. The notification also has Stop.

Android rules we can't change:

- The "allow" prompt appears every time.
- Android 14 and later lets the user share one app or the whole screen.
- On Android 15 QPR1 and later, locking the phone stops sharing.
- Sound capture needs the microphone permission, even though we never send the microphone.
- Some apps block sound capture, and protected video shows black.
- Sound also keeps playing on the phone. The app suggests turning the phone's volume down.

Minimum version: Android 10, the first version that allows sound capture. This avoids a second "no sound" version of the app.

## Sound on iPhone

An iPhone sends its sound whenever it mirrors, so there is no sound switch on the phone side. The tile's sound button is the switch.

## How it works

```
Android app  --- WebRTC over Wi-Fi ------------------+
                                                     v
iPhone --AirPlay--> UxPlay --local RTP--> bridge --> grid / windows
```

Every phone ends up as an ordinary WebRTC stream, so there is one kind of tile and one sound button for both.

### Computer app (Electron, TypeScript)

- **Main process:** announces the computer on the network (`_chillmirroring._tcp`), accepts phones over a secure WebSocket on TCP 47100, runs UxPlay, and saves settings.
- **One main page** holds all connections. Pop-out windows are opened from that page, so a stream can move between windows without reconnecting.
- Libraries: `ws`, `bonjour-service`, `selfsigned`, `werift`.

### Android app (Kotlin)

- WebRTC through `io.github.webrtc-sdk:android`.
- Screen through MediaProjection, sound through AudioPlaybackCapture.
- That library only records from the microphone, but lets us replace each block of audio before it is sent. We replace every block with captured phone sound. **If captured sound is missing for any reason, the block is filled with silence.** When Share sound is off, no audio track is created and the microphone is never opened.
- Video is capped at 1600 pixels on the long side and 30 frames per second. WebRTC lowers this by itself on weak Wi-Fi.

### iPhone bridge

- UxPlay 1.73 or later, run as a separate program. Its `-vrtp` and `-artp` options hand over the picture and sound. Ubuntu's packaged 1.68 is too old, so we build it.
- Each copy of UxPlay serves one iPhone. The app keeps one spare copy running, and starts another when an iPhone takes it.
- Copy number *n* (from 0) has its own name, its own hardware address, and three network ports starting at 47110 + 10*n*.
- Picture stays H.264. Sound is converted to Opus inside UxPlay's own pipeline. `werift` passes both to the main page.
- The app reads UxPlay's output for the phone's name, its ID and the 4-digit code.

## Safety

- **New phones need permission.** Android phones need Accept on the computer; iPhones need the code. Both are remembered after that, and the Add phone panel has "Forget all phones".
- **Encrypted.** The WebSocket uses TLS with a certificate made on first run. The phone remembers it and refuses a different one later. Picture and sound use WebRTC's built-in encryption.
- **Known limit:** the very first connection is trusted. Someone already attacking your Wi-Fi at that exact moment could pose as the computer.
- **Messages from phones are untrusted.** They are checked for size and shape, and phone names are shown as plain text.
- The bridge between UxPlay and the app listens only on this computer.

## Firewall

This computer's firewall service is active and may block phones from connecting. The README will give the exact commands to allow TCP 47100 and the iPhone ports from the local network only. The app won't change the firewall itself.

## Licensing

UxPlay is GPLv3, and its README says the legal status of the library it uses for Apple's FairPlay is unclear. That is acceptable to try for personal use. Before publishing or selling, this needs a proper look. UxPlay is kept as a separate program so it can be removed without touching Android support.

## Build order

1. **Prove the two risky parts** with throwaway code: UxPlay's picture and sound reaching an Electron page, and Android sound replacing the microphone.
2. **Linux app and Android app:** grid, windows, rearranging, sound.
3. **iPhone support** on Linux.
4. **Windows and Mac packages**, with iPhone support on each. They won't be signed, so both systems will show a warning on first open.

If part of step 1 fails, stop and bring the options back before continuing.

## Testing

- **Automatic:** tile order, each layout with 1 to 9 phones, message checks, remembering phones, reading UxPlay's output, and "missing sound becomes silence".
- **On this computer:** simulated phones, up to nine at once, checking grid, windows, rearranging, sound and dropouts.
- **Needs the user:** a real Android phone, a real iPhone, a Windows PC and a Mac. Nothing will be called working on a device until it has been tried there.

The Linux version is done when four phones stay connected for 30 minutes with sound switching, rearranging and both views working. That includes at least one real iPhone and one real Android phone; simulated phones make up the rest. Nine simulated phones must also run in every layout for 10 minutes without freezing. If this computer can't keep up, lower the picture size when more than four phones are connected. Windows and Mac are done when one of each phone works there.

## Calls made without asking

- Android 10 as the oldest supported version.
- Sound starts on when a phone shares it.
- iPhones need a code the first time.
- 1600 pixels and 30 frames per second.
- No fixed limit on phones; nine is the most that gets tested.
- The name "Chill Mirroring", from the folder name.
- Seven phones as 3+3+1, following the user's 3+3+3 for nine.
- The Side by side and One big layouts, as alternatives to Standard.

## Left to the builder

Visual style, file layout, exact message format, test tools, and how GStreamer is packaged for Windows and Mac.
