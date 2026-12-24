import "@/assets/style.css";
import "@fontsource-variable/outfit/wght.css";
import { createApp, h, reactive, shallowRef } from "vue";

import { computeIndicatorPosition, type IndicatorPosition } from "@/utils/indicator-position";
import {
  isKeybindKey,
  isKeybindRelease,
  type Keybind,
  matchesKeybind,
  parseKeybind,
} from "@/utils/keybind";
import type { PlaybackIndicatorStatus } from "@/utils/playback-override";
import { createWheelStepper, getKeyStepDirection, stepSpeed } from "@/utils/speed-step";
import { resolveVideo } from "@/utils/video-resolver";

import App from "./App.vue";

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  cssInjectionMode: "ui",
  async main(ctx) {
    await ensureSettingsMigrated();
    if (ctx.isInvalid) return;

    const [playbackSpeed, keybind, showIndicator, disabledHosts] = await Promise.all([
      playbackSpeedStorage.getValue(),
      keybindStorage.getValue(),
      showIndicatorStorage.getValue(),
      disabledHostsStorage.getValue(),
    ]);
    if (ctx.isInvalid) return;

    let isSiteDisabled = isHostDisabled(disabledHosts, location.hostname);
    const settings = reactive({ playbackSpeed, keybind, showIndicator });
    let activeKeybind = parseKeybind(settings.keybind);
    ctx.onInvalidated(
      playbackSpeedStorage.watch((speed) => {
        settings.playbackSpeed = speed;
      }),
    );
    ctx.onInvalidated(
      showIndicatorStorage.watch((visible) => {
        settings.showIndicator = visible;
      }),
    );

    const position = shallowRef<IndicatorPosition | null>(null);
    const indicatorStatus = shallowRef<PlaybackIndicatorStatus>("active");
    const gestureSpeed = shallowRef<number | null>(null);
    const getEffectiveSpeed = () => gestureSpeed.value ?? settings.playbackSpeed;
    const wheelStepper = createWheelStepper();
    let indicatorMount: Promise<void> | undefined;
    const mountIndicator = async () => {
      const ui = await createShadowRootUi(ctx, {
        name: "speedhold-ui",
        position: "inline",
        anchor: document.documentElement,
        onMount(container) {
          const app = createApp({
            render: () =>
              h(App, {
                speed: getEffectiveSpeed(),
                position: position.value,
                status: indicatorStatus.value,
              }),
          });
          app.mount(container);
          return app;
        },
        onRemove(app) {
          app?.unmount();
        },
      });
      if (!ctx.isInvalid) ui.mount();
    };

    const override = createPlaybackOverride({
      resolveVideo: () => resolveVideo(),
      getSpeed: getEffectiveSpeed,
      onVideo(state) {
        if (!state || !settings.showIndicator) {
          position.value = null;
          indicatorStatus.value = "active";
          return;
        }

        const next = computeIndicatorPosition(state.video.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        if (!next) {
          position.value = null;
          indicatorStatus.value = "active";
          return;
        }

        const previous = position.value;
        if (previous?.x !== next.x || previous.y !== next.y) position.value = next;
        indicatorStatus.value = state.status;

        indicatorMount ??= mountIndicator().catch((error: unknown) => {
          console.warn("SpeedHold could not mount its indicator.", error);
        });
      },
    });

    let heldKeybind: Keybind | undefined;
    const consumeShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const stopGesture = () => {
      heldKeybind = undefined;
      gestureSpeed.value = null;
      wheelStepper.reset();
      override.stop();
    };
    ctx.onInvalidated(
      keybindStorage.watch((rawKeybind) => {
        settings.keybind = rawKeybind;
        activeKeybind = parseKeybind(rawKeybind);
        stopGesture();
      }),
    );
    ctx.onInvalidated(
      disabledHostsStorage.watch((hosts) => {
        isSiteDisabled = isHostDisabled(hosts, location.hostname);
        if (isSiteDisabled) stopGesture();
      }),
    );

    ctx.addEventListener(
      window,
      "keydown",
      (event) => {
        if (isSiteDisabled) return;

        if (heldKeybind !== undefined) {
          if (isKeybindKey(event, heldKeybind)) {
            consumeShortcut(event);
            return;
          }

          const direction = getKeyStepDirection(event.code);
          if (direction !== 0) {
            gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction);
            consumeShortcut(event);
          }
          return;
        }

        if (
          !activeKeybind ||
          event.repeat ||
          event.isComposing ||
          !matchesKeybind(event, activeKeybind)
        )
          return;

        if (isEditableTarget(event)) return;

        if (!override.start()) return;
        heldKeybind = activeKeybind;
        consumeShortcut(event);
      },
      { capture: true },
    );
    ctx.addEventListener(
      window,
      "wheel",
      (event) => {
        if (heldKeybind === undefined || isSiteDisabled) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        const direction = wheelStepper.consume(event);
        if (direction !== 0) {
          gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction);
        }
      },
      { capture: true, passive: false },
    );
    ctx.addEventListener(
      window,
      "keyup",
      (event) => {
        if (!heldKeybind || !isKeybindRelease(event, heldKeybind)) return;
        consumeShortcut(event);
        stopGesture();
      },
      { capture: true },
    );
    ctx.addEventListener(window, "blur", stopGesture);
    ctx.onInvalidated(stopGesture);
  },
});
