# <img src="assets/icon.png" width="32" height="32" align="center" /> SpeedHold

Hold a hotkey to speed up any video. Release to restore the previous speed.

## How to Use

1. Open any video.
2. Hold **S** (default) to speed up playback.
3. While holding, press **↑** / **↓** or **scroll** to step speed live in 0.5× increments (1×–5×).
4. Release to restore the previous playback speed.

_Configure speed, keybind, Indicator visibility, and disabled sites in the extension popup._

## Features

- **Hold to Speed Up**: Temporarily speeds up playback (1×–5×) while held and restores the previous speed (and pause state) on release; ignores shortcuts while typing in text inputs.
- **Live Speed Stepping**: Press **↑** / **↓** or scroll the mouse wheel during a hold to adjust speed by 0.5× (1×–5×) on the fly without changing your saved default speed.
- **Custom Modifier Keybinds**: Record single keys, standalone modifier keys, or modifier combinations (`Ctrl`, `Alt`/`Option`, `Shift`, `Cmd`/`Win` + key) with platform-aware keycap display.
- **Per-Site Toggle & Disabled Sites**: Disable or re-enable SpeedHold for the current site from the popup, and inspect or re-enable previously disabled sites in one click from the collapsible **Disabled sites** list. Resetting Settings keeps your disabled sites intact.
- **Synced Settings**: Speed, keybind, Indicator visibility, and disabled sites sync automatically across your browser profile.
- **Clean Indicator**: Optional on-video speed indicator (with fullscreen support) that can be toggled in the popup.
- **Universal**: Works on YouTube, Netflix, Twitch, embedded players, and any site using HTML5 video.

## Development

```bash
bun install
bun run dev
```
