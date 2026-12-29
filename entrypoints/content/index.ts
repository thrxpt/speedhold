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
import { createGestureController, type GestureController } from "@/utils/gesture-controller";
import { createGestureListenerManager } from "@/utils/gesture-listeners";
import { computeIndicatorPosition, type IndicatorPosition } from "@/utils/indicator-position";
import { parseKeybind } from "@/utils/keybind";
import { MIN_HOLD_MS, type PlaybackIndicatorState } from "@/utils/playback-override";
import {
  createResolvedRectCache,
  resolveVideo,
  resolveVideoWithRect,
  type VideoRect,
} from "@/utils/video-resolver";

import { createIndicator } from "./indicator";

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  async main(ctx) {
    const initialSettings = await readSettings();
    if (ctx.isInvalid) return;

    const topFrame = isTopFrame();
    let frameId: number | undefined = topFrame ? TOP_FRAME_ID : undefined;
    const siteStatus = createSiteStatusTracker({
      isTopFrame: topFrame,
      ownHostname: location.hostname,
      initialDisabledHosts: initialSettings.disabledHosts,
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

    let showIndicator = initialSettings.showIndicator;
    const indicator = createIndicator(ctx);
    let gestureController!: GestureController;

    const resolvedRectCache = createResolvedRectCache();
    let activeIndicatorState: PlaybackIndicatorState = null;
    let lastIndicatorPosition: IndicatorPosition | null = null;
    let observedIndicatorVideo: HTMLVideoElement | null = null;
    let indicatorResizeObserver: ResizeObserver | null = null;
    let indicatorPositionFrameId: number | null = null;
    let geometryListenersAttached = false;

    const updateIndicatorPosition = (rectOverride?: VideoRect | null) => {
      const state = activeIndicatorState;
      if (!state || !showIndicator) {
        lastIndicatorPosition = null;
        indicator.hide();
        return;
      }

      const rect = rectOverride ?? state.video.getBoundingClientRect();
      const next = computeIndicatorPosition(rect, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (!next) {
        lastIndicatorPosition = null;
        indicator.hide();
        return;
      }

      lastIndicatorPosition = next;
      indicator.show({
        speed: gestureController.getEffectiveSpeed(),
        position: next,
        status: state.status,
      });
    };

    const scheduleIndicatorPositionUpdate = () => {
      if (indicatorPositionFrameId !== null || !activeIndicatorState || !showIndicator) {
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
      if (!activeIndicatorState || !showIndicator) {
        detachIndicatorGeometryObservers();
        lastIndicatorPosition = null;
        indicator.hide();
        return;
      }

      const video = activeIndicatorState.video;
      attachIndicatorGeometryObservers(video);
      updateIndicatorPosition(cachedRect);
    };

    const override = createPlaybackOverride({
      resolveVideo: () => resolvedRectCache.record(resolveVideoWithRect()),
      getSpeed: () => gestureController.getEffectiveSpeed(),
      onVideo(state) {
        const previousVideo = activeIndicatorState?.video ?? null;
        activeIndicatorState = state;
        const freshRect = resolvedRectCache.consumeForVideo(state?.video ?? null, previousVideo);

        if (!state || !showIndicator) {
          detachIndicatorGeometryObservers();
          lastIndicatorPosition = null;
          indicator.hide();
          return;
        }

        if (state.video === previousVideo && lastIndicatorPosition !== null) {
          indicator.show({
            speed: gestureController.getEffectiveSpeed(),
            position: lastIndicatorPosition,
            status: state.status,
          });
          return;
        }

        syncIndicatorVisibility(freshRect);
      },
    });

    const outgoingRelay = createOutgoingGestureRelay({
      send: sendToBackground,
      startDelayMs: RELAY_START_DELAY_MS,
      getInitialSpeed: () => gestureController.getPlaybackSpeed(),
      scheduleStepFlush(flush) {
        const rafId = requestAnimationFrame(() => flush());
        return () => cancelAnimationFrame(rafId);
      },
    });

    const frameMessages = createFrameMessageHandler({
      isTopFrame: topFrame,
      getFrameId: () => frameId,
      isSiteDisabled: () => siteStatus.isDisabled(),
      getTopSiteStatus: () => siteStatus.getOwnSiteStatus(),
      onTopSiteStatusUpdated(status) {
        gestureController.setDisabled(siteStatus.applyTopSiteStatus(status));
      },
      hasLocalGesture: () => gestureController.hasLocalHold(),
      hasActiveToggle: () => gestureController.isToggled(),
      hasResolvedVideo: () => resolveVideo() !== null,
      startRemoteOverride(options) {
        const holdDelayMs =
          options?.elapsedMs !== undefined
            ? Math.max(0, MIN_HOLD_MS - options.elapsedMs)
            : undefined;
        return gestureController.startRemoteHold(
          holdDelayMs !== undefined ? { holdDelayMs } : undefined,
        );
      },
      stepRemoteSpeed(direction, steps) {
        gestureController.stepRemoteHold(direction, steps);
      },
      stopRemoteOverride() {
        gestureController.stopRemoteHold();
      },
      toggleRemoteOverride(options) {
        return gestureController.toggleRemote(options);
      },
    });

    let siteStatusQueryInFlight = false;
    const querySiteStatus = () => {
      if (topFrame || siteStatusQueryInFlight || siteStatus.isTopStatusSynced()) return;
      siteStatusQueryInFlight = true;
      void sendToBackground({ type: "site-status-query" })
        .then((response) => {
          if (ctx.isInvalid || !isSiteStatusQueryResponse(response)) return;
          if (response.frameId !== null) frameId = response.frameId;
          if (response.siteStatus !== null) {
            gestureController.setDisabled(
              siteStatus.applyTopSiteStatus(response.siteStatus, { onlyIfUnsynced: true }),
            );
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
        onKeyDown: (event) => gestureController.onKeyDown(event),
        onWheel: (event) => gestureController.onWheel(event),
        onKeyUp: (event) => gestureController.onKeyUp(event),
        onPointerDown: (event) => gestureController.onPointerDown(event),
        onBlur: () => gestureController.onBlur(),
        onPageHide: () => gestureController.onPageHide(),
        onVisibilityChange: () => gestureController.onVisibilityChange(document.hidden),
      },
    });

    gestureController = createGestureController({
      initialConfig: {
        activationMode: initialSettings.activationMode,
        playbackSpeed: initialSettings.playbackSpeed,
        keybind: parseKeybind(initialSettings.keybind),
        disabled: siteStatus.isDisabled(),
      },
      override,
      relay: outgoingRelay,
      listeners: gestureListeners,
      canRelayToOtherFrames: () => canRelayToOtherFrames(topFrame, window.frames.length),
      onSpeedDisplayChange: (speed) => indicator.setSpeed(speed),
      onStopRemoteHold: () => frameMessages.clearRemoteGesture(),
      onLocalToggleStarted() {
        if (!topFrame) void registerVideoFrame();
      },
    });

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
        if (
          siteStatus.isDisabled() ||
          gestureController.hasLocalHold() ||
          (!gestureController.isToggled() && resolveVideo() === null)
        ) {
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
      detachIndicatorGeometryObservers();
      gestureController.stopAll();
      gestureListeners.dispose();
    });

    if (topFrame) {
      if (shouldReportInitialSiteStatus(topFrame, siteStatus.isDisabled())) {
        reportSiteStatus();
      }
    } else {
      const sameOriginTopHostname = getSameOriginTopHostname();
      if (sameOriginTopHostname !== null) {
        gestureController.setDisabled(
          siteStatus.applyTopSiteStatus(
            {
              hostname: sameOriginTopHostname,
              disabled: isHostDisabled(initialSettings.disabledHosts, sameOriginTopHostname),
            },
            { onlyIfUnsynced: true },
          ),
        );
      } else if (
        shouldQueryInitialSiteStatus(topFrame, sameOriginTopHostname, initialSettings.disabledHosts)
      ) {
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
      watchSettings({
        playbackSpeed(speed) {
          gestureController.setPlaybackSpeed(speed);
        },
        activationMode(mode) {
          gestureController.setActivationMode(mode);
        },
        showIndicator(visible) {
          showIndicator = visible;
          resolvedRectCache.clear();
          syncIndicatorVisibility();
        },
        keybind(rawKeybind) {
          gestureController.setKeybind(parseKeybind(rawKeybind));
        },
        disabledHosts(hosts) {
          const prevDisabled = siteStatus.isDisabled();
          const disabled = siteStatus.applyDisabledHosts(hosts);
          gestureController.setDisabled(disabled);
          if (topFrame) {
            if (disabled !== prevDisabled) reportSiteStatus();
          } else if (!siteStatus.isTopStatusSynced() && disabled) {
            querySiteStatus();
          }
        },
      }),
    );

    ctx.addEventListener(window, "pageshow", (event) => {
      if (event.persisted && topFrame && siteStatus.isDisabled()) {
        reportSiteStatus();
      }
    });
  },
});
