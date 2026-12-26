import { isHostDisabled, normalizeHost } from "./disabled-hosts";
import type { Keybind } from "./keybind";
import type { SpeedStepDirection } from "./speed-step";

export const TOP_FRAME_ID = 0;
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

export interface GestureRelayStartMessage {
  readonly type: "gesture-relay-start";
  readonly gestureId: string;
}

export interface GestureRelayStepMessage {
  readonly type: "gesture-relay-step";
  readonly targetFrameId: number;
  readonly gestureId: string;
  readonly direction: SpeedStepDirection;
}

export interface GestureRelayStopMessage {
  readonly type: "gesture-relay-stop";
  readonly targetFrameId: number;
  readonly gestureId: string;
}

export type ContentToBackgroundMessage =
  | SiteStatusMessage
  | SiteStatusQueryMessage
  | GestureRelayStartMessage
  | GestureRelayStepMessage
  | GestureRelayStopMessage;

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
}

export interface FrameGestureStepMessage {
  readonly type: "frame-gesture-step";
  readonly gestureId: string;
  readonly direction: SpeedStepDirection;
}

export interface FrameGestureStopMessage {
  readonly type: "frame-gesture-stop";
  readonly gestureId: string;
}

export type BackgroundToFrameMessage =
  | TopSiteStatusRequestMessage
  | SiteStatusUpdatedMessage
  | FrameGestureProbeMessage
  | FrameGestureStartMessage
  | FrameGestureStepMessage
  | FrameGestureStopMessage;

export interface SiteStatusQueryResponse {
  readonly frameId: number | null;
  readonly siteStatus: SiteStatus | null;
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

export interface BadgeActionApi {
  setBadgeText(details: { tabId: number; text: string }): Promise<void> | void;
  setBadgeBackgroundColor(details: { tabId: number; color: string }): Promise<void> | void;
  setBadgeTextColor?: (details: { tabId: number; color: string }) => Promise<void> | void;
}

export interface MessageSenderLike {
  readonly tab?: { readonly id?: number };
  readonly frameId?: number;
}

export interface BackgroundRelayDeps {
  readonly action?: BadgeActionApi;
  readonly sendToTab: (
    tabId: number,
    message: BackgroundToFrameMessage,
    frameId?: number,
  ) => Promise<unknown>;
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

export function isContentToBackgroundMessage(value: unknown): value is ContentToBackgroundMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;

  switch (value.type) {
    case "site-status":
      return typeof value.hostname === "string" && typeof value.disabled === "boolean";
    case "site-status-query":
      return true;
    case "gesture-relay-start":
      return isNonEmptyString(value.gestureId);
    case "gesture-relay-step":
      return (
        isFrameId(value.targetFrameId) &&
        isNonEmptyString(value.gestureId) &&
        isSpeedStepDirection(value.direction)
      );
    case "gesture-relay-stop":
      return isFrameId(value.targetFrameId) && isNonEmptyString(value.gestureId);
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
    case "frame-gesture-stop":
      return isNonEmptyString(value.gestureId);
    case "frame-gesture-step":
      return isNonEmptyString(value.gestureId) && isSpeedStepDirection(value.direction);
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

export function canRelayToOtherFrames(topFrame: boolean, childFrameCount: number): boolean {
  return !topFrame || childFrameCount > 0;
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
      return deps.sendToTab(tabId, { type: "top-site-status-request" }, TOP_FRAME_ID).then(
        (response): SiteStatusQueryResponse => ({
          frameId,
          siteStatus: isSiteStatus(response) ? response : null,
        }),
      );
    }

    case "gesture-relay-start": {
      if (tabId === undefined || frameId === undefined) {
        return Promise.resolve({ started: false } satisfies GestureRelayStartResponse);
      }
      return (async (): Promise<GestureRelayStartResponse> => {
        const probe = await deps.sendToTab(tabId, {
          type: "frame-gesture-probe",
          originFrameId: frameId,
          gestureId: rawMessage.gestureId,
        });
        if (!isFrameGestureProbeResponse(probe) || probe.frameId === frameId) {
          return { started: false };
        }
        const startResponse = await deps.sendToTab(
          tabId,
          {
            type: "frame-gesture-start",
            gestureId: rawMessage.gestureId,
          },
          probe.frameId,
        );
        return isFrameGestureStartResponse(startResponse) && startResponse.started
          ? { started: true, targetFrameId: probe.frameId }
          : { started: false };
      })();
    }

    case "gesture-relay-step": {
      if (tabId === undefined || frameId === undefined || rawMessage.targetFrameId === frameId) {
        return Promise.resolve({ ok: false });
      }
      return deps
        .sendToTab(
          tabId,
          {
            type: "frame-gesture-step",
            gestureId: rawMessage.gestureId,
            direction: rawMessage.direction,
          },
          rawMessage.targetFrameId,
        )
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
  }
}

export interface SiteStatusTrackerOptions {
  readonly isTopFrame: boolean;
  readonly ownHostname: string;
  readonly initialDisabledHosts: ReadonlySet<string> | readonly string[];
}

export interface SiteStatusTracker {
  isDisabled(): boolean;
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
}

export interface OutgoingGestureRelay {
  isActive(): boolean;
  isPending(): boolean;
  getHeldKeybind(): Keybind | undefined;
  start(keybind: Keybind): Promise<boolean>;
  step(direction: SpeedStepDirection): boolean;
  stop(): void;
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

  let state: OutgoingRelayState = { phase: "idle" };

  const sendSafe = (message: ContentToBackgroundMessage): Promise<unknown> => {
    try {
      return Promise.resolve(deps.send(message)).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  };

  return {
    isActive: () => state.phase === "active",
    isPending: () => state.phase === "pending",
    getHeldKeybind: () => (state.phase === "idle" ? undefined : state.keybind),
    async start(keybind) {
      if (state.phase !== "idle") return false;

      const gestureId = createGestureId();
      state = { phase: "pending", gestureId, keybind };

      const response = await sendSafe({ type: "gesture-relay-start", gestureId });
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
        return true;
      }

      state = { phase: "idle" };
      return false;
    },
    step(direction) {
      if (state.phase !== "active") return false;

      void sendSafe({
        type: "gesture-relay-step",
        targetFrameId: state.targetFrameId,
        gestureId: state.gestureId,
        direction,
      });
      return true;
    },
    stop() {
      if (state.phase === "idle") return;

      const stopped = state;
      state = { phase: "idle" };

      if (stopped.phase === "active") {
        void sendSafe({
          type: "gesture-relay-stop",
          targetFrameId: stopped.targetFrameId,
          gestureId: stopped.gestureId,
        });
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
  readonly hasResolvedVideo: () => boolean;
  readonly startRemoteOverride: () => boolean;
  readonly stepRemoteSpeed: (direction: SpeedStepDirection) => void;
  readonly stopRemoteOverride: () => void;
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
            !deps.hasResolvedVideo()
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

          const started = deps.startRemoteOverride();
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
            deps.stepRemoteSpeed(rawMessage.direction);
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
      }
    },
    clearRemoteGesture() {
      activeRemoteGestureId = undefined;
    },
    hasActiveRemoteGesture: () => activeRemoteGestureId !== undefined,
  };
}
