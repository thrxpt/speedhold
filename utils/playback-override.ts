export const MIN_HOLD_MS = 100;
const BOOST_MIN_BUFFER_SECONDS = 1;
const BOOST_RESUME_BUFFER_SECONDS = 2;
const BUFFER_GAP_EPSILON_SECONDS = 0.05;
const ACTIVE_HEARTBEAT_MS = 250;
const STALLED_HEARTBEAT_MS = 500;
const RESOLVE_FALLBACK_INTERVAL_MS = 500;
const RATECHANGE_BURST_LIMIT = 5;
const RATECHANGE_BURST_WINDOW_MS = 100;

export type PlaybackIndicatorStatus = "active" | "buffering";

export type PlaybackIndicatorState = {
  video: HTMLVideoElement;
  status: PlaybackIndicatorStatus;
} | null;

export type OverrideSession = "momentary" | "latched";

export interface PlaybackOverrideStartOptions {
  readonly session?: OverrideSession;
  readonly holdDelayMs?: number;
}

export interface PlaybackOverrideDeps {
  resolveVideo: () => HTMLVideoElement | null;
  getSpeed: () => number;
  onVideo: (state: PlaybackIndicatorState) => void;
  requestFrame?: (cb: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
}

interface ActiveGestureBase {
  phase: "active";
  playback: { video: HTMLVideoElement; baseRate: number; rate: number } | null;
  frameId: number | null;
  lastResolveAt: number;
}

interface MomentaryActiveGesture extends ActiveGestureBase {
  session: "momentary";
  initialVideo: HTMLVideoElement;
  wasPaused: boolean;
}

interface LatchedActiveGesture extends ActiveGestureBase {
  session: "latched";
}

type ActiveGesture = MomentaryActiveGesture | LatchedActiveGesture;

type Gesture = { phase: "pending"; readyAt: number; frameId: number | null } | ActiveGesture;

const BUFFER_MEDIA_EVENTS = [
  "waiting",
  "stalled",
  "seeking",
  "progress",
  "canplay",
  "canplaythrough",
  "playing",
  "seeked",
  "emptied",
  "timeupdate",
] as const;

function getHaveFutureData(): number {
  return typeof HTMLMediaElement !== "undefined" &&
    typeof HTMLMediaElement.HAVE_FUTURE_DATA === "number"
    ? HTMLMediaElement.HAVE_FUTURE_DATA
    : 3;
}

function getHaveCurrentData(): number {
  return typeof HTMLMediaElement !== "undefined" &&
    typeof HTMLMediaElement.HAVE_CURRENT_DATA === "number"
    ? HTMLMediaElement.HAVE_CURRENT_DATA
    : 2;
}

function isDomTrackableVideo(video: HTMLVideoElement): boolean {
  return typeof video.isConnected === "boolean";
}

function isEventTargetVideo(video: HTMLVideoElement): boolean {
  return (
    typeof video.addEventListener === "function" && typeof video.removeEventListener === "function"
  );
}

function hasElementMutation(records: MutationRecord[]): boolean {
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    for (let j = 0; j < record.addedNodes.length; j++) {
      const node = record.addedNodes[j];
      if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() !== "SPEEDHOLD-UI") {
        return true;
      }
    }
    for (let j = 0; j < record.removedNodes.length; j++) {
      const node = record.removedNodes[j];
      if (node.nodeType === 1 && (node as Element).tagName.toUpperCase() !== "SPEEDHOLD-UI") {
        return true;
      }
    }
  }
  return false;
}

export function hasBufferedPlayback(video: HTMLVideoElement, requiredSeconds: number): boolean {
  if (video.seeking || video.readyState < getHaveFutureData()) return false;

  const { buffered, currentTime, duration } = video;
  const length = buffered.length;
  if (length === 0) return false;

  // Binary search for the first buffered range ending after currentTime.
  let low = 0;
  let high = length - 1;
  let match = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (buffered.end(mid) > currentTime) {
      match = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  if (match === -1) return false;

  // Tolerate tiny MSE/HLS segment boundary micro-gaps (e.g. 5ms) right at currentTime.
  if (buffered.start(match) > currentTime + BUFFER_GAP_EPSILON_SECONDS) return false;

  let end = buffered.end(match);
  const finiteDuration = Number.isFinite(duration);
  if ((finiteDuration && end >= duration) || end - currentTime >= requiredSeconds) return true;

  // Bridge consecutive buffered segments separated only by micro-gaps.
  while (match + 1 < length) {
    const nextStart = buffered.start(match + 1);
    if (nextStart - end > BUFFER_GAP_EPSILON_SECONDS) break;
    match += 1;
    end = buffered.end(match);
    if ((finiteDuration && end >= duration) || end - currentTime >= requiredSeconds) return true;
  }

  return false;
}

export function createPlaybackOverride(deps: PlaybackOverrideDeps) {
  const requestFrame = deps.requestFrame;
  const useFrameLoop = requestFrame !== undefined;
  const cancelFrame =
    deps.cancelFrame ??
    (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : () => {});

  let gesture: Gesture | undefined;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let coalescedCheckId: ReturnType<typeof setTimeout> | null = null;
  let trackedVideo: HTMLVideoElement | null = null;
  let mutationObserver: MutationObserver | null = null;
  let liveVideos: HTMLCollectionOf<HTMLVideoElement> | null = null;
  let lastLiveVideoCount = -1;
  let resolveDirty = false;
  let domMutatedSinceResolve = false;
  let isApplyingRate = false;
  let hasReported = false;
  let lastReportedVideo: HTMLVideoElement | null = null;
  let lastReportedStatus: PlaybackIndicatorStatus | null = null;
  let rateChangeWindowStart = 0;
  let rateChangeBurstCount = 0;

  const reportVideo = (state: PlaybackIndicatorState) => {
    const nextVideo = state?.video ?? null;
    const nextStatus = state?.status ?? null;
    if (hasReported && nextVideo === lastReportedVideo && nextStatus === lastReportedStatus) {
      return;
    }
    hasReported = true;
    lastReportedVideo = nextVideo;
    lastReportedStatus = nextStatus;
    deps.onVideo(state);
  };

  const setVideoRate = (video: HTMLVideoElement, rate: number) => {
    if (video.playbackRate === rate) return;
    isApplyingRate = true;
    try {
      video.playbackRate = rate;
    } finally {
      isApplyingRate = false;
    }
  };

  const clearScheduledTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (coalescedCheckId !== null) {
      clearTimeout(coalescedCheckId);
      coalescedCheckId = null;
    }
  };

  const scheduleCoalescedCheck = (delayMs = 0) => {
    if (useFrameLoop || !gesture || coalescedCheckId !== null) return;
    coalescedCheckId = setTimeout(() => {
      coalescedCheckId = null;
      if (!gesture) return;
      evaluate(performance.now());
      scheduleNextHeartbeat(performance.now());
    }, delayMs);
  };

  const onRateChange = () => {
    if (isApplyingRate || !gesture || gesture.phase !== "active") return;
    const active = gesture;
    const playback = active.playback;
    if (!playback || playback.video !== trackedVideo) return;
    if (playback.video.playbackRate === playback.rate) return;

    const now = performance.now();
    if (now - rateChangeWindowStart > RATECHANGE_BURST_WINDOW_MS) {
      rateChangeWindowStart = now;
      rateChangeBurstCount = 0;
    }
    rateChangeBurstCount += 1;

    if (rateChangeBurstCount <= RATECHANGE_BURST_LIMIT) {
      applyRate(active, playback.video);
    } else {
      scheduleCoalescedCheck(16);
    }
  };

  const onBufferMediaEvent = () => {
    if (!gesture || gesture.phase !== "active") return;
    const playback = gesture.playback;
    if (!playback || playback.video !== trackedVideo) return;
    applyRate(gesture, playback.video);
    if (!useFrameLoop) scheduleNextHeartbeat(performance.now());
  };

  const onPauseMediaEvent = () => {
    if (!gesture || gesture.phase !== "active" || gesture.session === "latched") return;
    resolveDirty = true;
    if (!useFrameLoop) {
      evaluate(performance.now());
      scheduleNextHeartbeat(performance.now());
    }
  };

  const onEndedMediaEvent = () => {
    if (!gesture || gesture.phase !== "active") return;
    resolveDirty = true;
    if (!useFrameLoop) {
      evaluate(performance.now());
      scheduleNextHeartbeat(performance.now());
    }
  };

  const detachVideoListeners = () => {
    if (!trackedVideo) return;
    if (isEventTargetVideo(trackedVideo)) {
      trackedVideo.removeEventListener("ratechange", onRateChange);
      for (const eventName of BUFFER_MEDIA_EVENTS) {
        trackedVideo.removeEventListener(eventName, onBufferMediaEvent);
      }
      trackedVideo.removeEventListener("pause", onPauseMediaEvent);
      trackedVideo.removeEventListener("ended", onEndedMediaEvent);
    }
    trackedVideo = null;
  };

  const attachVideoListeners = (video: HTMLVideoElement | null) => {
    if (video === trackedVideo) return;
    detachVideoListeners();
    if (!video || !isEventTargetVideo(video)) return;

    trackedVideo = video;
    video.addEventListener("ratechange", onRateChange);
    for (const eventName of BUFFER_MEDIA_EVENTS) {
      video.addEventListener(eventName, onBufferMediaEvent);
    }
    video.addEventListener("pause", onPauseMediaEvent);
    video.addEventListener("ended", onEndedMediaEvent);
  };

  const isShadowDomVideo = (video: HTMLVideoElement): boolean => {
    if (typeof document === "undefined") return false;
    if (typeof video.getRootNode === "function") {
      const root = video.getRootNode();
      return root !== document && root !== video;
    }
    return liveVideos !== null && liveVideos.length === 0;
  };

  const detachMutationObserver = () => {
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    liveVideos = null;
    lastLiveVideoCount = -1;
    domMutatedSinceResolve = false;
  };

  const attachMutationObserver = () => {
    if (mutationObserver) return;
    if (typeof document === "undefined") return;

    if (typeof document.getElementsByTagName === "function") {
      liveVideos = document.getElementsByTagName("video");
      lastLiveVideoCount = liveVideos.length;
    }

    if (typeof MutationObserver === "undefined") return;
    const target = document.documentElement ?? document;
    if (!target) return;

    try {
      mutationObserver = new MutationObserver((records) => {
        if (!gesture || gesture.phase !== "active") return;
        const current = gesture.playback?.video;
        if (current && isDomTrackableVideo(current) && !current.isConnected) {
          resolveDirty = true;
          scheduleCoalescedCheck(0);
          return;
        }
        if (liveVideos && liveVideos.length !== lastLiveVideoCount) {
          lastLiveVideoCount = liveVideos.length;
          resolveDirty = true;
          scheduleCoalescedCheck(0);
          return;
        }
        if (current && isShadowDomVideo(current) && hasElementMutation(records)) {
          domMutatedSinceResolve = true;
        }
      });
      mutationObserver.observe(target, { childList: true, subtree: true });
    } catch {
      mutationObserver = null;
    }
  };

  const shouldReResolveVideo = (active: ActiveGesture, now: number): boolean => {
    const current = active.playback?.video;
    if (!current) return true;
    if (!isDomTrackableVideo(current)) return true;
    if (!current.isConnected) return true;

    const pip = typeof document !== "undefined" ? (document.pictureInPictureElement ?? null) : null;
    if (pip && pip !== current) return true;

    if (active.session === "latched") {
      if (current.ended) return true;
      if (current.paused) return false;
    } else if (current.paused || current.ended) {
      return true;
    }

    // Keep the locked primary video during buffering / dropped-connection stalls instead of
    // hijacking a smaller ad or sidebar video when readyState drops below HAVE_CURRENT_DATA.
    if (current.readyState < getHaveCurrentData()) return false;

    if (resolveDirty) return true;

    if (liveVideos && liveVideos.length === 1 && liveVideos[0] === current) return false;

    // Avoid repeated full-DOM shadow walks while a locked Shadow DOM video stays connected
    // and playing with no light-DOM element mutations.
    if (isShadowDomVideo(current) && !domMutatedSinceResolve) return false;

    return now - active.lastResolveAt >= RESOLVE_FALLBACK_INTERVAL_MS;
  };

  const applyRate = (active: ActiveGesture, video: HTMLVideoElement | null) => {
    const previous = active.playback;
    if (previous && previous.video !== video) {
      if (trackedVideo === previous.video) detachVideoListeners();
      setVideoRate(previous.video, previous.baseRate);
    }

    if (!video) {
      detachVideoListeners();
      active.playback = null;
      reportVideo(null);
      return;
    }

    const baseRate = previous?.video === video ? previous.baseRate : video.playbackRate;
    const speed = deps.getSpeed();
    const wantsBoost = speed > baseRate;
    const continuingBoost = previous?.video === video && previous.rate === speed;
    const bufferSeconds = continuingBoost ? BOOST_MIN_BUFFER_SECONDS : BOOST_RESUME_BUFFER_SECONDS;
    const canApplySpeed =
      wantsBoost && (speed <= 1 || hasBufferedPlayback(video, speed * bufferSeconds));
    const rate = canApplySpeed ? speed : baseRate;

    if (previous?.video === video) previous.rate = rate;
    else active.playback = { video, baseRate, rate };

    setVideoRate(video, rate);
    attachVideoListeners(video);

    reportVideo(wantsBoost ? { video, status: canApplySpeed ? "active" : "buffering" } : null);
  };

  const evaluate = (now: number) => {
    if (!gesture) return;

    if (gesture.phase === "pending") {
      if (now < gesture.readyAt) return;

      const video = deps.resolveVideo();
      if (video && deps.getSpeed() > video.playbackRate) {
        gesture = {
          phase: "active",
          session: "momentary",
          initialVideo: video,
          wasPaused: video.paused,
          playback: null,
          frameId: gesture.frameId,
          lastResolveAt: now,
        };
        if (gesture.wasPaused) void video.play().catch(() => {});
        attachMutationObserver();
        applyRate(gesture, video);
      } else {
        reportVideo(null);
      }
      return;
    }

    const active = gesture;
    let video = active.playback?.video ?? null;
    if (shouldReResolveVideo(active, now)) {
      resolveDirty = false;
      domMutatedSinceResolve = false;
      active.lastResolveAt = now;
      video = deps.resolveVideo();
      if (liveVideos) lastLiveVideoCount = liveVideos.length;
    }
    applyRate(active, video);
  };

  const scheduleNextHeartbeat = (now: number) => {
    if (useFrameLoop || !gesture) return;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }

    let delay: number;
    if (gesture.phase === "pending") {
      delay = now < gesture.readyAt ? Math.max(0, gesture.readyAt - now) : ACTIVE_HEARTBEAT_MS;
    } else {
      const isBuffering =
        gesture.playback !== null &&
        (lastReportedStatus === "buffering" ||
          gesture.playback.video.readyState < getHaveFutureData());
      delay = isBuffering ? STALLED_HEARTBEAT_MS : ACTIVE_HEARTBEAT_MS;
    }

    timerId = setTimeout(() => {
      timerId = null;
      if (!gesture) return;
      const tickNow = performance.now();
      evaluate(tickNow);
      scheduleNextHeartbeat(tickNow);
    }, delay);
  };

  const enforce = (now: number) => {
    if (!gesture) return;
    evaluate(now);
    if (gesture && requestFrame) gesture.frameId = requestFrame(enforce);
  };

  const start = (options?: PlaybackOverrideStartOptions) => {
    const session: OverrideSession = options?.session ?? "momentary";
    if (gesture) return false;

    const initialVideo = deps.resolveVideo();
    if (!initialVideo) return false;

    if (session === "latched") {
      if (deps.getSpeed() <= initialVideo.playbackRate) return false;

      hasReported = false;
      lastReportedVideo = null;
      lastReportedStatus = null;
      resolveDirty = false;
      domMutatedSinceResolve = false;
      rateChangeWindowStart = 0;
      rateChangeBurstCount = 0;

      const now = performance.now();
      gesture = {
        phase: "active",
        session: "latched",
        playback: null,
        frameId: requestFrame ? requestFrame(enforce) : null,
        lastResolveAt: now,
      };

      attachMutationObserver();
      applyRate(gesture, initialVideo);
      if (!useFrameLoop) scheduleNextHeartbeat(now);
      return true;
    }

    const now = performance.now();
    const holdDelayMs =
      options?.holdDelayMs !== undefined && Number.isFinite(options.holdDelayMs)
        ? Math.max(0, Math.min(MIN_HOLD_MS, options.holdDelayMs))
        : MIN_HOLD_MS;

    hasReported = false;
    lastReportedVideo = null;
    lastReportedStatus = null;
    resolveDirty = false;
    domMutatedSinceResolve = false;
    rateChangeWindowStart = 0;
    rateChangeBurstCount = 0;

    gesture = {
      phase: "pending",
      readyAt: now + holdDelayMs,
      frameId: requestFrame ? requestFrame(enforce) : null,
    };

    if (!useFrameLoop) scheduleNextHeartbeat(now);
    return true;
  };

  const sync = () => {
    if (!gesture) return;
    const now = performance.now();
    if (gesture.phase === "pending" && now < gesture.readyAt) return;
    evaluate(now);
    if (!useFrameLoop) scheduleNextHeartbeat(now);
  };

  const stop = () => {
    if (!gesture) return;

    const stopped = gesture;
    gesture = undefined;

    if (stopped.frameId !== null) cancelFrame(stopped.frameId);
    clearScheduledTimer();
    detachVideoListeners();
    detachMutationObserver();
    resolveDirty = false;
    rateChangeWindowStart = 0;
    rateChangeBurstCount = 0;

    if (stopped.phase === "pending") return;

    applyRate(stopped, null);
    if (stopped.session === "momentary" && stopped.wasPaused) stopped.initialVideo.pause();
  };

  return { start, stop, sync };
}
