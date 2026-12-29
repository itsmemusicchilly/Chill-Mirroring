# Chill Mirroring

<img src="desktop/assets/icon.png" width="96" alt="Chill Mirroring icon">

Shows the screens of your phones and tablets on your computer, several at once, with or without their sound. They connect straight to your computer over your own Wi-Fi: no account, no cable, no ADB, no server in between. Android uses a small app; iPhone and iPad use their own Screen Mirroring button.

- **Works now:** Linux computer, Android 10 or newer. Tested so far on one real phone (Infinix NOTE 40), an Android 14 emulator, and with nine simulated phones for 10 minutes.
- **New:** iPhone and iPad. Also Android phones with the Mirroring360 Sender app. Four real Apple devices and two Android phones with Mirroring360 shared at the same time (2026-12-27). Picture and sound together work with Mirroring360 on a real Samsung phone. Not yet tried with a real iPhone.
- **New:** Windows and Mac. Built and tested on GitHub's own machines (2026-12-29): the automatic tests pass, and the installed app starts. Not yet tried there with a real phone.

## Install

Download the file for your computer, and the one for your Android phone, from the [latest release](https://github.com/itsmemusicchilly/Chill-Mirroring/releases/latest).

**Computer (Ubuntu or Debian)**

```bash
sudo apt install ./chill-mirroring_1.5.2_amd64.deb
```

**Computer (Windows 10 or 11, 64-bit)**

1. Open `chill-mirroring-setup_1.5.2.exe`. Windows warns that it doesn't know the maker, because the app isn't signed: click **More info**, then **Run anyway**.
2. The first time, Windows asks up to twice whether the app may use the network, once for Chill Mirroring and once for `uxplay` (the part for iPhone and iPad). Tick **Private networks** and allow both. This needs an administrator.

**Computer (Mac with macOS 15 or newer)**

1. Open `chill-mirroring_1.5.2_arm64.dmg` (Apple chip, M1 or newer) or `chill-mirroring_1.5.2_x64.dmg` (Intel) and drag the app to **Applications**.
2. Open it. macOS blocks it the first time, because the app isn't signed by a known developer: go to **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.
3. Allow it to find devices on your local network, and to accept incoming connections if macOS asks.

**iPhone and iPad** need nothing installed.

**Android phone**

1. Copy `chill-mirroring.apk` to the phone and open it.
2. Android asks whether to allow installing from this source. Allow it for the app you opened the file with.
3. Play Protect may say it doesn't know the developer, because the app isn't from the Play Store.

## Open the firewall

**Windows and Mac:** the questions above are enough. If you clicked them away, look for **Allow an app through Windows Firewall** (tick both programs under Private) or **System Settings > Privacy & Security > Local Network**. On Windows, your Wi-Fi must also be set to **Private network**.

**Linux:** skip this if your computer has no active firewall (`sudo ufw status` says `inactive`).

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

The first one lets Android phones connect. The second lets phones find the computer by name; on Android you can type the address instead, but an iPhone or iPad needs it.

For iPhone and iPad, two more:

```bash
sudo ufw allow from 192.168.1.0/24 to any port 47110:47199 proto tcp comment 'Chill Mirroring iPhone'
```

```bash
sudo ufw allow from 192.168.1.0/24 to any port 47110:47199 proto udp comment 'Chill Mirroring iPhone'
```

Only if you want to use the Mirroring360 app on an Android phone (its sound also needs the two for iPhone and iPad):

```bash
sudo ufw allow from 192.168.1.0/24 to any port 7100 proto tcp comment 'Chill Mirroring Mirroring360'
```

To undo any of them, run the same command with `delete` after `ufw`.

## Share a screen

**From Android**

1. Open Chill Mirroring on the computer, then on the phone. Both must be on the same network.
2. On the phone, pick your computer, or tap **Type an address** and enter the one shown under **Add phone**.
3. Switch **Share sound** on or off, then tap **Start sharing** and allow it. If Android offers a choice, pick the entire screen.
4. On the computer, click **Accept**. You only do this the first time for each phone.

To stop, tap **Stop** on the phone (in the app or its notification), or click **X** on the computer.

**From Android with Mirroring360 Sender**, if you'd rather use that app than ours

1. Open Chill Mirroring on the computer, then Mirroring360 on the phone. Tap **Chill Mirroring** in its list and allow screen sharing.
2. On the computer, click **Accept** within two minutes. This is asked every time, unless **Connect without asking** is on.

For sound, open **Settings** in Mirroring360, set **Audio source** to **Playing apps**, and allow it to record audio when it asks. The sound starts about a second after the picture. The picture is less sharp than with our own app.

**From an iPhone or iPad**

1. Open Chill Mirroring on the computer. Both must be on the same network.
2. Open Control Centre (swipe down from the top right corner), tap **Screen Mirroring**, and pick **Chill Mirroring**. Up to nine can share at once, all under that one name. If it's missing for a moment, another device has just connected; it comes back by itself.
3. The first time, type the 4-digit code shown on the computer. You only do this once for each iPhone or iPad.

To stop, tap **Screen Mirroring** again and then **Stop Mirroring**, or click **X** on the computer.

On the computer you can:

- **Rearrange:** drag a tile onto another, or press Ctrl+Left or Ctrl+Right (Cmd on a Mac).
- **Change the layout:** Standard, Side by side, or One big.
- **Use separate windows:** **Windows** gives every phone its own; the arrow button on a tile does it for one phone.
- **Full screen:** press F11, and F11 again to leave (Ctrl+Cmd+F on a Mac). This hides the top bar. It also works for a phone in its own window.
- **Mute** one phone with its speaker button.
- **Connect without asking** (a switch under **Add phone**, off at first): no **Accept** and no code for any device. Anyone on your Wi-Fi can then show their screen on your computer, so only use it at home. Devices that got in this way must ask again once you switch it off.
- **Forget all phones** (under **Add phone**), so each must be accepted, or type a code, again.

## Limits

- Sound also keeps playing on an Android phone. Turn its volume down to avoid an echo. An iPhone or iPad always sends its sound; mute it with its speaker button on the computer.
- Some apps don't allow their sound to be shared, and protected video shows black. Android decides this.
- On iPhone and iPad, some video apps switch to sending only their video, or nothing, when mirroring. Protected video shows black.
- Android asks for permission every time you start sharing.
- Mirroring360 sends its picture and sound over your Wi-Fi without encryption. Our own app encrypts them.
- Swiping the phone app away doesn't stop sharing, because the notification still has **Stop**. If you turned its notifications off, swiping it away does stop sharing.
- Guest and office Wi-Fi often stop devices from seeing each other. Use a home network or a hotspot.
- If the computer changes network while the app is open, close and reopen the app.
- The first connection to a computer is trusted. After that, the phone warns you if the computer's identity changes.

## If a phone can't connect

| What you see | Try |
|---|---|
| The computer isn't in the list | Check both are on the same Wi-Fi, then type the address |
| "Couldn't reach" | Open the firewall as above, and check the computer's app is open |
| "Chill Mirroring" isn't under Screen Mirroring | Check both are on the same Wi-Fi, look under **Add phone** for a message, and open the firewall as above |
| The iPhone finds it but can't connect | Add the two iPhone firewall rules above |
| "Computer changed" | Choose **Forget** only if you reset or reinstalled that computer |
| "Port 47100 is already in use" | Close the other copy of the app |
| Mirroring360 says it can't connect | Click **Accept** on the computer, and add the firewall rule for port 7100 above |
| Mirroring360 shows a picture but no sound | Set **Audio source** to **Playing apps** in Mirroring360's settings, then share again |
| One Android phone freezes and drops within half a minute, every time | On Linux, run `journalctl -b \| grep "Failed to set TPK"`. If it finds lines, the Wi-Fi card can't handle direct links to phones: turn them off with `sudo wpa_cli -i <Wi-Fi name> set tdls_disabled 1` (`ip link` shows the name, such as `wlp4s0`). This lasts until the computer restarts |
| "Mirroring360 can't connect: port 7100 is already in use" | Close the other program that receives screens, such as a separate UxPlay, then reopen the app |

## Build it yourself

Computer app, in `desktop/` (Node 26). First the part for iPhone and iPad, once; the top of the script lists what it needs:

```bash
./uxplay/build.sh
```

```bash
npm install && npm run dist
```

The installer ends up in `desktop/build/`. `npm test` runs the quick tests; `npm run e2e` tests the real window with simulated phones and needs Google Chrome.

For Windows and Mac, `.github/workflows/build.yml` does the same on GitHub's own machines: on the repository's **Actions** page, choose **Build desktop installers**, then **Run workflow**. The installers end up in a draft on the **Releases** page, which only people who can change the repository see until you publish it. Once a version is published its installers are never replaced, so raise `version` in `desktop/package.json` before building again. A Mac version can only be built on a Mac.

Phone app, in `android/` (JDK 21 and the Android SDK):

```bash
./gradlew assembleRelease testDebugUnitTest
```

The APK ends up in `android/app/build/outputs/apk/release/`. Android only installs an update that was built on the same computer as the version on the phone, because it is signed with that computer's own debug key.

To change the icon, replace `desktop/assets/oc.png` and run `node assets/make-icon.mjs` in `desktop/`.

## Other people's work

iPhone and iPad support runs [UxPlay](https://github.com/FDH2/UxPlay) 1.74 (not released yet, so built from its source at a fixed point) as a separate program, under the GPLv3; its licence is installed next to it. `desktop/uxplay/chill.patch` holds our changes. UxPlay's own README says the legal status of the library it uses for Apple's FairPlay is unclear. That is fine for trying at home, but look into it before you publish or sell this app.

The design is in [docs/superpowers/specs](docs/superpowers/specs/2026-12-27-chill-mirroring-design.md).
