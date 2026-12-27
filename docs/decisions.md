# Decisions made while building the Linux and Android version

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

## How it is built

- **The computer decodes video in software.** The hardware decoder crashed on the computer this was built on. Cost: more processor use.
- **Each picture is shown as soon as it arrives.** Before, a real phone's pictures waited up to 1.1 seconds after small Wi-Fi hiccups, although only about 0.1 was needed; now about 0.003, 0.09 at worst. Cost: on bad Wi-Fi the picture may stutter instead of lagging.
- **Only Wi-Fi and cable addresses are announced to phones,** not those of containers or VPNs, which a phone can't reach.
- **Old sound is thrown away when sharing starts,** or the sound would lag 1 to 2 seconds behind.
- **The video element gets its stream only once there is something to show,** or the window never finishes loading.
- **The phone app needs the "network state" permission,** because the video library stops without it.
- **The APK is signed with this computer's own debug key.** Updates must be built on the same computer.
- **Commits use the GitHub noreply address,** in this project only. The work is on the branch `build/linux-android`, directly in the project folder.
- **The visual design started before the two early experiments were finished,** and some steps were reviewed together instead of one by one. Both saved time; problems could have been found later.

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

How sound, rotation and reconnecting feel on a real phone (the picture and its delay were measured on an Infinix NOTE 40), video over Tailscale, and protected apps.
