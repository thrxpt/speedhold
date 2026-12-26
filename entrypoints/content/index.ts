import {
  canRelayToOtherFrames,
  type ContentToBackgroundMessage,
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
  isSiteStatusQueryResponse,
  isTopFrame,
  TOP_FRAME_ID,
} from "@/utils/frame-relay";
import { computeIndicatorPosition } from "@/utils/indicator-position";
import {
  isKeybindKey,
  isKeybindRelease,
  type Keybind,
  matchesKeybind,
  parseKeybind,
} from "@/utils/keybind";
import { createWheelStepper, getKeyStepDirection, stepSpeed } from "@/utils/speed-step";
import { resolveVideo } from "@/utils/video-resolver";

import { createIndicator } from "./indicator";

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  async main(ctx) {
    await ensureSettingsMigrated();
    if (ctx.isInvalid) return;

    const [initialPlaybackSpeed, initialKeybind, initialShowIndicator, disabledHosts] =
      await Promise.all([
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

    let playbackSpeed = initialPlaybackSpeed;
    let showIndicator = initialShowIndicator;
    let activeKeybind = parseKeybind(initialKeybind);
    let gestureSpeed: number | null = null;
    const getEffectiveSpeed = () => gestureSpeed ?? playbackSpeed;
    const wheelStepper = createWheelStepper();
    const indicator = createIndicator(ctx);

    ctx.onInvalidated(
      playbackSpeedStorage.watch((speed) => {
        playbackSpeed = speed;
        indicator.setSpeed(getEffectiveSpeed());
      }),
    );
    ctx.onInvalidated(
      showIndicatorStorage.watch((visible) => {
        showIndicator = visible;
        if (!visible) indicator.hide();
      }),
    );

    const override = createPlaybackOverride({
      resolveVideo: () => resolveVideo(),
      getSpeed: getEffectiveSpeed,
      onVideo(state) {
        if (!state || !showIndicator) {
          indicator.hide();
          return;
        }

        const next = computeIndicatorPosition(state.video.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        if (!next) {
          indicator.hide();
          return;
        }

        indicator.show({
          speed: getEffectiveSpeed(),
          position: next,
          status: state.status,
        });
      },
    });

    const outgoingRelay = createOutgoingGestureRelay({ send: sendToBackground });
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
      startRemoteOverride() {
        gestureSpeed = null;
        return override.start();
      },
      stepRemoteSpeed(direction) {
        gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
        indicator.setSpeed(gestureSpeed);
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
    };
    function stopGesture() {
      localHeldKeybind = undefined;
      frameMessages.clearRemoteGesture();
      gestureSpeed = null;
      wheelStepper.reset();
      override.stop();
      outgoingRelay.stop();
    }

    const onRuntimeMessage = (
      message: unknown,
      _sender: unknown,
      sendResponse: (response?: unknown) => void,
    ) => {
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
      reportSiteStatus();
    } else {
      void sendToBackground({ type: "site-status-query" }).then((response) => {
        if (ctx.isInvalid || !isSiteStatusQueryResponse(response)) return;
        if (response.frameId !== null) frameId = response.frameId;
        if (response.siteStatus !== null) {
          if (siteStatus.applyTopSiteStatus(response.siteStatus, { onlyIfUnsynced: true })) {
            stopGesture();
          }
        }
      });
    }

    ctx.onInvalidated(
      keybindStorage.watch((rawKeybind) => {
        activeKeybind = parseKeybind(rawKeybind);
        stopGesture();
      }),
    );
    ctx.onInvalidated(
      disabledHostsStorage.watch((hosts) => {
        const disabled = siteStatus.applyDisabledHosts(hosts);
        if (disabled) stopGesture();
        if (topFrame) reportSiteStatus();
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
            gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
            indicator.setSpeed(gestureSpeed);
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
            gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
            indicator.setSpeed(gestureSpeed);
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
    ctx.addEventListener(window, "pagehide", stopGesture);
    ctx.addEventListener(document, "visibilitychange", () => {
      if (document.hidden) stopGesture();
    });
  },
});
