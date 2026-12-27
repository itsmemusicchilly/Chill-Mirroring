# Chill Mirroring — UI Specification

Matte, low-glare UI for watching multiple phone screens over long stretches. Phone video is the content; chrome stays quiet (no gradients, glass blur, glowing cards, or emoji).

## 1. Colour Tokens & Contrast

Accent: **Slate Teal** (`#155E75` light, `#52B6D0` dark). Cool teal sits neutrally beside white app UIs, skin tones, and saturated video while marking focus and active toggles. Control edges use `--border-control`, `--accent`, `--danger`, or `--warning-border`; `--border-subtle` is only for dividers.

```css
:root {
  --bg-app: #F3F4F6;
  --bg-surface: #FFFFFF;
  --bg-tile: #ECEEF2;
  --bg-control: #E4E7EC;
  --bg-control-hover: #D5DAE2;
  --bg-video-stage: #141619;
  --text-primary: #111418;
  --text-secondary: #4B5563;
  --text-on-dark: #F3F4F6;
  --border-subtle: #C6CDD8;
  --border-control: #768191;
  --accent: #155E75;
  --accent-hover: #0E4B5E;
  --accent-tint: #E0F0F5;
  --text-on-accent: #FFFFFF;
  --danger: #B42318;
  --danger-tint: #FEECEB;
  --text-on-danger: #FFFFFF;
  --warning-bg: #FEF3C7;
  --warning-text: #78350F;
  --warning-border: #92400E;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg-app: #111317;
    --bg-surface: #191C22;
    --bg-tile: #15181D;
    --bg-control: #232830;
    --bg-control-hover: #2E3540;
    --bg-video-stage: #0A0B0D;
    --text-primary: #F0F2F5;
    --text-secondary: #9CA3AF;
    --text-on-dark: #F0F2F5;
    --border-subtle: #2E3440;
    --border-control: #6D7788;
    --accent: #52B6D0;
    --accent-hover: #6EC5DC;
    --accent-tint: #152B33;
    --text-on-accent: #0A1417;
    --danger: #F06A60;
    --danger-tint: #331817;
    --text-on-danger: #140706;
    --warning-bg: #2E2411;
    --warning-text: #F5D08A;
    --warning-border: #C99335;
  }
}
```

Contrast ratios (text ≥4.5:1; control edges ≥3.0:1):

| Pair | Light | Dark |
|---|---|---|
| `text-primary` on `bg-app`/`bg-surface`/`bg-tile`/`bg-control` | 16.78/18.47/15.90/14.90:1 | 16.58/15.22/15.86/13.21:1 |
| `text-secondary` on `bg-app`/`bg-surface`/`bg-tile`/`bg-control` | 6.87/7.56/6.51/6.10:1 | 7.32/6.72/7.01/5.83:1 |
| `text-on-accent` on `accent` | 7.27:1 | 7.96:1 |
| `accent` on `bg-surface`/`bg-app`/`accent-tint` | 7.27/6.60/6.21:1 | 7.28/7.93/6.29:1 |
| `text-on-danger` on `danger` | 6.57:1 | 6.53:1 |
| `danger` on `bg-surface`/`bg-tile`/`danger-tint` | 6.57/5.66/5.76:1 | 5.64/5.88/5.40:1 |
| `warning-text` on `warning-bg` | 8.15:1 | 10.37:1 |
| `text-on-dark` on `bg-video-stage` | 16.47:1 | 17.56:1 |
| `border-control` on `bg-app`/`bg-surface`/`bg-tile`/`bg-control` | 3.59/3.95/3.40/3.18:1 | 4.11/3.77/3.91/3.28:1 |
| `accent` focus ring on `bg-tile` | 6.26:1 | 7.59:1 |
| `warning-border` on `warning-bg` | 6.37:1 | 5.60:1 |

## 2. Typography

System fonts only:
- **Desktop UI:** `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, "Helvetica Neue", Arial, sans-serif`
- **Monospace:** `ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace`

| Role | Size/Line | Weight |
|---|---|---|
| App/panel heading | `14px`/`20px` | `600` |
| Body/prompts | `13px`/`18px` | `400` |
| Controls/menu items | `13px`/`18px` | `500` |
| Tile name | `12px`/`16px` | `500` |
| Hint/badge | `11px`/`14px` | `500` |
| Pairing code (monospace, `tabular-nums`) | `24px`/`28px` | `600` |

## 3. Spacing, Radii & 1280×720 Tile Budget

- **Spacing:** `4px`, `6px`, `8px`, `12px`, `16px`, `24px`. **Radii:** Controls `6px` (segmented track `7px`, active segment `5px`), tiles `6px`, menus/panels `8px`, `<video>` `0px`.
- **9 phones in `1280×720`:** Top bar `44px` (includes `1px` border). Grid uses `8px` padding and `6px` gap (`1264×660px` stage): **Standard (3×3)** `417×216px` (`415×186px` video after `2px` border + `28px` header); **Side by side (9×1)** `135×660px`; **One big (1+2×4)** primary `629×660px`, 8 secondary `311×160px` (`309×130px` video).

## 4. Main Window

Top bar (`44px` high, `padding: 0 12px`, `--bg-surface`, `1px --border-subtle` bottom):
- **Left (`gap: 12px`):** `Chill Mirroring` title (`14px`, `600`); `Grid` | `Windows` toggle (`30px` high, `2px` padding, `--bg-control`, `1px --border-control`, `7px` radius; active segment `--bg-surface`, `--text-primary`, `1px --border-control`, `5px` radius, `0 10px` padding; inactive transparent, `--text-secondary`); `Layout` button (`30px` high, `0 10px` padding, `6px` gap, `--bg-control`, `1px --border-control`, `6px` radius, active `16×16` icon + `Layout: <Name>` + `12×12` chevron `M6,9L12,15L18,9`).
- **Layout menu:** `204px` wide, `4px` padding, `--bg-surface`, `1px --border-control`, `8px` radius, `4px` below trigger. Three `36px` rows (`Standard`, `Side by side`, `One big`) with `16×16` preview icon, label, and `16×16` check (`M5,12L10,17L19,7`) on active (`--accent-tint`).
- **Right:** `Add phone` button (`30px` high, `0 12px` padding, `6px` gap, `--bg-control`, `1px --border-control`, `6px` radius, `16×16` icon + label). Opens a centered `480px` panel (`20px` padding, `--bg-surface`, `1px --border-control`, `8px` radius) with `30×30px` `×`, Android/iPhone steps, monospace address, AirPlay name, iPhone error slot, and `Forget all phones` (`32px` high).

## 5. Tile Anatomy & Controls

Tile (`container-type: size`) is a flex column (`--bg-tile`, `1px --border-subtle`, `6px` radius, `overflow: hidden`):
- **Header (`28px` high, `padding: 0 4px 0 8px`, `1px --border-subtle` bottom):** Sits *above* the video so buttons never cover status bars, notches, or nav bars. Left: truncated phone name (`flex: 1; min-width: 0`, `title` = full name). Right (`gap: 2px`): three `24×24px` icon buttons (`16×16` SVG) — `Sound`, `Pop out`, `Disconnect`.
- **Video stage (`flex: 1; min-height: 0; background: var(--bg-video-stage)`):** `<video>` (`width: 100%; height: 100%; object-fit: contain`).
- **Hover, keyboard & touch:** Name and `Muted`/`No sound` stay `opacity: 1`. Under `@media (hover: hover) and (pointer: fine)`, `Pop out`, `Disconnect`, and unmuted `Sound` rest at `opacity: 0` and reveal on `:hover` or `:focus-within` (keyboard `Tab` exposes all three). Under `@media (hover: none), (pointer: coarse)`, all three stay visible (`opacity: 1`) in a `36px` header (`32×32px` targets).
- **Small tiles:** Under `@container (max-width: 220px)` and `min-height: 180px` (9-phone `Side by side`), header wraps to 2 rows (`height: auto; padding: 4px 6px`): full-width truncated name above three evenly spaced buttons. When both `max-width: 220px` and `max-height: 179px`, it stays 1 row (`26px` high, `22×22px` buttons).

## 6. Desktop States

| State | Visual specification |
|---|---|
| **Empty grid** | Centered `500px` card (`--bg-surface`, `1px --border-subtle`, `8px` radius, `24px` padding): Android/iPhone steps, monospace address, AirPlay name, `Forget all phones`. |
| **Wants to share** | `44px` strip below top bar (`--bg-surface`, `1px --border-control`, `3px --accent` left): prompt, `Accept` (`--accent`/`--text-on-accent`), `Decline` (`--bg-control`). Stacks up to 3 (`4px` gap; extras show `"+ N more waiting"`). |
| **New iPhone code** | Same strip: `Type <code> on <Phone>` (`20px` `600` monospace `tabular-nums`) and `Cancel`. |
| **Reconnecting** | Holds last frame or `--bg-video-stage`; centered pill (`--bg-surface`, `1px --border-control`, `6px` radius, `8px 12px` padding) with `14px` `--accent` spinner + `Reconnecting`. Disconnect stays active. |
| **No sound** | Sound button shows `No sound` icon (`opacity: 1`, `disabled`, `--text-secondary`, `cursor: default`). |
| **Muted** | Sound button shows `Muted` icon (`opacity: 1`, `--danger-tint`, `--danger` stroke, `1px --danger`, `aria-pressed="true"`). |
| **Being dragged** | Source dims (`opacity: 0.45`, `1px dashed --border-control`); drag ghost uses `1px --accent`, `cursor: grabbing`. |
| **Drop target** | `outline: 2px solid --accent; outline-offset: -2px` and `--accent-tint` header. |
| **Keyboard focus** | Controls use `outline: 2px solid --accent; outline-offset: 2px` (`-2px` on tiles). Focused tile shows bottom-left `11px` pill (`--bg-surface`): `Ctrl+Left or Ctrl+Right to move` (`Cmd` on Mac). |
| **Problem message** | Full-width `38px` alert below top bar (`role="alert"`, `--danger-tint`, `1px --danger`, `--danger` text, `13px` `500`), e.g. port 47100 in use. iPhone errors appear in `Add phone` (`--warning-bg`, `--warning-border`, `--warning-text`). |
| **Popped out** | Reserved slot (`--bg-tile`, `1px dashed --border-control`): name, `Showing in its own window`, `Bring back` (`28px` high, `--bg-control`, `1px --border-control`). |

## 7. Pop-Out Window

OS window (`min-width: 240px`, `min-height: 240px`, initial `400×720` or phone aspect), title `<Phone> — Chill Mirroring`. Top bar (`32px` high, `--bg-surface`, `1px --border-subtle` bottom, `0 8px` padding) has truncated name left and always-visible `26×26px` `Sound`, `Return to grid`, `Disconnect` buttons right, above `--bg-video-stage` video (`object-fit: contain`). Closing returns the phone to the main window.

## 8. Android Screen (Plain Views)

Plain Views (`ScrollView`, `LinearLayout`, `EditText`, `Switch`, `Button`, `AlertDialog`), `values/colors.xml` + `values-night/colors.xml` using Section 1 hex values. Padding `16dp`, gap `16dp`, radius `6dp`, targets `minHeight="48dp"`, `minWidth="48dp"`.

| Element / State | Layout & Sizes (`dp`/`sp`) |
|---|---|
| **Found computers** | Label (`13sp`, `500`, `--text-secondary`) above `48dp` rows (`paddingHorizontal="12dp"`, `8dp` gap, `16sp` `500`). Selected: `--accent-tint`, `2dp` `--accent`; unselected: `--bg-surface`, `1dp` `--border-control`. |
| **Type an address** | `48dp` toggle (`14sp` `500` `--accent`) revealing `EditText` (`48dp` high, `16sp`, `hint="192.168.1.10"`, `1dp` `--border-control`, `2dp` `--accent` focused). |
| **Share sound switch** | `minHeight="56dp"` row: `16sp` `500` label + `13sp` `--text-secondary` echo note; `Switch` (`48dp×48dp` target) right. |
| **Start sharing** | Full-width `Button` (`48dp` high, `6dp` radius, `--accent`, `--text-on-accent`, `15sp` `500`); disabled (`--bg-control`, `--text-secondary`) until target chosen. |
| **Waiting for Accept** | Box (`16dp` padding, `--bg-surface`, `1dp` `--border-control`): `24dp` `ProgressBar` + `15sp` `500` status + `48dp` `Cancel` (`--bg-control`). |
| **Declined / Can't reach** | `12dp`-padded banner (`14sp` `500`): Declined (`--danger-tint`, `1dp` `--danger`, `--danger`); Can't reach (`--warning-bg`, `1dp` `--warning-border`, `--warning-text`). |
| **Sharing** | Dedicated view: `18sp` `600` computer name, `14sp` sound line, `13sp` echo note, `52dp` `Stop` (`--danger`, `--text-on-danger`, `16sp` `600`). Notification shows status + `Stop`. |
| **Identity changed** | `AlertDialog` with `Forget` and `Cancel` (`minHeight="48dp"`). |

## 9. Inline SVG Icons

Shared attributes: `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`.

| Icon | Path `d` |
|---|---|
| **Sound on** | `M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M15.5,8.8A4.8,4.8,0,0,1,15.5,15.2 M18.2,6.2A8.4,8.4,0,0,1,18.2,17.8` |
| **Muted** | `M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M16,9.5L20.5,14.5 M20.5,9.5L16,14.5` |
| **No sound** | `M4,9.5H7.5L12,5.5V18.5L7.5,14.5H4Z M16,12H20.5` |
| **Pop out** | `M14,4H20V10 M20,4L12,12 M18,14V19A1,1,0,0,1,17,20H5A1,1,0,0,1,4,19V7A1,1,0,0,1,5,6H10` |
| **Disconnect** | `M6,6L18,18 M18,6L6,18` |
| **Add phone** | `M13,3H7A2,2,0,0,0,5,5V19A2,2,0,0,0,7,21H15A2,2,0,0,0,17,19V13 M9.5,18H12.5 M18,3.5V8.5 M15.5,6H20.5` |
| **Standard** | `M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M12,4V20 M3,12H21` |
| **Side by side** | `M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M9,4V20 M15,4V20` |
| **One big** | `M4.5,4H19.5A1.5,1.5,0,0,1,21,5.5V18.5A1.5,1.5,0,0,1,19.5,20H4.5A1.5,1.5,0,0,1,3,18.5V5.5A1.5,1.5,0,0,1,4.5,4Z M12,4V20 M12,12H21` |

## 10. Exact Wording & Screen-Reader Labels

| Surface | Visible text | Screen-reader (`aria-label`/`contentDescription`) |
|---|---|---|
| Top bar | `Grid`; `Windows`; `Layout: Standard` (`Side by side`, `One big`); `Add phone` | `View mode`; `Grid view`; `Windows view`; `Choose grid layout`; `Add phone` |
| Setup panel | `Android: Install the app from its APK, open it, and pick this computer. Or type <address>.` / `iPhone: Open Control Centre, tap Screen Mirroring, and pick "<name>".` / `Forget all phones` | `Forget all remembered phones` |
| Tile controls | *(icons)* | `Mute <Phone>`; `Unmute <Phone>`; `No sound from <Phone>`; `Pop out <Phone>`; `Disconnect <Phone>`; `Return <Phone> to grid` |
| Popped-out | `Showing in its own window`; `Bring back` | `Bring <Phone> back to grid` |
| Prompts | `<Phone> wants to share its screen`; `Accept`; `Decline`; `Type <code> on <Phone>`; `Cancel` | `Accept <Phone>`; `Decline <Phone>`; `Cancel pairing <Phone>` |
| Reconnecting | `Reconnecting` | `Reconnecting to <Phone>` |
| Errors | `Port 47100 is already in use. Close the other app using it and restart.` / `iPhone mirroring couldn't start (<reason>). Android phones still work.` | — |
| Android main | `Computers on this network`; `Type an address`; `Share sound`; `Turn your phone's volume down to avoid echo.`; `Start sharing` | `Computer address`; `Share phone sound`; `Start sharing screen` |
| Android status | `Waiting for <Computer> to accept`; `Cancel`; `<Computer> declined the request.`; `Couldn't reach <Computer>. Check Wi-Fi and firewall.`; `Sharing screen to <Computer>`; `Sound on`; `Sound off`; `Stop` | `Cancel request`; `Stop sharing screen` |
| Android alert | `Computer changed`; `<Computer> has a new certificate. Only forget the old one if you reset that computer.`; `Forget`; `Cancel` | `Forget saved certificate`; `Cancel` |

## 11. Motion & Reduced Motion

- **Standard:** `120ms ease-out` hover and tile header reveal; `140ms ease-out` menus/panels; `1.2s linear infinite` Reconnecting spinner. Grid layouts snap without slide/scale motion so video stays steady.
- **Reduced motion (`@media (prefers-reduced-motion: reduce)`):** `transition-duration: 0.01ms` everywhere; `animation: none` on spinner (static `14px` solid `--accent` dot beside `Reconnecting`).
