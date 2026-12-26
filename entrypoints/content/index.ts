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
  observeLazyVideoFrameRegistration,
  RELAY_START_DELAY_MS,
  shouldQueryInitialSiteStatus,
  shouldReportInitialSiteStatus,
  TOP_FRAME_ID,
} from "@/utils/frame-relay";
import { createGestureListenerManager } from "@/utils/gesture-listeners";
import { computeIndicatorPosition, type IndicatorPosition } from "@/utils/indicator-position";
import {
  isKeybindKey,
  isKeybindRelease,
  type Keybind,
  matchesKeybind,
  parseKeybind,
} from "@/utils/keybind";
import {
  MIN_HOLD_MS,
  type PlaybackIndicatorState,
  type PlaybackIndicatorStatus,
} from "@/utils/playback-override";
import { createWheelStepper, getKeyStepDirection, stepSpeed } from "@/utils/speed-step";
import {
  createResolvedRectCache,
  resolveVideo,
  resolveVideoWithRect,
  type VideoRect,
} from "@/utils/video-resolver";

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

    const resolvedRectCache = createResolvedRectCache();
    let activeIndicatorState: PlaybackIndicatorState = null;
    let observedIndicatorVideo: HTMLVideoElement | null = null;
    let indicatorResizeObserver: ResizeObserver | null = null;
    let indicatorPositionFrameId: number | null = null;
    let geometryListenersAttached = false;

    const updateIndicatorPosition = (rectOverride?: VideoRect | null) => {
      const state = activeIndicatorState;
      if (!state || !settings.showIndicator) {
        position.value = null;
        indicatorStatus.value = "active";
        return;
      }

      const rect = rectOverride ?? state.video.getBoundingClientRect();
      const next = computeIndicatorPosition(rect, {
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
    };

    const scheduleIndicatorPositionUpdate = () => {
      if (indicatorPositionFrameId !== null || !activeIndicatorState || !settings.showIndicator) {
        return;
      }
      indicatorPositionFrameId = requestAnimationFrame(() => {
        indicatorPositionFrameId = null;
        updateIndicatorPosition();
      });
    };

    const detachIndicatorGeometryObservers = () => {
      if (indicatorPositionFrameId !== null) {
        cancelAnimationFrame(indicatorPositionFrameId);
        indicatorPositionFrameId = null;
      }
      if (indicatorResizeObserver) {
        indicatorResizeObserver.disconnect();
        indicatorResizeObserver = null;
      }
      if (geometryListenersAttached) {
        window.removeEventListener("scroll", scheduleIndicatorPositionUpdate, true);
        window.removeEventListener("resize", scheduleIndicatorPositionUpdate);
        document.removeEventListener("fullscreenchange", scheduleIndicatorPositionUpdate);
        geometryListenersAttached = false;
      }
      observedIndicatorVideo = null;
    };

    const attachIndicatorGeometryObservers = (video: HTMLVideoElement) => {
      if (observedIndicatorVideo === video && geometryListenersAttached) return;
      detachIndicatorGeometryObservers();
      observedIndicatorVideo = video;

      if (typeof ResizeObserver !== "undefined") {
        indicatorResizeObserver = new ResizeObserver(scheduleIndicatorPositionUpdate);
        indicatorResizeObserver.observe(video);
      }
      window.addEventListener("scroll", scheduleIndicatorPositionUpdate, {
        capture: true,
        passive: true,
      });
      window.addEventListener("resize", scheduleIndicatorPositionUpdate, { passive: true });
      document.addEventListener("fullscreenchange", scheduleIndicatorPositionUpdate, {
        passive: true,
      });
      geometryListenersAttached = true;
    };

    const syncIndicatorVisibility = (cachedRect: VideoRect | null = null) => {
      if (!activeIndicatorState || !settings.showIndicator) {
        detachIndicatorGeometryObservers();
        position.value = null;
        indicatorStatus.value = "active";
        return;
      }

      const video = activeIndicatorState.video;
      attachIndicatorGeometryObservers(video);
      updateIndicatorPosition(cachedRect);
    };

    const override = createPlaybackOverride({
      resolveVideo: () => resolvedRectCache.record(resolveVideoWithRect()),
      getSpeed: getEffectiveSpeed,
      onVideo(state) {
        const previousVideo = activeIndicatorState?.video ?? null;
        activeIndicatorState = state;
        const freshRect = resolvedRectCache.consumeForVideo(state?.video ?? null, previousVideo);

        if (!state || !settings.showIndicator) {
          detachIndicatorGeometryObservers();
          position.value = null;
          indicatorStatus.value = "active";
          return;
        }

        // If the tracked video did not change and we already have a position, only update status.
        if (state.video === previousVideo && position.value !== null) {
          indicatorStatus.value = state.status;
          return;
        }

        syncIndicatorVisibility(freshRect);
      },
    });

    ctx.onInvalidated(
      playbackSpeedStorage.watch((speed) => {
        settings.playbackSpeed = speed;
        override.sync();
      }),
    );
    ctx.onInvalidated(
      showIndicatorStorage.watch((visible) => {
        settings.showIndicator = visible;
        resolvedRectCache.clear();
        syncIndicatorVisibility();
      }),
    );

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
        override.sync();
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
      syncGestureListeners();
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
      syncGestureListeners();
    };
    function stopGesture() {
      localHeldKeybind = undefined;
      frameMessages.clearRemoteGesture();
      gestureSpeed.value = null;
      wheelStepper.reset();
      override.stop();
      outgoingRelay.stop();
      syncGestureListeners();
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
            } else {
              syncGestureListeners();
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

    const gestureListeners = createGestureListenerManager({
      handlers: {
        onKeyDown(event) {
          if (siteStatus.isDisabled()) return;

          if (localHeldKeybind !== undefined) {
            if (isKeybindKey(event, localHeldKeybind)) {
              consumeShortcut(event);
              return;
            }

            const direction = getKeyStepDirection(event.code);
            if (direction !== 0) {
              gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction);
              override.sync();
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
            syncGestureListeners();
            consumeShortcut(event);
            return;
          }

          if (canRelayToOtherFrames(topFrame, window.frames.length)) {
            const relayStart = outgoingRelay.start(activeKeybind);
            syncGestureListeners();
            void relayStart.finally(syncGestureListeners);
          }
        },
        onWheel(event) {
          if (siteStatus.isDisabled()) return;

          if (localHeldKeybind !== undefined) {
            event.preventDefault();
            event.stopImmediatePropagation();

            const direction = wheelStepper.consume(event);
            if (direction !== 0) {
              gestureSpeed.value = stepSpeed(getEffectiveSpeed(), direction);
              override.sync();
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
        onKeyUp(event) {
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
        onBlur: stopLocalAndOutgoingGesture,
        onPageHide: stopGesture,
        onVisibilityChange() {
          if (document.hidden) stopGesture();
        },
      },
    });

    function syncGestureListeners() {
      gestureListeners.sync({
        enabled: !siteStatus.isDisabled(),
        localOrOutgoingActive:
          localHeldKeybind !== undefined || outgoingRelay.getHeldKeybind() !== undefined,
        remoteActive: frameMessages.hasActiveRemoteGesture(),
      });
    }

    syncGestureListeners();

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
      syncGestureListeners();
      if (result.handled) sendResponse(result.response);
    };
    browser.runtime.onMessage.addListener(onRuntimeMessage);
    ctx.onInvalidated(() => {
      try {
        browser.runtime.onMessage.removeListener(onRuntimeMessage);
      } catch {}
      detachIndicatorGeometryObservers();
      stopGesture();
      gestureListeners.dispose();
    });

    if (topFrame) {
      if (shouldReportInitialSiteStatus(topFrame, siteStatus.isDisabled())) {
        reportSiteStatus();
      }
    } else {
      const sameOriginTopHostname = getSameOriginTopHostname();
      if (sameOriginTopHostname !== null) {
        if (
          siteStatus.applyTopSiteStatus(
            {
              hostname: sameOriginTopHostname,
              disabled: isHostDisabled(disabledHosts, sameOriginTopHostname),
            },
            { onlyIfUnsynced: true },
          )
        ) {
          stopGesture();
        } else {
          syncGestureListeners();
        }
      } else if (shouldQueryInitialSiteStatus(topFrame, sameOriginTopHostname, disabledHosts)) {
        querySiteStatus();
      }

      const stopMediaObserver = observeLazyVideoFrameRegistration({
        target: document,
        hasVideoElement: () => document.getElementsByTagName("video").length > 0,
        isVideoEventTarget: (event) =>
          typeof HTMLVideoElement !== "undefined" && event.target instanceof HTMLVideoElement,
        isAlreadyRegistered: () => videoFrameRegisterPromise !== undefined,
        onVideoDetected: () => {
          void registerVideoFrame();
        },
      });
      ctx.onInvalidated(stopMediaObserver);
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
        else syncGestureListeners();
        if (topFrame) {
          if (disabled !== prevDisabled) reportSiteStatus();
        } else if (!siteStatus.isTopStatusSynced() && disabled) {
          querySiteStatus();
        }
      }),
    );

    ctx.addEventListener(window, "pageshow", (event) => {
      if (event.persisted && topFrame && siteStatus.isDisabled()) {
        reportSiteStatus();
      }
    });
  },
});
