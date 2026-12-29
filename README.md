# <img src="assets/icon.png" width="32" height="32" align="center" /> SpeedHold

Hold or toggle a hotkey to speed up any video. Release or press it again to restore the previous speed.

## How to Use

1. Open any video.
2. In **Hold** mode (default), hold **S** to speed up playback. Release to restore the previous speed.
3. While holding, press **↑** / **↓** or **scroll** to step speed live in 0.5× increments (1× to 5×).
4. In **Toggle** mode, press **S** once to turn speed-up on, then press **S** again to restore the previous speed. Page scrolling and arrow keys stay free while toggled on, and speed changes in the popup apply live.

_Configure speed, keybind, activation mode, Indicator visibility, and disabled sites in the extension popup._

## Features

- **Hold or Toggle Mode**: Switch between Hold (default) and Toggle in the popup. Hold speeds up playback while the keybind is pressed and restores the previous speed and pause state on release. Toggle turns speed-up on with one press and restores playback on the next press, while applying popup speed changes live. Both modes ignore shortcuts while typing in text inputs.
- **Live Speed Stepping**: In Hold mode, press **↑** / **↓** or scroll the mouse wheel while holding to adjust speed by 0.5× (1× to 5×) on the fly without changing your saved default speed. Toggle mode leaves page scrolling and volume keys free.
- **Custom Modifier Keybinds**: Record single keys, standalone modifier keys, or modifier combinations (`Ctrl`, `Alt`/`Option`, `Shift`, `Cmd`/`Win` + key) with platform-aware keycap display.
- **Per-Site Toggle & Disabled Sites**: Disable or re-enable SpeedHold for the current site from the popup, and inspect or re-enable previously disabled sites in one click from the collapsible **Disabled sites** list. Resetting Settings keeps your disabled sites intact.
- **Synced Settings**: Speed, keybind, activation mode, Indicator visibility, and disabled sites sync automatically across your browser profile.
- **Clean Indicator**: Optional on-video speed indicator (with fullscreen support) that can be toggled in the popup.
- **Universal**: Works on YouTube, Netflix, Twitch, embedded players, and any site using HTML5 video.

## Development

```bash
bun install
bun run dev
```
