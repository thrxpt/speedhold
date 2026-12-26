import "@/assets/style.css";
import "@fontsource-variable/outfit/wght.css";
import { createApp, h, reactive, shallowRef } from "vue";

import {
  canRelayToOtherFrames,
  type ContentToBackgroundMessage,
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
  getSameOriginTopHostname,
  isBackgroundToFrameMessage,
  isSiteStatusQueryResponse,
  isTopFrame,
  isVideoFrameRegisterResponse,
  RELAY_START_DELAY_MS,
  shouldQueryInitialSiteStatus,
  shouldReportInitialSiteStatus,
  TOP_FRAME_ID,
} from "@/utils/frame-relay";
import { computeIndicatorPosition, type IndicatorPosition } from "@/utils/indicator-position";
import {
  isKeybindKey,
  isKeybindRelease,
  type Keybind,
  matchesKeybind,
  parseKeybind,
} from "@/utils/keybind";
import { MIN_HOLD_MS, type PlaybackIndicatorStatus } from "@/utils/playback-override";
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

    const topFrame = isTopFrame();
    let frameId: number | undefined = topFrame ? TOP_FRAME_ID : undefined;
    const siteStatus = createSiteStatusTracker({
      isTopFrame: topFrame,
      ownHostname: location.hostname,
      initialDisabledHosts: disabledHosts,
    });
    const sendToBackground = (message: ContentToBackgroundMessage): Promise<unknown> => {
      try {
        return Promise.resolve(browser.runtime.sendMessage(message)).catch(() => undefined);
      } catch {
        return Promise.resolve(undefined);
      }
    };
    const reportSiteStatus = () => {
      const status = siteStatus.getOwnSiteStatus();
      void sendToBackground({
        type: "site-status",
        hostname: status.hostname,
        disabled: status.disabled,
      });
    };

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

    const outgoingRelay = createOutgoingGestureRelay({
      send: sendToBackground,
      startDelayMs: RELAY_START_DELAY_MS,
      getInitialSpeed: () => settings.playbackSpeed,
      scheduleStepFlush(flush) {
        const rafId = requestAnimationFrame(() => flush());
        return () => cancelAnimationFrame(rafId);
      },
    });
    let localHeldKeybind: Keybind | undefined;
    const consumeShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const frameMessages = createFrameMessageHandler({
      isTopFrame: topFrame,
      getFrameId: () => frameId,
      isSiteDisabled: () => siteStatus.isDisabled(),
      getTopSiteStatus: () => siteStatus.getOwnSiteStatus(),
      onTopSiteStatusUpdated(status) {
        if (siteStatus.applyTopSiteStatus(status)) stopGesture();
      },
      hasLocalGesture: () => localHeldKeybind !== undefined,
      hasResolvedVideo: () => resolveVideo() !== null,
      startRemoteOverride(options) {
        gestureSpeed.value = null;
        const holdDelayMs =
          options?.elapsedMs !== undefined
            ? Math.max(0, MIN_HOLD_MS - options.elapsedMs)
            : undefined;
        return override.start(holdDelayMs !== undefined ? { holdDelayMs } : undefined);
      },
      stepRemoteSpeed(direction, steps) {
        gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction, steps);
      },
      stopRemoteOverride() {
        gestureSpeed.value = null;
        override.stop();
      },
    });
    const stopRemoteGesture = () => {
      if (!frameMessages.hasActiveRemoteGesture()) return;
      frameMessages.clearRemoteGesture();
      gestureSpeed.value = null;
      override.stop();
    };
    const stopLocalAndOutgoingGesture = () => {
      const hadLocal = localHeldKeybind !== undefined;
      localHeldKeybind = undefined;
      wheelStepper.reset();
      if (hadLocal) {
        gestureSpeed.value = null;
        override.stop();
      }
      outgoingRelay.stop();
    };
    function stopGesture() {
      localHeldKeybind = undefined;
      frameMessages.clearRemoteGesture();
      gestureSpeed.value = null;
      wheelStepper.reset();
      override.stop();
      outgoingRelay.stop();
    }

    let siteStatusQueryInFlight = false;
    const querySiteStatus = () => {
      if (topFrame || siteStatusQueryInFlight || siteStatus.isTopStatusSynced()) return;
      siteStatusQueryInFlight = true;
      void sendToBackground({ type: "site-status-query" })
        .then((response) => {
          if (ctx.isInvalid || !isSiteStatusQueryResponse(response)) return;
          if (response.frameId !== null) frameId = response.frameId;
          if (response.siteStatus !== null) {
            if (siteStatus.applyTopSiteStatus(response.siteStatus, { onlyIfUnsynced: true })) {
              stopGesture();
            }
          }
        })
        .finally(() => {
          siteStatusQueryInFlight = false;
        });
    };

    let videoFrameRegisterPromise: Promise<number | undefined> | undefined;
    const registerVideoFrame = (): Promise<number | undefined> => {
      videoFrameRegisterPromise ??= sendToBackground({ type: "video-frame-register" }).then(
        (response) => {
          if (
            ctx.isInvalid ||
            !isVideoFrameRegisterResponse(response) ||
            response.frameId === null
          ) {
            videoFrameRegisterPromise = undefined;
            return undefined;
          }
          frameId = response.frameId;
          return response.frameId;
        },
      );
      return videoFrameRegisterPromise;
    };

    const onRuntimeMessage = (
      message: unknown,
      _sender: unknown,
      sendResponse: (response?: unknown) => void,
    ) => {
      if (
        frameId === undefined &&
        isBackgroundToFrameMessage(message) &&
        message.type === "frame-gesture-probe"
      ) {
        if (siteStatus.isDisabled() || localHeldKeybind !== undefined || resolveVideo() === null) {
          return;
        }
        void registerVideoFrame().then((resolvedFrameId) => {
          if (resolvedFrameId !== undefined && resolvedFrameId !== message.originFrameId) {
            sendResponse({ frameId: resolvedFrameId });
          } else {
            sendResponse(undefined);
          }
        });
        return true;
      }

      const result = frameMessages.handleMessage(message);
      if (result.handled) sendResponse(result.response);
    };
    browser.runtime.onMessage.addListener(onRuntimeMessage);
    ctx.onInvalidated(() => {
      try {
        browser.runtime.onMessage.removeListener(onRuntimeMessage);
      } catch {}
      stopGesture();
    });

    if (topFrame) {
      if (shouldReportInitialSiteStatus(topFrame, siteStatus.isDisabled())) {
        reportSiteStatus();
      }
    } else {
      const sameOriginTopHostname = getSameOriginTopHostname();
      if (sameOriginTopHostname !== null) {
        siteStatus.applyTopSiteStatus(
          {
            hostname: sameOriginTopHostname,
            disabled: isHostDisabled(disabledHosts, sameOriginTopHostname),
          },
          { onlyIfUnsynced: true },
        );
      } else if (shouldQueryInitialSiteStatus(topFrame, sameOriginTopHostname, disabledHosts)) {
        querySiteStatus();
      }

      if (document.getElementsByTagName("video").length > 0) {
        void registerVideoFrame();
      } else {
        const mediaObserver = new AbortController();
        const onMediaActivity = (event: Event) => {
          if (videoFrameRegisterPromise) {
            mediaObserver.abort();
            return;
          }
          const target = event.target;
          if (
            (typeof HTMLVideoElement !== "undefined" && target instanceof HTMLVideoElement) ||
            document.getElementsByTagName("video").length > 0
          ) {
            mediaObserver.abort();
            void registerVideoFrame();
          }
        };
        ctx.addEventListener(document, "loadedmetadata", onMediaActivity, {
          capture: true,
          passive: true,
          signal: mediaObserver.signal,
        });
        ctx.addEventListener(document, "play", onMediaActivity, {
          capture: true,
          passive: true,
          signal: mediaObserver.signal,
        });
        ctx.onInvalidated(() => mediaObserver.abort());
      }
    }

    ctx.onInvalidated(
      keybindStorage.watch((rawKeybind) => {
        settings.keybind = rawKeybind;
        activeKeybind = parseKeybind(rawKeybind);
        stopGesture();
      }),
    );
    ctx.onInvalidated(
      disabledHostsStorage.watch((hosts) => {
        const prevDisabled = siteStatus.isDisabled();
        const disabled = siteStatus.applyDisabledHosts(hosts);
        if (disabled) stopGesture();
        if (topFrame) {
          if (disabled !== prevDisabled) reportSiteStatus();
        } else if (!siteStatus.isTopStatusSynced() && disabled) {
          querySiteStatus();
        }
      }),
    );

    ctx.addEventListener(
      window,
      "keydown",
      (event) => {
        if (siteStatus.isDisabled()) return;

        if (localHeldKeybind !== undefined) {
          if (isKeybindKey(event, localHeldKeybind)) {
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

        const relayedKeybind = outgoingRelay.getHeldKeybind();
        if (relayedKeybind !== undefined) {
          if (outgoingRelay.isActive()) {
            if (isKeybindKey(event, relayedKeybind)) {
              consumeShortcut(event);
              return;
            }

            const direction = getKeyStepDirection(event.code);
            if (direction !== 0) {
              outgoingRelay.step(direction);
              consumeShortcut(event);
            }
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

        stopRemoteGesture();
        if (override.start()) {
          localHeldKeybind = activeKeybind;
          consumeShortcut(event);
          return;
        }

        if (canRelayToOtherFrames(topFrame, window.frames.length)) {
          void outgoingRelay.start(activeKeybind);
        }
      },
      { capture: true },
    );
    ctx.addEventListener(
      window,
      "wheel",
      (event) => {
        if (siteStatus.isDisabled()) return;

        if (localHeldKeybind !== undefined) {
          event.preventDefault();
          event.stopImmediatePropagation();

          const direction = wheelStepper.consume(event);
          if (direction !== 0) {
            gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction);
          }
          return;
        }

        if (outgoingRelay.isActive()) {
          event.preventDefault();
          event.stopImmediatePropagation();

          const direction = wheelStepper.consume(event);
          if (direction !== 0) {
            outgoingRelay.step(direction);
          }
        }
      },
      { capture: true, passive: false },
    );
    ctx.addEventListener(
      window,
      "keyup",
      (event) => {
        if (localHeldKeybind && isKeybindRelease(event, localHeldKeybind)) {
          consumeShortcut(event);
          stopLocalAndOutgoingGesture();
          return;
        }

        const relayedKeybind = outgoingRelay.getHeldKeybind();
        if (relayedKeybind && isKeybindRelease(event, relayedKeybind)) {
          if (outgoingRelay.isActive()) consumeShortcut(event);
          stopLocalAndOutgoingGesture();
        }
      },
      { capture: true },
    );
    ctx.addEventListener(window, "blur", stopLocalAndOutgoingGesture);
    ctx.addEventListener(window, "pageshow", (event) => {
      if (event.persisted && topFrame && siteStatus.isDisabled()) {
        reportSiteStatus();
      }
    });
    ctx.addEventListener(window, "pagehide", stopGesture);
    ctx.addEventListener(document, "visibilitychange", () => {
      if (document.hidden) stopGesture();
    });
  },
});
