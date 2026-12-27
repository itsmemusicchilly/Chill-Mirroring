# Android sound proof: PASS (2026-12-27, Android 14 emulator)

- While the tone played, received sound peaked at 440 Hz every second. When it stopped, received sound was exactly 0.
- The microphone's own signal (peak 8) never reached the receiver: sent peak was 0 during silence.
- One short read at the start, none after.

Needed by the real app:
- Manifest must include INTERNET and ACCESS_NETWORK_STATE. Without the second, the WebRTC library aborts the whole app.
- Sound lagged by about 1 to 2 seconds. The capture queue (1 second) fills before the first send and never drains, because both sides then run at the same speed. Throw away whatever is queued at the first callback, and use a small buffer.
- One MediaProjection serves both picture and sound: take it from ScreenCapturerAndroid after startCapture.
- A still screen sends no new frames. That is normal, not a freeze.
