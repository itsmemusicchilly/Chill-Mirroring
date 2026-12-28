# Decisions made while building

Things the design left open or that testing showed. Each line says what was decided, why, and what it costs if it turns out wrong.

## How it behaves

- **X means ask again.** A phone removed with X while it is offline must be accepted again. Before, it came back by itself. Cost: one extra Accept.
- **Swiping the phone app away doesn't stop sharing** while its notification, with Stop, is there. With notifications turned off, swiping does stop it. Cost: someone may expect swiping to always stop.
- **Closing the computer app tells phones to stop.** Before, they blamed the Wi-Fi.
- **Closing and reopening the computer app within about 20 seconds** can bring back a phone that was offline when it closed, without asking, even one removed with X.
- **Video must connect within 10 seconds, and the phone retries for 20 to 35 seconds,** then says it couldn't reach the computer. Cost: a very slow network may give up too early.
- **A phone checks its connection every 3 seconds.** Cost: a very slow network may count as lost.
- **A request ends after 2 minutes** as declined. Cost: a slower person must tap Start again.
- **At most three requests wait at once, and at most 100 connections are open.** Someone on the same Wi-Fi could fill the three places with fake requests. Nothing is shown without Accept, but new phones would have to wait.
- **The first connection to a computer is trusted.** A typed address is checked against the computer last used at that address.
- **The app accepts connections from any network the computer is on,** including a VPN. The firewall rules in the README limit it to the home network.
- **"One big" shows two phones per side row** above three phones.

## iPhone and iPad

- **UxPlay is the coming 1.74, not the released 1.73.7.** In 1.73.7 a device that never typed a code could get in, in three ways, and a device that typed the right code was refused. We proved both; 1.74 has neither problem, and `desktop/test/uxplay.test.ts` checks it. Cost: this version isn't officially released yet. Our patch only makes it report at once, end with the app, and give up its name once a device has taken it.
- **A name appears only once its link to the window is ready,** a moment after the app opens. An iPhone sends a full picture only at the start, so starting too early left the tile black.
- **Everyone sees one name, "Chill Mirroring".** At first each connected iPhone added another ("Chill Mirroring 2" and so on), which was confusing and asked for a code per name. Now a copy of UxPlay gives up the name once a device has taken it, and the next copy continues with the same name, address, key and list of known devices. Cost: the name is gone for a second or two after each connection. Tried with four real devices: each kept sending after the name moved on.
- **At most nine at once,** as many as the grid is made for.
- **Pictures are at most 1600 by 1600 and 30 a second.** UxPlay's normal 1920 by 1080 would make an upright iPhone only about 500 wide. Cost: slightly less sharp than the iPad's own screen.
- **A UxPlay copy ends when its iPhone stops, and a fresh one starts.** Slower by a moment than reusing it, but nothing is left over from the last phone.
- **The computer's own UxPlay, if there is one, is left alone.** Ours has other names and ports, and ignores its settings file.

## Connecting without asking

- **One switch covers all devices:** no Accept for Android phones, no code for iPhones and iPads. The user asked for it. It is off at first, because with it on anyone on the same Wi-Fi can put a picture and sound on the computer.
- **It lets devices in, but doesn't remember them.** Otherwise a stranger who connected once could still get in after it's switched off.
- **Switching it doesn't disturb connected devices.** Only the waiting UxPlay copy restarts, so the name is gone from iPhones for a second or two.

## Mirroring360

- **Phones with the Mirroring360 Sender app can connect too,** because the user asked for it. It finds the computer by the same "Chill Mirroring" name, then sends its picture the way old Apple TVs received it, always to port 7100. We worked this out from what two real phones send (Infinix NOTE 40 and Samsung SM-S928B, version 1.1.9.2).
- **It asks on the computer every time.** The app gives nothing that proves which phone it is, so remembering one would let anyone pretend to be it.
- **The answer is sent a line at a time until someone clicks Accept.** Mirroring360 gives up after 15 seconds of silence; this way it waits, and no picture is sent before Accept. Tested for 40 seconds on both phones; we allow two minutes.
- **Its sound takes a separate path.** Mirroring360 sends sound the way old AirPlay speakers got it, which UxPlay doesn't support. Our copy of UxPlay now only answers that request and points the phone to our app, which receives the sound (UDP ports 47113 to 47115, or the same places in the next two blocks of ten if they are taken) and plays it. Checked with a recording from the Samsung: nothing lost, no gaps.
- **Its sound has to wait for its picture.** Mirroring360 opens both at once, and if we accept the sound first, it never starts the picture. So the answer to the sound is only finished once the first picture data has arrived. Until then the phone gets the first line of the answer one character at a time, because it gives up after 5 seconds of silence. Measured on a Samsung SM-S948B, with a wait of 44 seconds.
- **Sound is matched to a phone by its Wi-Fi address,** because the sound carries no name. It is only played after Accept. Encrypted sound is refused, since no phone we tried sends it.
- **A phone that kept dropping was a Wi-Fi fault, not an app fault, so the app is unchanged.** The Samsung SM-S948B asks the computer for a direct Wi-Fi link (TDLS) seconds after it starts. This computer's MT7922 card accepts, then fails to set the key, so everything the phone sends is lost and the app hangs up after 10 seconds of silence. All six drops measured matched. Direct links are now turned off on this computer by `/etc/NetworkManager/dispatcher.d/50-no-tdls`, which is not part of the app. Waiting longer in the app would only have shown a frozen picture.
- **Port 7100 can't be changed.** A separate UxPlay started with `-p` uses it too, so only one of them can receive.

## How it is built

- **The computer decodes video in software.** The hardware decoder crashed on the computer this was built on. Cost: more processor use.
- **Each picture is shown as soon as it arrives.** Before, a real phone's pictures waited up to 1.1 seconds after small Wi-Fi hiccups, although only about 0.1 was needed; now about 0.003, 0.09 at worst. Cost: on bad Wi-Fi the picture may stutter instead of lagging.
- **Only Wi-Fi and cable addresses are announced to phones,** not those of containers or VPNs, which a phone can't reach.
- **A taken port no longer stops an iPad.** Our ports 47110 to 47199 lie where Linux also picks ports for other programs' connections, so one was sometimes taken and the iPad got no picture. UxPlay now uses the port 6 higher in that case. That one is free in our block and already open in the firewall. Port 47100, for our own Android app, can't move, because people may type the address by hand.
- **Old sound is thrown away when sharing starts,** or the sound would lag 1 to 2 seconds behind.
- **The video element gets its stream only once there is something to show,** or the window never finishes loading.
- **The phone app needs the "network state" permission,** because the video library stops without it.
- **The APK is signed with this computer's own debug key.** Updates must be built on the same computer.
- **Commits use the GitHub noreply address,** in this project only. The work is on the branch `build/linux-android`, directly in the project folder.
- **The visual design started before the two early experiments were finished,** and some steps were reviewed together instead of one by one. Both saved time; problems could have been found later.

## Windows and Mac

- **Built on GitHub's machines, only when asked.** A Mac version can only be built on a Mac, and Mac minutes in a private repository use up the free ones quickly. So `.github/workflows/build.yml` runs by hand, for one system at a time if wanted, or for a `v…` tag, and not on every change.
- **The check uses what a person gets.** Each run installs its own finished installer and tests that program, without the build tools in reach, so a missing file shows up.
- **macOS 15 or newer.** The libraries on the build machines are made for it. The build stops if any part needs something newer.
- **Not signed.** Signing costs money every year for both systems, so both warn on the first start.
- **On Windows the helper takes its ports for itself.** The usual setting there lets two programs share a port without noticing, and the switch to a spare port would never happen.
- **On Windows the tests with a stand-in helper are skipped**, because it is a script that Windows can't start as a program. The tests with the real helper do run there.

## Known small problems

- After the computer changes network, close and reopen the app so it shows and announces its new address.
- In Windows view, a newly connected phone's window takes the focus. Window size and position aren't remembered.
- A tile can't be dropped on the placeholder of a phone that has its own window.
- If only the video is cut off, it takes about 15 to 30 seconds until both sides say Reconnecting.
- A fourth phone asking at the same moment is told the computer can't be reached. It works once another request is answered.
- If Android restarts the app's screen during its permission prompt, tap Start again.
- The phone's list can briefly show a computer that has just gone away.
- Repeated problem messages add up in the banner until the app is restarted.
- Long names in requests are cut off, and a window's title keeps the old name after a phone is renamed.
- The sound button reads "Unmute, pressed" to screen readers.
- If the page itself crashes, close and reopen the app.
- A settings file that can't be read, or has wrong values in it, is replaced. A damaged one gives a warning, wrong values don't.
- No test covers a phone dropping out at the moment its tile is being dragged.

## Not tested yet

A real iPhone (two real iPads at once work, codes included); how sound, rotation and reconnecting feel on a real phone or iPad (the picture and its delay were measured on an Infinix NOTE 40), video over Tailscale, and protected apps.
