# Chill Mirroring

<img src="desktop/assets/icon.png" width="96" alt="Chill Mirroring icon">

Shows the screens of your Android phones on your computer, several at once, with or without their sound. Phones connect straight to your computer over your own Wi-Fi: no account, no cable, no ADB, no server in between.

- **Works now:** Linux computer, Android 10 or newer. Tested so far on one real phone (Infinix NOTE 40), an Android 14 emulator, and with nine simulated phones for 10 minutes.
- **Not yet:** iPhone, Windows and Mac.

## Install

**Computer (Ubuntu or Debian)**

```bash
sudo apt install ./chill-mirroring_1.0.1_amd64.deb
```

**Phone**

1. Copy `chill-mirroring.apk` to the phone and open it.
2. Android asks whether to allow installing from this source. Allow it for the app you opened the file with.
3. Play Protect may say it doesn't know the developer, because the app isn't from the Play Store.

## Open the firewall

Skip this if your computer has no active firewall (`sudo ufw status` says `inactive`).

Find your network, for example `192.168.1.0/24`:

```bash
ip route | grep -v default | grep -E 'wl|en|eth'
```

Then allow phones on that network only, using your own network in both commands:

```bash
sudo ufw allow from 192.168.1.0/24 to any port 47100 proto tcp comment 'Chill Mirroring'
```

```bash
sudo ufw allow from 192.168.1.0/24 to any port 5353 proto udp comment 'Chill Mirroring finds phones'
```

The first one lets phones connect. The second lets them find the computer by name; without it you can still type the address. To undo them, run the same commands with `delete` after `ufw`.

## Share a screen

1. Open Chill Mirroring on the computer, then on the phone. Both must be on the same network.
2. On the phone, pick your computer, or tap **Type an address** and enter the one shown under **Add phone**.
3. Switch **Share sound** on or off, then tap **Start sharing** and allow it. If Android offers a choice, pick the entire screen.
4. On the computer, click **Accept**. You only do this the first time for each phone.

To stop, tap **Stop** on the phone (in the app or its notification), or click **X** on the computer.

On the computer you can:

- **Rearrange:** drag a tile onto another, or press Ctrl+Left or Ctrl+Right.
- **Change the layout:** Standard, Side by side, or One big.
- **Use separate windows:** **Windows** gives every phone its own; the arrow button on a tile does it for one phone.
- **Mute** one phone with its speaker button.
- **Forget all phones** (under **Add phone**), so each must be accepted again.

## Limits

- Sound also keeps playing on the phone. Turn the phone's volume down to avoid an echo.
- Some apps don't allow their sound to be shared, and protected video shows black. Android decides this.
- Android asks for permission every time you start sharing.
- Swiping the phone app away doesn't stop sharing, because the notification still has **Stop**. If you turned its notifications off, swiping it away does stop sharing.
- Guest and office Wi-Fi often stop devices from seeing each other. Use a home network or a hotspot.
- If the computer changes network while the app is open, close and reopen the app.
- The first connection to a computer is trusted. After that, the phone warns you if the computer's identity changes.

## If a phone can't connect

| What you see | Try |
|---|---|
| The computer isn't in the list | Check both are on the same Wi-Fi, then type the address |
| "Couldn't reach" | Open the firewall as above, and check the computer's app is open |
| "Computer changed" | Choose **Forget** only if you reset or reinstalled that computer |
| "Port 47100 is already in use" | Close the other copy of the app |

## Build it yourself

Computer app, in `desktop/` (Node 26):

```bash
npm install && npm run dist
```

The installer ends up in `desktop/build/`. `npm test` runs the quick tests; `npm run e2e` tests the real window with simulated phones and needs Google Chrome.

Phone app, in `android/` (JDK 21 and the Android SDK):

```bash
./gradlew assembleRelease testDebugUnitTest
```

The APK ends up in `android/app/build/outputs/apk/release/`. Android only installs an update that was built on the same computer as the version on the phone, because it is signed with that computer's own debug key.

To change the icon, replace `desktop/assets/oc.png` and run `node assets/make-icon.mjs` in `desktop/`.

The design is in [docs/superpowers/specs](docs/superpowers/specs/2026-12-27-chill-mirroring-design.md).
