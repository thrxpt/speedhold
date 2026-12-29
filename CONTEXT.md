# SpeedHold

A browser extension that temporarily raises a video's playback rate while a key is held or toggled on, then restores it when released or toggled off. This file fixes the language the codebase uses for its own domain.

## Language

**Playback Override**:
The module that drives a video above 1× while a gesture is active and restores rate and pause state on release. Owns the rAF enforce loop, the resolved video, and the active/pause snapshot. Lives at `utils/playback-override.ts`.
_Avoid_: speed controller, speeder, rate manager.

**Activation Mode**:
`"hold"` (active while key is held) or `"toggle"` (pressed once to activate, pressed again to restore). Default is `"hold"`.
_Avoid_: trigger mode, press mode.

**Speed-up Gesture**:
One speed-up session, either a hold (keydown to keyup/blur) or a toggle (press to activate, press again in any frame or navigate away to restore), during which the Playback Override is active.
_Avoid_: hold, press, action.

**Enforce Loop**:
The rAF-driven loop inside the Playback Override that re-asserts `playbackRate` every frame, defeating sites that reset it.
_Avoid_: tick loop, watchdog.

**Resolve**:
Looking up the current `<video>` node on demand (re-resolved per enforce tick), so the override survives SPA node swaps. Lives at `utils/video-resolver.ts`.
_Avoid_: query, find, capture.

**Indicator**:
The overlay shown over the video while a gesture is active. Vanilla Shadow DOM-owned; reads the override's active state. Lives at `entrypoints/content/indicator.ts`.
_Avoid_: badge, overlay, HUD.

**Settings**:
The live, persisted user config for speed, keybind, activation mode, indicator visibility, and disabled hosts. Backed by WXT sync storage.
_Avoid_: config, options, preferences.
