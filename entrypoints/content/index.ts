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
import { MIN_HOLD_MS, type PlaybackIndicatorState } from "@/utils/playback-override";
import { createWheelStepper, getKeyStepDirection, stepSpeed } from "@/utils/speed-step";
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

    let playbackSpeed = initialSettings.playbackSpeed;
    let showIndicator = initialSettings.showIndicator;
    let activeKeybind = parseKeybind(initialSettings.keybind);
    let gestureSpeed: number | null = null;
    const getEffectiveSpeed = () => gestureSpeed ?? playbackSpeed;
    const wheelStepper = createWheelStepper();
    const indicator = createIndicator(ctx);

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
        speed: getEffectiveSpeed(),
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
      getSpeed: getEffectiveSpeed,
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

        // If the tracked video did not change and we already have a position, only update status/speed.
        if (state.video === previousVideo && lastIndicatorPosition !== null) {
          indicator.show({
            speed: getEffectiveSpeed(),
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
      getInitialSpeed: () => playbackSpeed,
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
        gestureSpeed = null;
        const holdDelayMs =
          options?.elapsedMs !== undefined
            ? Math.max(0, MIN_HOLD_MS - options.elapsedMs)
            : undefined;
        return override.start(holdDelayMs !== undefined ? { holdDelayMs } : undefined);
      },
      stepRemoteSpeed(direction, steps) {
        gestureSpeed = stepSpeed(getEffectiveSpeed(), direction, steps);
        indicator.setSpeed(gestureSpeed);
        override.sync();
      },
      stopRemoteOverride() {
        gestureSpeed = null;
        override.stop();
      },
    });
    const stopRemoteGesture = () => {
      if (!frameMessages.hasActiveRemoteGesture()) return;
      frameMessages.clearRemoteGesture();
      gestureSpeed = null;
      override.stop();
      syncGestureListeners();
    };
    const stopLocalAndOutgoingGesture = () => {
      const hadLocal = localHeldKeybind !== undefined;
      localHeldKeybind = undefined;
      wheelStepper.reset();
      if (hadLocal) {
        gestureSpeed = null;
        override.stop();
      }
      outgoingRelay.stop();
      syncGestureListeners();
    };
    function stopGesture() {
      localHeldKeybind = undefined;
      frameMessages.clearRemoteGesture();
      gestureSpeed = null;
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
              gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
              indicator.setSpeed(gestureSpeed);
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
              gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
              indicator.setSpeed(gestureSpeed);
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
              disabled: isHostDisabled(initialSettings.disabledHosts, sameOriginTopHostname),
            },
            { onlyIfUnsynced: true },
          )
        ) {
          stopGesture();
        } else {
          syncGestureListeners();
        }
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
          playbackSpeed = speed;
          indicator.setSpeed(getEffectiveSpeed());
          override.sync();
        },
        showIndicator(visible) {
          showIndicator = visible;
          resolvedRectCache.clear();
          syncIndicatorVisibility();
        },
        keybind(rawKeybind) {
          activeKeybind = parseKeybind(rawKeybind);
          stopGesture();
        },
        disabledHosts(hosts) {
          const prevDisabled = siteStatus.isDisabled();
          const disabled = siteStatus.applyDisabledHosts(hosts);
          if (disabled) stopGesture();
          else syncGestureListeners();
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
