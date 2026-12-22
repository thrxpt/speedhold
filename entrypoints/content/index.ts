import "@/assets/style.css";
import "@fontsource-variable/outfit/wght.css";
import { createApp, h, reactive, shallowRef } from "vue";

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
    ctx.onInvalidated(
      playbackSpeedStorage.watch((speed) => {
        settings.playbackSpeed = speed;
      }),
    );
    ctx.onInvalidated(
      keybindStorage.watch((code) => {
        settings.keybind = code;
      }),
    );
    ctx.onInvalidated(
      showIndicatorStorage.watch((visible) => {
        settings.showIndicator = visible;
      }),
    );

    const position = shallowRef<{ x: number; y: number } | null>(null);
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
            render: () => h(App, { speed: getEffectiveSpeed(), position: position.value }),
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
      onVideo(video) {
        if (!video || !settings.showIndicator) {
          position.value = null;
          return;
        }

        const bounds = video.getBoundingClientRect();
        if (!bounds.width || !bounds.height) {
          position.value = null;
          return;
        }

        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height * 0.2;
        const previous = position.value;
        if (previous?.x !== x || previous.y !== y) position.value = { x, y };

        indicatorMount ??= mountIndicator().catch((error: unknown) => {
          console.warn("SpeedHold could not mount its indicator.", error);
        });
      },
    });

    let heldKey: string | undefined;
    const consumeShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const stopGesture = () => {
      heldKey = undefined;
      gestureSpeed.value = null;
      wheelStepper.reset();
      override.stop();
    };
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

        if (heldKey !== undefined) {
          if (event.code === heldKey) {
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

        if (event.code !== settings.keybind || event.repeat || event.isComposing) return;

        const hasModifier = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
        if (hasModifier && !event.getModifierState(event.key)) return;

        if (isEditableTarget(event)) return;

        if (!override.start()) return;
        heldKey = event.code;

        consumeShortcut(event);
      },
      { capture: true },
    );
    ctx.addEventListener(
      window,
      "wheel",
      (event) => {
        if (heldKey === undefined || isSiteDisabled) return;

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
        if (event.code !== heldKey) return;
        consumeShortcut(event);
        stopGesture();
      },
      { capture: true },
    );
    ctx.addEventListener(window, "blur", stopGesture);
    ctx.onInvalidated(stopGesture);
  },
});
