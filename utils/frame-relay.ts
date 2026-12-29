import { isHostDisabled, normalizeHost } from "./disabled-hosts";
import type { Keybind } from "./keybind";
import { LIVE_SPEED_STEP, type SpeedStepDirection, stepSpeed } from "./speed-step";

export const TOP_FRAME_ID = 0;
export const RELAY_START_DELAY_MS = 35;
export const SITE_STATUS_CACHE_TTL_MS = 2_000;
export const DISABLED_BADGE_TEXT = "OFF";
export const DISABLED_BADGE_BG_COLOR = "#52525b";
export const DISABLED_BADGE_TEXT_COLOR = "#f4f4f5";

export interface SiteStatus {
  readonly hostname: string;
  readonly disabled: boolean;
}

export interface SiteStatusMessage extends SiteStatus {
  readonly type: "site-status";
}

export interface SiteStatusQueryMessage {
  readonly type: "site-status-query";
}

export interface VideoFrameRegisterMessage {
  readonly type: "video-frame-register";
}

export interface GestureRelayStartMessage {
  readonly type: "gesture-relay-start";
  readonly gestureId: string;
  readonly elapsedMs?: number;
}

export interface GestureRelayStepMessage {
  readonly type: "gesture-relay-step";
  readonly targetFrameId: number;
  readonly gestureId: string;
  readonly direction: SpeedStepDirection;
  readonly steps?: number;
}

export interface GestureRelayStopMessage {
  readonly type: "gesture-relay-stop";
  readonly targetFrameId: number;
  readonly gestureId: string;
}

export interface GestureRelayToggleMessage {
  readonly type: "gesture-relay-toggle";
  readonly gestureId: string;
}

export type ContentToBackgroundMessage =
  | SiteStatusMessage
  | SiteStatusQueryMessage
  | VideoFrameRegisterMessage
  | GestureRelayStartMessage
  | GestureRelayStepMessage
  | GestureRelayStopMessage
  | GestureRelayToggleMessage;

export interface TopSiteStatusRequestMessage {
  readonly type: "top-site-status-request";
}

export interface SiteStatusUpdatedMessage extends SiteStatus {
  readonly type: "site-status-updated";
}

export interface FrameGestureProbeMessage {
  readonly type: "frame-gesture-probe";
  readonly originFrameId: number;
  readonly gestureId: string;
}

export interface FrameGestureStartMessage {
  readonly type: "frame-gesture-start";
  readonly gestureId: string;
  readonly elapsedMs?: number;
}

export interface FrameGestureStepMessage {
  readonly type: "frame-gesture-step";
  readonly gestureId: string;
  readonly direction: SpeedStepDirection;
  readonly steps?: number;
}

export interface FrameGestureStopMessage {
  readonly type: "frame-gesture-stop";
  readonly gestureId: string;
}

export interface FrameGestureToggleMessage {
  readonly type: "frame-gesture-toggle";
  readonly gestureId: string;
  readonly onlyStopIfActive?: boolean;
}

export type BackgroundToFrameMessage =
  | TopSiteStatusRequestMessage
  | SiteStatusUpdatedMessage
  | FrameGestureProbeMessage
  | FrameGestureStartMessage
  | FrameGestureStepMessage
  | FrameGestureStopMessage
  | FrameGestureToggleMessage;

export interface SiteStatusQueryResponse {
  readonly frameId: number | null;
  readonly siteStatus: SiteStatus | null;
}

export interface VideoFrameRegisterResponse {
  readonly frameId: number | null;
}

export interface FrameGestureProbeResponse {
  readonly frameId: number;
}

export interface FrameGestureStartResponse {
  readonly started: boolean;
}

export type GestureRelayStartResponse =
  | { readonly started: true; readonly targetFrameId: number }
  | { readonly started: false };

export type FrameGestureToggleResponse =
  | { readonly handled: true; readonly active: boolean }
  | { readonly handled: false };

export type GestureRelayToggleResponse =
  | { readonly handled: true; readonly active: boolean; readonly targetFrameId: number }
  | { readonly handled: false };

export interface BadgeActionApi {
  setBadgeText(details: { tabId: number; text: string }): Promise<void> | void;
  setBadgeBackgroundColor(details: { tabId: number; color: string }): Promise<void> | void;
  setBadgeTextColor?: (details: { tabId: number; color: string }) => Promise<void> | void;
}

export interface MessageSenderLike {
  readonly tab?: { readonly id?: number };
  readonly frameId?: number;
}

export interface BackgroundRelayStateOptions {
  readonly siteStatusCacheTtlMs?: number;
  readonly now?: () => number;
}

export interface BackgroundRelayState {
  getTabSiteStatus(tabId: number): SiteStatus | undefined;
  setTabSiteStatus(tabId: number, status: SiteStatus): void;
  clearTabSiteStatus(tabId: number): void;
  getInFlightTopSiteStatus(tabId: number): Promise<SiteStatus | null> | undefined;
  setInFlightTopSiteStatus(tabId: number, promise: Promise<SiteStatus | null> | undefined): void;
  registerVideoFrame(tabId: number, frameId: number): boolean;
  unregisterVideoFrame(tabId: number, frameId: number): boolean;
  getVideoFrames(tabId: number, excludeFrameId?: number): number[];
  hasHydratedVideoFrames(): boolean;
  hydrateVideoFrames(snapshot: unknown): void;
  exportVideoFramesSnapshot(): Record<string, number[]>;
  clearTab(tabId: number): boolean;
}

export function createBackgroundRelayState(
  options: BackgroundRelayStateOptions = {},
): BackgroundRelayState {
  const ttlMs = options.siteStatusCacheTtlMs ?? SITE_STATUS_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const tabSiteStatuses = new Map<
    number,
    { readonly status: SiteStatus; readonly expiresAt: number }
  >();
  const inFlightTopSiteStatuses = new Map<number, Promise<SiteStatus | null>>();
  const tabVideoFrames = new Map<number, Set<number>>();
  let hydratedVideoFrames = false;

  return {
    getTabSiteStatus(tabId) {
      const entry = tabSiteStatuses.get(tabId);
      if (!entry) return undefined;
      if (ttlMs >= 0 && now() >= entry.expiresAt) {
        tabSiteStatuses.delete(tabId);
        return undefined;
      }
      return entry.status;
    },
    setTabSiteStatus(tabId, status) {
      tabSiteStatuses.set(tabId, { status, expiresAt: now() + ttlMs });
    },
    clearTabSiteStatus(tabId) {
      tabSiteStatuses.delete(tabId);
      inFlightTopSiteStatuses.delete(tabId);
    },
    getInFlightTopSiteStatus: (tabId) => inFlightTopSiteStatuses.get(tabId),
    setInFlightTopSiteStatus(tabId, promise) {
      if (promise === undefined) {
        inFlightTopSiteStatuses.delete(tabId);
      } else {
        inFlightTopSiteStatuses.set(tabId, promise);
      }
    },
    registerVideoFrame(tabId, frameId) {
      let frames = tabVideoFrames.get(tabId);
      if (!frames) {
        frames = new Set<number>();
        tabVideoFrames.set(tabId, frames);
      }
      if (frames.has(frameId)) {
        // Refresh insertion order so most recently active frame is tried first.
        frames.delete(frameId);
        frames.add(frameId);
        return false;
      }
      frames.add(frameId);
      return true;
    },
    unregisterVideoFrame(tabId, frameId) {
      const frames = tabVideoFrames.get(tabId);
      if (!frames || !frames.delete(frameId)) return false;
      if (frames.size === 0) tabVideoFrames.delete(tabId);
      return true;
    },
    getVideoFrames(tabId, excludeFrameId) {
      const frames = tabVideoFrames.get(tabId);
      if (!frames || frames.size === 0) return [];
      const result: number[] = [];
      for (const frameId of frames) {
        if (frameId !== excludeFrameId) result.push(frameId);
      }
      result.reverse();
      return result;
    },
    hasHydratedVideoFrames: () => hydratedVideoFrames,
    hydrateVideoFrames(snapshot) {
      hydratedVideoFrames = true;
      if (!isRecord(snapshot)) return;
      for (const [rawTabId, rawFrames] of Object.entries(snapshot)) {
        const tabId = Number(rawTabId);
        if (!Number.isInteger(tabId) || tabId < 0 || !Array.isArray(rawFrames)) continue;
        for (const candidate of rawFrames) {
          if (!isFrameId(candidate)) continue;
          let frames = tabVideoFrames.get(tabId);
          if (!frames) {
            frames = new Set<number>();
            tabVideoFrames.set(tabId, frames);
          }
          frames.add(candidate);
        }
      }
    },
    exportVideoFramesSnapshot() {
      const snapshot: Record<string, number[]> = {};
      for (const [tabId, frames] of tabVideoFrames) {
        if (frames.size > 0) snapshot[String(tabId)] = Array.from(frames);
      }
      return snapshot;
    },
    clearTab(tabId) {
      tabSiteStatuses.delete(tabId);
      inFlightTopSiteStatuses.delete(tabId);
      return tabVideoFrames.delete(tabId);
    },
  };
}

export interface BackgroundRelayDeps {
  readonly action?: BadgeActionApi;
  readonly sendToTab: (
    tabId: number,
    message: BackgroundToFrameMessage,
    frameId?: number,
  ) => Promise<unknown>;
  readonly state?: BackgroundRelayState;
  readonly onVideoFramesChanged?: (snapshot: Record<string, number[]>) => void;
  readonly loadVideoFramesSnapshot?: () => Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFrameId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isSpeedStepDirection(value: unknown): value is SpeedStepDirection {
  return value === 1 || value === -1;
}

function isOptionalStepCount(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isInteger(value) && value > 0);
}

function isOptionalElapsedMs(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0);
}

export function isSiteStatus(value: unknown): value is SiteStatus {
  return (
    isRecord(value) && typeof value.hostname === "string" && typeof value.disabled === "boolean"
  );
}

export function isSiteStatusQueryResponse(value: unknown): value is SiteStatusQueryResponse {
  if (!isRecord(value)) return false;
  const validFrameId = value.frameId === null || isFrameId(value.frameId);
  const validSiteStatus = value.siteStatus === null || isSiteStatus(value.siteStatus);
  return validFrameId && validSiteStatus;
}

export function isVideoFrameRegisterResponse(value: unknown): value is VideoFrameRegisterResponse {
  return isRecord(value) && (value.frameId === null || isFrameId(value.frameId));
}

export function isFrameGestureProbeResponse(value: unknown): value is FrameGestureProbeResponse {
  return isRecord(value) && isFrameId(value.frameId);
}

export function isFrameGestureStartResponse(value: unknown): value is FrameGestureStartResponse {
  return isRecord(value) && typeof value.started === "boolean";
}

export function isGestureRelayStartResponse(value: unknown): value is GestureRelayStartResponse {
  if (!isRecord(value) || typeof value.started !== "boolean") return false;
  if (!value.started) return true;
  return isFrameId(value.targetFrameId);
}

export function isFrameGestureToggleResponse(value: unknown): value is FrameGestureToggleResponse {
  if (!isRecord(value) || typeof value.handled !== "boolean") return false;
  if (!value.handled) return true;
  return typeof value.active === "boolean";
}

export function isGestureRelayToggleResponse(value: unknown): value is GestureRelayToggleResponse {
  if (!isRecord(value) || typeof value.handled !== "boolean") return false;
  if (!value.handled) return true;
  return typeof value.active === "boolean" && isFrameId(value.targetFrameId);
}

export function isContentToBackgroundMessage(value: unknown): value is ContentToBackgroundMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;

  switch (value.type) {
    case "site-status":
      return typeof value.hostname === "string" && typeof value.disabled === "boolean";
    case "site-status-query":
    case "video-frame-register":
      return true;
    case "gesture-relay-start":
      return isNonEmptyString(value.gestureId) && isOptionalElapsedMs(value.elapsedMs);
    case "gesture-relay-step":
      return (
        isFrameId(value.targetFrameId) &&
        isNonEmptyString(value.gestureId) &&
        isSpeedStepDirection(value.direction) &&
        isOptionalStepCount(value.steps)
      );
    case "gesture-relay-stop":
      return isFrameId(value.targetFrameId) && isNonEmptyString(value.gestureId);
    case "gesture-relay-toggle":
      return isNonEmptyString(value.gestureId);
    default:
      return false;
  }
}

export function isBackgroundToFrameMessage(value: unknown): value is BackgroundToFrameMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;

  switch (value.type) {
    case "top-site-status-request":
      return true;
    case "site-status-updated":
      return typeof value.hostname === "string" && typeof value.disabled === "boolean";
    case "frame-gesture-probe":
      return isFrameId(value.originFrameId) && isNonEmptyString(value.gestureId);
    case "frame-gesture-start":
      return isNonEmptyString(value.gestureId) && isOptionalElapsedMs(value.elapsedMs);
    case "frame-gesture-stop":
      return isNonEmptyString(value.gestureId);
    case "frame-gesture-step":
      return (
        isNonEmptyString(value.gestureId) &&
        isSpeedStepDirection(value.direction) &&
        isOptionalStepCount(value.steps)
      );
    case "frame-gesture-toggle":
      return (
        isNonEmptyString(value.gestureId) &&
        (value.onlyStopIfActive === undefined || typeof value.onlyStopIfActive === "boolean")
      );
    default:
      return false;
  }
}

export function isTopFrame(
  win: { readonly top?: unknown } | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  if (!win) return false;
  try {
    return win === win.top;
  } catch {
    return false;
  }
}

export function getSameOriginTopHostname(
  win:
    | { readonly top?: { readonly location?: { readonly hostname?: string } } | null }
    | undefined = typeof window === "undefined" ? undefined : window,
): string | null {
  if (!win) return null;
  try {
    const hostname = win.top?.location?.hostname;
    return typeof hostname === "string" && hostname.length > 0 ? hostname : null;
  } catch {
    return null;
  }
}

export function canRelayToOtherFrames(topFrame: boolean, childFrameCount: number): boolean {
  return !topFrame || childFrameCount > 0;
}

export function shouldReportInitialSiteStatus(topFrame: boolean, disabled: boolean): boolean {
  return topFrame && disabled;
}

export function shouldQueryInitialSiteStatus(
  topFrame: boolean,
  sameOriginTopHostname: string | null,
  disabledHosts: readonly string[],
): boolean {
  return !topFrame && sameOriginTopHostname === null && disabledHosts.length > 0;
}

export interface LazyVideoObserverTarget {
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void;
}

export interface LazyVideoObserverDeps {
  readonly target: LazyVideoObserverTarget;
  readonly hasVideoElement: () => boolean;
  readonly isVideoEventTarget: (event: Event) => boolean;
  readonly isAlreadyRegistered: () => boolean;
  readonly onVideoDetected: () => void;
}

export function observeLazyVideoFrameRegistration(deps: LazyVideoObserverDeps): () => void {
  if (deps.hasVideoElement()) {
    deps.onVideoDetected();
    return () => {};
  }

  const controller = new AbortController();
  const onMediaActivity = (event: Event) => {
    if (deps.isAlreadyRegistered()) {
      controller.abort();
      return;
    }
    if (deps.isVideoEventTarget(event) || deps.hasVideoElement()) {
      controller.abort();
      deps.onVideoDetected();
    }
  };

  deps.target.addEventListener("loadedmetadata", onMediaActivity, {
    capture: true,
    passive: true,
    signal: controller.signal,
  });
  deps.target.addEventListener("play", onMediaActivity, {
    capture: true,
    passive: true,
    signal: controller.signal,
  });

  return () => controller.abort();
}

function invokeBadgeMethod(call: () => Promise<void> | void): Promise<void> {
  try {
    return Promise.resolve(call()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function updateSiteBadge(
  action: BadgeActionApi | undefined,
  tabId: number,
  disabled: boolean,
): Promise<void> {
  if (!action) return Promise.resolve();

  if (!disabled) {
    return invokeBadgeMethod(() => action.setBadgeText({ tabId, text: "" }));
  }

  const updates: Promise<void>[] = [
    invokeBadgeMethod(() => action.setBadgeText({ tabId, text: DISABLED_BADGE_TEXT })),
    invokeBadgeMethod(() =>
      action.setBadgeBackgroundColor({ tabId, color: DISABLED_BADGE_BG_COLOR }),
    ),
  ];

  if (typeof action.setBadgeTextColor === "function") {
    const setBadgeTextColor = action.setBadgeTextColor.bind(action);
    updates.push(
      invokeBadgeMethod(() => setBadgeTextColor({ tabId, color: DISABLED_BADGE_TEXT_COLOR })),
    );
  }

  return Promise.all(updates).then(() => {});
}

export function handleBackgroundMessage(
  rawMessage: unknown,
  sender: MessageSenderLike,
  deps: BackgroundRelayDeps,
): Promise<unknown> | undefined {
  if (!isContentToBackgroundMessage(rawMessage)) return undefined;

  const tabId = sender.tab?.id;
  const frameId = sender.frameId;

  switch (rawMessage.type) {
    case "site-status": {
      if (tabId === undefined || frameId !== TOP_FRAME_ID) {
        return Promise.resolve({ ok: false });
      }
      deps.state?.setTabSiteStatus(tabId, {
        hostname: rawMessage.hostname,
        disabled: rawMessage.disabled,
      });
      return Promise.all([
        updateSiteBadge(deps.action, tabId, rawMessage.disabled),
        deps.sendToTab(tabId, {
          type: "site-status-updated",
          hostname: rawMessage.hostname,
          disabled: rawMessage.disabled,
        }),
      ]).then(() => ({ ok: true }));
    }

    case "site-status-query": {
      if (tabId === undefined || frameId === undefined) {
        return Promise.resolve({
          frameId: null,
          siteStatus: null,
        } satisfies SiteStatusQueryResponse);
      }
      if (frameId === TOP_FRAME_ID) {
        return Promise.resolve({ frameId, siteStatus: null } satisfies SiteStatusQueryResponse);
      }
      const cached = deps.state?.getTabSiteStatus(tabId);
      if (cached !== undefined) {
        return Promise.resolve({
          frameId,
          siteStatus: cached,
        } satisfies SiteStatusQueryResponse);
      }
      const inFlight = deps.state?.getInFlightTopSiteStatus(tabId);
      if (inFlight) {
        return inFlight.then(
          (siteStatus): SiteStatusQueryResponse => ({
            frameId,
            siteStatus,
          }),
        );
      }
      const request = deps
        .sendToTab(tabId, { type: "top-site-status-request" }, TOP_FRAME_ID)
        .then((response): SiteStatus | null => {
          if (!isSiteStatus(response)) return null;
          deps.state?.setTabSiteStatus(tabId, response);
          return response;
        });
      if (deps.state) {
        const tracked = request.finally(() => {
          if (deps.state?.getInFlightTopSiteStatus(tabId) === tracked) {
            deps.state.setInFlightTopSiteStatus(tabId, undefined);
          }
        });
        deps.state.setInFlightTopSiteStatus(tabId, tracked);
        return tracked.then(
          (siteStatus): SiteStatusQueryResponse => ({
            frameId,
            siteStatus,
          }),
        );
      }
      return request.then(
        (siteStatus): SiteStatusQueryResponse => ({
          frameId,
          siteStatus,
        }),
      );
    }

    case "video-frame-register": {
      if (tabId === undefined || frameId === undefined) {
        return Promise.resolve({ frameId: null } satisfies VideoFrameRegisterResponse);
      }
      if (deps.state) {
        const changed = deps.state.registerVideoFrame(tabId, frameId);
        if (changed) deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
      }
      return Promise.resolve({ frameId } satisfies VideoFrameRegisterResponse);
    }

    case "gesture-relay-start": {
      if (tabId === undefined || frameId === undefined) {
        return Promise.resolve({ started: false } satisfies GestureRelayStartResponse);
      }
      return (async (): Promise<GestureRelayStartResponse> => {
        const startMessage: FrameGestureStartMessage =
          rawMessage.elapsedMs !== undefined
            ? {
                type: "frame-gesture-start",
                gestureId: rawMessage.gestureId,
                elapsedMs: rawMessage.elapsedMs,
              }
            : {
                type: "frame-gesture-start",
                gestureId: rawMessage.gestureId,
              };

        if (deps.state) {
          if (!deps.state.hasHydratedVideoFrames() && deps.loadVideoFramesSnapshot) {
            try {
              const snapshot = await deps.loadVideoFramesSnapshot();
              deps.state.hydrateVideoFrames(snapshot);
            } catch {
              deps.state.hydrateVideoFrames(undefined);
            }
          }

          const registered = deps.state.getVideoFrames(tabId, frameId);
          const candidates =
            frameId !== TOP_FRAME_ID && !registered.includes(TOP_FRAME_ID)
              ? [...registered, TOP_FRAME_ID]
              : registered;

          let prunedAny = false;
          for (const candidateFrameId of candidates) {
            const startResponse = await deps.sendToTab(tabId, startMessage, candidateFrameId);
            if (isFrameGestureStartResponse(startResponse) && startResponse.started) {
              if (prunedAny) {
                deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
              }
              return { started: true, targetFrameId: candidateFrameId };
            }
            if (startResponse === undefined && candidateFrameId !== TOP_FRAME_ID) {
              if (deps.state.unregisterVideoFrame(tabId, candidateFrameId)) {
                prunedAny = true;
              }
            }
          }
          if (prunedAny) {
            deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
          }
        }

        const probe = await deps.sendToTab(tabId, {
          type: "frame-gesture-probe",
          originFrameId: frameId,
          gestureId: rawMessage.gestureId,
        });
        if (!isFrameGestureProbeResponse(probe) || probe.frameId === frameId) {
          return { started: false };
        }
        const startResponse = await deps.sendToTab(tabId, startMessage, probe.frameId);
        if (isFrameGestureStartResponse(startResponse) && startResponse.started) {
          if (deps.state) {
            const changed = deps.state.registerVideoFrame(tabId, probe.frameId);
            if (changed) deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
          }
          return { started: true, targetFrameId: probe.frameId };
        }
        return { started: false };
      })();
    }

    case "gesture-relay-step": {
      if (tabId === undefined || frameId === undefined || rawMessage.targetFrameId === frameId) {
        return Promise.resolve({ ok: false });
      }
      const stepMessage: FrameGestureStepMessage =
        rawMessage.steps !== undefined && rawMessage.steps > 1
          ? {
              type: "frame-gesture-step",
              gestureId: rawMessage.gestureId,
              direction: rawMessage.direction,
              steps: rawMessage.steps,
            }
          : {
              type: "frame-gesture-step",
              gestureId: rawMessage.gestureId,
              direction: rawMessage.direction,
            };
      return deps
        .sendToTab(tabId, stepMessage, rawMessage.targetFrameId)
        .then(() => ({ ok: true }));
    }

    case "gesture-relay-stop": {
      if (tabId === undefined || frameId === undefined || rawMessage.targetFrameId === frameId) {
        return Promise.resolve({ ok: false });
      }
      return deps
        .sendToTab(
          tabId,
          {
            type: "frame-gesture-stop",
            gestureId: rawMessage.gestureId,
          },
          rawMessage.targetFrameId,
        )
        .then(() => ({ ok: true }));
    }

    case "gesture-relay-toggle": {
      if (tabId === undefined || frameId === undefined) {
        return Promise.resolve({ handled: false } satisfies GestureRelayToggleResponse);
      }
      return (async (): Promise<GestureRelayToggleResponse> => {
        if (deps.state) {
          if (!deps.state.hasHydratedVideoFrames() && deps.loadVideoFramesSnapshot) {
            try {
              const snapshot = await deps.loadVideoFramesSnapshot();
              deps.state.hydrateVideoFrames(snapshot);
            } catch {
              deps.state.hydrateVideoFrames(undefined);
            }
          }

          const registered = deps.state.getVideoFrames(tabId, frameId);
          const candidates =
            frameId !== TOP_FRAME_ID && !registered.includes(TOP_FRAME_ID)
              ? [...registered, TOP_FRAME_ID]
              : registered;

          let prunedAny = false;
          let liveCandidates = candidates;

          if (candidates.length > 1) {
            const stopResults = await Promise.all(
              candidates.map(async (candidateFrameId) => ({
                candidateFrameId,
                response: await deps.sendToTab(
                  tabId,
                  {
                    type: "frame-gesture-toggle",
                    gestureId: rawMessage.gestureId,
                    onlyStopIfActive: true,
                  },
                  candidateFrameId,
                ),
              })),
            );

            const nextLive: number[] = [];
            let stoppedFrameId: number | undefined;
            for (const { candidateFrameId, response } of stopResults) {
              if (isFrameGestureToggleResponse(response) && response.handled && !response.active) {
                stoppedFrameId ??= candidateFrameId;
              }
              if (response === undefined && candidateFrameId !== TOP_FRAME_ID) {
                if (deps.state.unregisterVideoFrame(tabId, candidateFrameId)) {
                  prunedAny = true;
                }
              } else {
                nextLive.push(candidateFrameId);
              }
            }

            if (stoppedFrameId !== undefined) {
              if (prunedAny) {
                deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
              }
              return { handled: true, active: false, targetFrameId: stoppedFrameId };
            }

            liveCandidates = nextLive;
          }

          for (const candidateFrameId of liveCandidates) {
            const response = await deps.sendToTab(
              tabId,
              { type: "frame-gesture-toggle", gestureId: rawMessage.gestureId },
              candidateFrameId,
            );
            if (isFrameGestureToggleResponse(response) && response.handled) {
              const registeredChanged = response.active
                ? deps.state.registerVideoFrame(tabId, candidateFrameId)
                : false;
              if (prunedAny || registeredChanged) {
                deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
              }
              return { handled: true, active: response.active, targetFrameId: candidateFrameId };
            }
            if (response === undefined && candidateFrameId !== TOP_FRAME_ID) {
              if (deps.state.unregisterVideoFrame(tabId, candidateFrameId)) {
                prunedAny = true;
              }
            }
          }

          if (prunedAny) {
            deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
          }
        }

        const probe = await deps.sendToTab(tabId, {
          type: "frame-gesture-probe",
          originFrameId: frameId,
          gestureId: rawMessage.gestureId,
        });
        if (!isFrameGestureProbeResponse(probe) || probe.frameId === frameId) {
          return { handled: false };
        }

        const toggleResponse = await deps.sendToTab(
          tabId,
          { type: "frame-gesture-toggle", gestureId: rawMessage.gestureId },
          probe.frameId,
        );
        if (isFrameGestureToggleResponse(toggleResponse) && toggleResponse.handled) {
          if (deps.state) {
            const changed = deps.state.registerVideoFrame(tabId, probe.frameId);
            if (changed) deps.onVideoFramesChanged?.(deps.state.exportVideoFramesSnapshot());
          }
          return {
            handled: true,
            active: toggleResponse.active,
            targetFrameId: probe.frameId,
          };
        }
        return { handled: false };
      })();
    }
  }
}

export interface SiteStatusTrackerOptions {
  readonly isTopFrame: boolean;
  readonly ownHostname: string;
  readonly initialDisabledHosts: ReadonlySet<string> | readonly string[];
}

export interface SiteStatusTracker {
  isDisabled(): boolean;
  isTopStatusSynced(): boolean;
  getOwnSiteStatus(): SiteStatus;
  applyDisabledHosts(hosts: ReadonlySet<string> | readonly string[]): boolean;
  applyTopSiteStatus(status: SiteStatus, options?: { readonly onlyIfUnsynced?: boolean }): boolean;
}

export function createSiteStatusTracker(options: SiteStatusTrackerOptions): SiteStatusTracker {
  const normalizedOwnHostname = normalizeHost(options.ownHostname);
  let syncedTopStatus: SiteStatus | null = null;
  let disabled = isHostDisabled(options.initialDisabledHosts, normalizedOwnHostname);

  return {
    isDisabled: () => disabled,
    isTopStatusSynced: () => options.isTopFrame || syncedTopStatus !== null,
    getOwnSiteStatus: () => ({ hostname: options.ownHostname, disabled }),
    applyDisabledHosts(hosts) {
      if (options.isTopFrame || syncedTopStatus === null) {
        disabled = isHostDisabled(hosts, normalizedOwnHostname);
        return disabled;
      }

      disabled = isHostDisabled(hosts, syncedTopStatus.hostname);
      syncedTopStatus = { hostname: syncedTopStatus.hostname, disabled };
      return disabled;
    },
    applyTopSiteStatus(status, applyOptions) {
      if (options.isTopFrame) return disabled;
      if (applyOptions?.onlyIfUnsynced && syncedTopStatus !== null) return disabled;

      syncedTopStatus = status;
      disabled = status.disabled;
      return disabled;
    },
  };
}

export interface OutgoingGestureRelayDeps {
  readonly send: (message: ContentToBackgroundMessage) => Promise<unknown>;
  readonly createGestureId?: () => string;
  readonly startDelayMs?: number;
  readonly scheduleStartDelay?: (cb: () => void, delayMs: number) => () => void;
  readonly now?: () => number;
  readonly scheduleStepFlush?: (flush: () => void) => () => void;
  readonly getInitialSpeed?: () => number;
}

export interface OutgoingGestureRelay {
  isActive(): boolean;
  isPending(): boolean;
  getHeldKeybind(): Keybind | undefined;
  start(keybind: Keybind): Promise<boolean>;
  step(direction: SpeedStepDirection): boolean;
  stop(): void;
  toggle(): Promise<boolean>;
}

type OutgoingRelayState =
  | { readonly phase: "idle" }
  | { readonly phase: "pending"; readonly gestureId: string; readonly keybind: Keybind }
  | {
      readonly phase: "active";
      readonly gestureId: string;
      readonly keybind: Keybind;
      readonly targetFrameId: number;
    };

export function createOutgoingGestureRelay(deps: OutgoingGestureRelayDeps): OutgoingGestureRelay {
  const prefix = Math.random().toString(36).slice(2, 10);
  let sequence = 0;
  const createGestureId = deps.createGestureId ?? (() => `${prefix}-${++sequence}`);
  const startDelayMs =
    deps.startDelayMs !== undefined && Number.isFinite(deps.startDelayMs) && deps.startDelayMs > 0
      ? deps.startDelayMs
      : 0;
  const scheduleStartDelay =
    deps.scheduleStartDelay ??
    ((cb: () => void, delayMs: number) => {
      const id = globalThis.setTimeout(cb, delayMs);
      return () => globalThis.clearTimeout(id);
    });
  const now = deps.now ?? (() => performance.now());

  let state: OutgoingRelayState = { phase: "idle" };
  let cancelPendingStartDelay: (() => void) | undefined;
  let cancelStepFlush: (() => void) | undefined;
  let pendingStepDelta = 0;
  let lastSentSpeed: number | undefined;
  let targetSpeed: number | undefined;
  let toggleInFlight = false;

  const sendSafe = (message: ContentToBackgroundMessage): Promise<unknown> => {
    try {
      return Promise.resolve(deps.send(message)).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  };

  const resetStepCoalescing = () => {
    cancelStepFlush?.();
    cancelStepFlush = undefined;
    pendingStepDelta = 0;
    lastSentSpeed = undefined;
    targetSpeed = undefined;
  };

  const flushSteps = () => {
    cancelStepFlush = undefined;
    if (state.phase !== "active") {
      pendingStepDelta = 0;
      return;
    }

    let direction: SpeedStepDirection;
    let steps: number;

    if (lastSentSpeed !== undefined && targetSpeed !== undefined) {
      pendingStepDelta = 0;
      const diff = Math.round((targetSpeed - lastSentSpeed) * 10) / 10;
      if (diff === 0) return;
      direction = diff > 0 ? 1 : -1;
      steps = Math.max(1, Math.ceil(Math.abs(diff) / LIVE_SPEED_STEP - 1e-9));
      lastSentSpeed = targetSpeed;
    } else {
      const delta = pendingStepDelta;
      pendingStepDelta = 0;
      if (delta === 0) return;
      direction = delta > 0 ? 1 : -1;
      steps = Math.abs(delta);
    }

    const message: GestureRelayStepMessage =
      steps > 1
        ? {
            type: "gesture-relay-step",
            targetFrameId: state.targetFrameId,
            gestureId: state.gestureId,
            direction,
            steps,
          }
        : {
            type: "gesture-relay-step",
            targetFrameId: state.targetFrameId,
            gestureId: state.gestureId,
            direction,
          };

    void sendSafe(message);
  };

  const waitStartDelay = (gestureId: string): Promise<number | null> => {
    const startedAt = now();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (elapsedMs: number | null) => {
        if (settled) return;
        settled = true;
        cancelPendingStartDelay = undefined;
        resolve(elapsedMs);
      };
      const cancelTimer = scheduleStartDelay(() => {
        const stillPending = state.phase === "pending" && state.gestureId === gestureId;
        finish(stillPending ? Math.max(0, Math.round(now() - startedAt)) : null);
      }, startDelayMs);
      cancelPendingStartDelay = () => {
        cancelTimer();
        finish(null);
      };
    });
  };

  return {
    isActive: () => state.phase === "active",
    isPending: () => state.phase === "pending",
    getHeldKeybind: () => (state.phase === "idle" ? undefined : state.keybind),
    async start(keybind) {
      if (state.phase !== "idle") return false;

      const gestureId = createGestureId();
      state = { phase: "pending", gestureId, keybind };

      let elapsedMs: number | undefined;
      if (startDelayMs > 0) {
        const waited = await waitStartDelay(gestureId);
        if (waited === null) return false;
        elapsedMs = waited;
      }

      const startMessage: GestureRelayStartMessage =
        elapsedMs !== undefined
          ? { type: "gesture-relay-start", gestureId, elapsedMs }
          : { type: "gesture-relay-start", gestureId };

      const response = await sendSafe(startMessage);
      const stillPending = state.phase === "pending" && state.gestureId === gestureId;

      if (!stillPending) {
        if (isGestureRelayStartResponse(response) && response.started) {
          void sendSafe({
            type: "gesture-relay-stop",
            targetFrameId: response.targetFrameId,
            gestureId,
          });
        }
        return false;
      }

      if (isGestureRelayStartResponse(response) && response.started) {
        state = {
          phase: "active",
          gestureId,
          keybind,
          targetFrameId: response.targetFrameId,
        };
        const initialSpeed = deps.getInitialSpeed?.();
        if (initialSpeed !== undefined && Number.isFinite(initialSpeed)) {
          lastSentSpeed = initialSpeed;
          targetSpeed = initialSpeed;
        }
        return true;
      }

      state = { phase: "idle" };
      return false;
    },
    step(direction) {
      if (state.phase !== "active") return false;

      if (!deps.scheduleStepFlush) {
        if (lastSentSpeed !== undefined && targetSpeed !== undefined) {
          const next = stepSpeed(targetSpeed, direction);
          if (next === targetSpeed) return true;
          targetSpeed = next;
          lastSentSpeed = next;
        }
        void sendSafe({
          type: "gesture-relay-step",
          targetFrameId: state.targetFrameId,
          gestureId: state.gestureId,
          direction,
        });
        return true;
      }

      if (targetSpeed !== undefined) {
        const next = stepSpeed(targetSpeed, direction);
        if (next === targetSpeed) return true;
        targetSpeed = next;
      } else {
        pendingStepDelta += direction;
      }

      cancelStepFlush ??= deps.scheduleStepFlush(flushSteps);
      return true;
    },
    stop() {
      if (state.phase === "idle") return;

      const stopped = state;
      state = { phase: "idle" };
      cancelPendingStartDelay?.();
      resetStepCoalescing();

      if (stopped.phase === "active") {
        void sendSafe({
          type: "gesture-relay-stop",
          targetFrameId: stopped.targetFrameId,
          gestureId: stopped.gestureId,
        });
      }
    },
    async toggle() {
      if (toggleInFlight) return false;
      toggleInFlight = true;
      try {
        const response = await sendSafe({
          type: "gesture-relay-toggle",
          gestureId: createGestureId(),
        });
        return isGestureRelayToggleResponse(response) && response.handled;
      } finally {
        toggleInFlight = false;
      }
    },
  };
}

export interface FrameMessageHandlerDeps {
  readonly isTopFrame: boolean;
  readonly getFrameId: () => number | undefined;
  readonly isSiteDisabled: () => boolean;
  readonly getTopSiteStatus: () => SiteStatus;
  readonly onTopSiteStatusUpdated: (status: SiteStatus) => void;
  readonly hasLocalGesture: () => boolean;
  readonly hasActiveToggle?: () => boolean;
  readonly hasResolvedVideo: () => boolean;
  readonly startRemoteOverride: (options?: { readonly elapsedMs?: number }) => boolean;
  readonly stepRemoteSpeed: (direction: SpeedStepDirection, steps?: number) => void;
  readonly stopRemoteOverride: () => void;
  readonly toggleRemoteOverride?: (options: {
    readonly onlyStopIfActive: boolean;
  }) => FrameGestureToggleResponse;
}

export type FrameMessageHandleResult =
  | { readonly handled: true; readonly response: unknown }
  | { readonly handled: false };

export interface FrameMessageHandler {
  handleMessage(rawMessage: unknown): FrameMessageHandleResult;
  clearRemoteGesture(): void;
  hasActiveRemoteGesture(): boolean;
}

export function createFrameMessageHandler(deps: FrameMessageHandlerDeps): FrameMessageHandler {
  let activeRemoteGestureId: string | undefined;

  return {
    handleMessage(rawMessage) {
      if (!isBackgroundToFrameMessage(rawMessage)) return { handled: false };

      switch (rawMessage.type) {
        case "top-site-status-request": {
          if (!deps.isTopFrame) return { handled: false };
          return { handled: true, response: deps.getTopSiteStatus() };
        }

        case "site-status-updated": {
          if (!deps.isTopFrame) {
            deps.onTopSiteStatusUpdated({
              hostname: rawMessage.hostname,
              disabled: rawMessage.disabled,
            });
          }
          return { handled: false };
        }

        case "frame-gesture-probe": {
          const frameId = deps.getFrameId();
          if (
            frameId === undefined ||
            frameId === rawMessage.originFrameId ||
            deps.isSiteDisabled() ||
            deps.hasLocalGesture() ||
            !((deps.hasActiveToggle?.() ?? false) || deps.hasResolvedVideo())
          ) {
            return { handled: false };
          }
          return {
            handled: true,
            response: { frameId } satisfies FrameGestureProbeResponse,
          };
        }

        case "frame-gesture-start": {
          if (deps.isSiteDisabled() || deps.hasLocalGesture()) {
            return {
              handled: true,
              response: { started: false } satisfies FrameGestureStartResponse,
            };
          }

          if (activeRemoteGestureId !== undefined) {
            activeRemoteGestureId = undefined;
            deps.stopRemoteOverride();
          }

          const started =
            rawMessage.elapsedMs !== undefined
              ? deps.startRemoteOverride({ elapsedMs: rawMessage.elapsedMs })
              : deps.startRemoteOverride();
          if (started) {
            activeRemoteGestureId = rawMessage.gestureId;
          }
          return {
            handled: true,
            response: { started } satisfies FrameGestureStartResponse,
          };
        }

        case "frame-gesture-step": {
          if (activeRemoteGestureId === rawMessage.gestureId && !deps.isSiteDisabled()) {
            if (rawMessage.steps !== undefined) {
              deps.stepRemoteSpeed(rawMessage.direction, rawMessage.steps);
            } else {
              deps.stepRemoteSpeed(rawMessage.direction);
            }
          }
          return { handled: false };
        }

        case "frame-gesture-stop": {
          if (activeRemoteGestureId === rawMessage.gestureId) {
            activeRemoteGestureId = undefined;
            deps.stopRemoteOverride();
          }
          return { handled: false };
        }

        case "frame-gesture-toggle": {
          if (deps.isSiteDisabled() || deps.hasLocalGesture()) {
            return {
              handled: true,
              response: { handled: false } satisfies FrameGestureToggleResponse,
            };
          }
          return {
            handled: true,
            response:
              deps.toggleRemoteOverride?.({
                onlyStopIfActive: rawMessage.onlyStopIfActive === true,
              }) ?? ({ handled: false } satisfies FrameGestureToggleResponse),
          };
        }
      }
    },
    clearRemoteGesture() {
      activeRemoteGestureId = undefined;
    },
    hasActiveRemoteGesture: () => activeRemoteGestureId !== undefined,
  };
}
