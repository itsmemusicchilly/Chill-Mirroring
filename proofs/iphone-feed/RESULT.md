# iPhone-style stream proof: PASS with two settings (2026-12-27)

Stream: H.264 High, 1080x2340, 30 fps, one keyframe at the very start, plus Opus sound, relayed by werift into an Electron page.

| Setup | Frames in 30 s | Freeze |
|---|---|---|
| Default (hardware decoding) | 1 or 2 | Frozen for good |
| `disable-accelerated-video-decode` and `profile-level-id=42e01f`, over TCP | 900 of 900 | None (longest gap 97 ms) |
| Same, over UDP | 900 of 900 | None (longest gap 83 ms) |

Why the default fails: Electron starts a hardware decoder, which crashes the graphics process on this computer (NVIDIA plus AMD). It falls back to software and asks for a new keyframe, and none ever comes. With hardware decoding off, the page refuses H.264 High unless the offer announces a basic profile; the software decoder then plays High without trouble.

If the page connects after the stream has started: no picture at all. The page must be connected before the iPhone starts.

Needed by the real app:
- Always start Electron with `disable-accelerated-video-decode`.
- Plan 2: connect each spare iPhone slot to the page in advance, and use TCP (`rtpstreampay ! tcpclientsink`) so nothing is lost between UxPlay and the app.
- Attach the stream to `<video>` only when a track arrives; an empty one keeps the page loading forever.

Not tested: a real iPhone or UxPlay itself.
