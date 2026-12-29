import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { createDisabledHostSet } from "../utils/disabled-hosts";
import {
  type BackgroundToFrameMessage,
  type BadgeActionApi,
  canRelayToOtherFrames,
  type ContentToBackgroundMessage,
  createBackgroundRelayState,
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
  DISABLED_BADGE_BG_COLOR,
  DISABLED_BADGE_TEXT,
  DISABLED_BADGE_TEXT_COLOR,
  getSameOriginTopHostname,
  handleBackgroundMessage,
  isBackgroundToFrameMessage,
  isContentToBackgroundMessage,
  isFrameGestureProbeResponse,
  isFrameGestureStartResponse,
  isFrameGestureToggleResponse,
  isGestureRelayStartResponse,
  isGestureRelayToggleResponse,
  isSiteStatus,
  isSiteStatusQueryResponse,
  isTopFrame,
  isVideoFrameRegisterResponse,
  observeLazyVideoFrameRegistration,
  shouldQueryInitialSiteStatus,
  shouldReportInitialSiteStatus,
  type SiteStatus,
  TOP_FRAME_ID,
  updateSiteBadge,
} from "../utils/frame-relay";
import type { Keybind } from "../utils/keybind";

const SAMPLE_KEYBIND: Keybind = {
  code: "KeyS",
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createFakeBadgeAction(options: { includeTextColor?: boolean; reject?: boolean } = {}) {
  const calls: Array<{ method: string; details: unknown }> = [];
  const maybeReject = () =>
    options.reject ? Promise.reject(new Error("Tab closed")) : Promise.resolve();

  const action: BadgeActionApi = {
    setBadgeText(details) {
      calls.push({ method: "setBadgeText", details });
      return maybeReject();
    },
    setBadgeBackgroundColor(details) {
      calls.push({ method: "setBadgeBackgroundColor", details });
      return maybeReject();
    },
  };

  if (options.includeTextColor) {
    action.setBadgeTextColor = (details) => {
      calls.push({ method: "setBadgeTextColor", details });
      return maybeReject();
    };
  }

  return { action, calls };
}

describe("frame-relay type guards", () => {
  const contentMessages: ContentToBackgroundMessage[] = [
    { type: "site-status", hostname: "example.com", disabled: true },
    { type: "site-status-query" },
    { type: "gesture-relay-start", gestureId: "g-1" },
    { type: "gesture-relay-step", targetFrameId: 2, gestureId: "g-1", direction: 1 },
    { type: "gesture-relay-stop", targetFrameId: 2, gestureId: "g-1" },
    { type: "gesture-relay-toggle", gestureId: "g-1" },
  ];

  const backgroundMessages: BackgroundToFrameMessage[] = [
    { type: "top-site-status-request" },
    { type: "site-status-updated", hostname: "example.com", disabled: false },
    { type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" },
    { type: "frame-gesture-start", gestureId: "g-1" },
    { type: "frame-gesture-step", gestureId: "g-1", direction: -1 },
    { type: "frame-gesture-stop", gestureId: "g-1" },
    { type: "frame-gesture-toggle", gestureId: "g-1" },
    { type: "frame-gesture-toggle", gestureId: "g-1", onlyStopIfActive: true },
  ];

  test("keeps content-to-background and background-to-frame protocols disjoint", () => {
    for (const message of contentMessages) {
      assert.equal(isContentToBackgroundMessage(message), true);
      assert.equal(isBackgroundToFrameMessage(message), false);
    }

    for (const message of backgroundMessages) {
      assert.equal(isBackgroundToFrameMessage(message), true);
      assert.equal(isContentToBackgroundMessage(message), false);
    }
  });

  test("rejects malformed message payloads and invalid response shapes", () => {
    assert.equal(isContentToBackgroundMessage(null), false);
    assert.equal(isContentToBackgroundMessage({ type: "unknown" }), false);
    assert.equal(
      isContentToBackgroundMessage({ type: "gesture-relay-start", gestureId: "" }),
      false,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-step",
        targetFrameId: -1,
        gestureId: "g-1",
        direction: 1,
      }),
      false,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-step",
        targetFrameId: 1.5,
        gestureId: "g-1",
        direction: 1,
      }),
      false,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-step",
        targetFrameId: 1,
        gestureId: "g-1",
        direction: 0,
      }),
      false,
    );
    assert.equal(
      isBackgroundToFrameMessage({
        type: "frame-gesture-probe",
        originFrameId: -1,
        gestureId: "g",
      }),
      false,
    );
    assert.equal(isBackgroundToFrameMessage({ type: "frame-gesture-stop", gestureId: "" }), false);

    assert.equal(isSiteStatus({ hostname: "example.com", disabled: false }), true);
    assert.equal(isSiteStatus({ hostname: 123, disabled: false }), false);
    assert.equal(isSiteStatusQueryResponse({ frameId: null, siteStatus: null }), true);
    assert.equal(
      isSiteStatusQueryResponse({
        frameId: 3,
        siteStatus: { hostname: "example.com", disabled: true },
      }),
      true,
    );
    assert.equal(isSiteStatusQueryResponse({ frameId: -2, siteStatus: null }), false);
    assert.equal(isFrameGestureProbeResponse({ frameId: 2 }), true);
    assert.equal(isFrameGestureProbeResponse({ frameId: 1.2 }), false);
    assert.equal(isFrameGestureStartResponse({ started: true }), true);
    assert.equal(isFrameGestureStartResponse({ started: "yes" }), false);
    assert.equal(isGestureRelayStartResponse({ started: false }), true);
    assert.equal(isGestureRelayStartResponse({ started: true, targetFrameId: 4 }), true);
    assert.equal(isGestureRelayStartResponse({ started: true }), false);

    assert.equal(
      isContentToBackgroundMessage({ type: "gesture-relay-toggle", gestureId: "" }),
      false,
    );
    assert.equal(
      isBackgroundToFrameMessage({ type: "frame-gesture-toggle", gestureId: "" }),
      false,
    );
    assert.equal(
      isBackgroundToFrameMessage({
        type: "frame-gesture-toggle",
        gestureId: "g-1",
        onlyStopIfActive: "yes",
      }),
      false,
    );
    assert.equal(isFrameGestureToggleResponse({ handled: false }), true);
    assert.equal(isFrameGestureToggleResponse({ handled: true, active: true }), true);
    assert.equal(isFrameGestureToggleResponse({ handled: true, active: false }), true);
    assert.equal(isFrameGestureToggleResponse({ handled: true }), false);
    assert.equal(isGestureRelayToggleResponse({ handled: false }), true);
    assert.equal(
      isGestureRelayToggleResponse({ handled: true, active: true, targetFrameId: 3 }),
      true,
    );
    assert.equal(isGestureRelayToggleResponse({ handled: true, active: true }), false);
    assert.equal(
      isGestureRelayToggleResponse({ handled: true, active: "yes", targetFrameId: 3 }),
      false,
    );
  });
});

describe("frame helpers", () => {
  test("detects top frame safely including cross-origin errors", () => {
    const win: { top?: unknown } = {};
    win.top = win;
    assert.equal(isTopFrame(win), true);
    assert.equal(isTopFrame({ top: {} }), false);
    assert.equal(
      isTopFrame({
        get top() {
          throw new Error("Blocked cross-origin access");
        },
      }),
      false,
    );
    assert.equal(isTopFrame(undefined), false);
  });

  test("decides when other frames may be available for relay", () => {
    assert.equal(canRelayToOtherFrames(true, 0), false);
    assert.equal(canRelayToOtherFrames(true, 1), true);
    assert.equal(canRelayToOtherFrames(false, 0), true);
  });
});

describe("updateSiteBadge", () => {
  test("sets OFF badge text, muted background, and text color when disabled", async () => {
    const fake = createFakeBadgeAction({ includeTextColor: true });
    await updateSiteBadge(fake.action, 7, true);

    assert.deepEqual(fake.calls, [
      { method: "setBadgeText", details: { tabId: 7, text: DISABLED_BADGE_TEXT } },
      {
        method: "setBadgeBackgroundColor",
        details: { tabId: 7, color: DISABLED_BADGE_BG_COLOR },
      },
      {
        method: "setBadgeTextColor",
        details: { tabId: 7, color: DISABLED_BADGE_TEXT_COLOR },
      },
    ]);
  });

  test("supports MV2 browserAction without setBadgeTextColor returning void", async () => {
    const calls: Array<{ method: string; details: unknown }> = [];
    const mv2Action: BadgeActionApi = {
      setBadgeText(details) {
        calls.push({ method: "setBadgeText", details });
      },
      setBadgeBackgroundColor(details) {
        calls.push({ method: "setBadgeBackgroundColor", details });
      },
    };

    await updateSiteBadge(mv2Action, 9, true);
    assert.deepEqual(calls, [
      { method: "setBadgeText", details: { tabId: 9, text: DISABLED_BADGE_TEXT } },
      {
        method: "setBadgeBackgroundColor",
        details: { tabId: 9, color: DISABLED_BADGE_BG_COLOR },
      },
    ]);
  });

  test("clears badge text when enabled and handles undefined or rejected actions", async () => {
    const fake = createFakeBadgeAction({ includeTextColor: true });
    await updateSiteBadge(fake.action, 7, false);
    assert.deepEqual(fake.calls, [{ method: "setBadgeText", details: { tabId: 7, text: "" } }]);

    await updateSiteBadge(undefined, 7, true);

    const rejecting = createFakeBadgeAction({ includeTextColor: true, reject: true });
    await updateSiteBadge(rejecting.action, 7, true);
    await updateSiteBadge(rejecting.action, 7, false);
  });
});

describe("handleBackgroundMessage", () => {
  test("ignores unknown and background-to-frame messages synchronously", () => {
    const sent: unknown[] = [];
    const deps = {
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
      },
    };

    assert.equal(
      handleBackgroundMessage({ type: "other" }, { tab: { id: 1 }, frameId: 0 }, deps),
      undefined,
    );
    assert.equal(
      handleBackgroundMessage(
        { type: "site-status-updated", hostname: "a.com", disabled: true },
        { tab: { id: 1 }, frameId: 0 },
        deps,
      ),
      undefined,
    );
    assert.equal(sent.length, 0);
  });

  test("updates badge and broadcasts site-status updates only from top frame with tab id", async () => {
    const fake = createFakeBadgeAction({ includeTextColor: true });
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      action: fake.action,
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
      },
    };

    const topResult = await handleBackgroundMessage(
      { type: "site-status", hostname: "host.example", disabled: true },
      { tab: { id: 12 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(topResult, { ok: true });
    assert.equal(fake.calls.length, 3);
    assert.deepEqual(sent, [
      {
        tabId: 12,
        message: { type: "site-status-updated", hostname: "host.example", disabled: true },
        frameId: undefined,
      },
    ]);

    const childResult = await handleBackgroundMessage(
      { type: "site-status", hostname: "embed.example", disabled: false },
      { tab: { id: 12 }, frameId: 4 },
      deps,
    );
    assert.deepEqual(childResult, { ok: false });

    const noTabResult = await handleBackgroundMessage(
      { type: "site-status", hostname: "host.example", disabled: false },
      { frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(noTabResult, { ok: false });
    assert.equal(sent.length, 1);
  });

  test("handles site-status-query for child frames and prevents top-frame self-query", async () => {
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const topStatus: SiteStatus = { hostname: "host.example", disabled: true };

    const result = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 5 }, frameId: 3 },
      {
        sendToTab: async (tabId, message, frameId) => {
          sent.push({ tabId, message, frameId });
          return topStatus;
        },
      },
    );
    assert.deepEqual(result, { frameId: 3, siteStatus: topStatus });
    assert.deepEqual(sent, [
      { tabId: 5, message: { type: "top-site-status-request" }, frameId: TOP_FRAME_ID },
    ]);

    const unavailable = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 5 }, frameId: 3 },
      { sendToTab: async () => undefined },
    );
    assert.deepEqual(unavailable, { frameId: 3, siteStatus: null });

    let topQueryCalls = 0;
    const topSelf = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 5 }, frameId: TOP_FRAME_ID },
      {
        sendToTab: async () => {
          topQueryCalls += 1;
          return topStatus;
        },
      },
    );
    assert.deepEqual(topSelf, { frameId: TOP_FRAME_ID, siteStatus: null });
    assert.equal(topQueryCalls, 0);

    const missingSender = await handleBackgroundMessage(
      { type: "site-status-query" },
      {},
      { sendToTab: async () => topStatus },
    );
    assert.deepEqual(missingSender, { frameId: null, siteStatus: null });
  });

  test("relays gesture start only to a different frame that probes and starts cleanly", async () => {
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];

    const started = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-1" },
      { tab: { id: 8 }, frameId: 0 },
      {
        sendToTab: async (tabId, message, frameId) => {
          sent.push({ tabId, message, frameId });
          if (message.type === "frame-gesture-probe") return { frameId: 7 };
          if (message.type === "frame-gesture-start") return { started: true };
          return undefined;
        },
      },
    );

    assert.deepEqual(started, { started: true, targetFrameId: 7 });
    assert.deepEqual(sent, [
      {
        tabId: 8,
        message: { type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" },
        frameId: undefined,
      },
      {
        tabId: 8,
        message: { type: "frame-gesture-start", gestureId: "g-1" },
        frameId: 7,
      },
    ]);

    const selfProbe = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-2" },
      { tab: { id: 8 }, frameId: 7 },
      {
        sendToTab: async (_tabId, message) =>
          message.type === "frame-gesture-probe" ? { frameId: 7 } : { started: true },
      },
    );
    assert.deepEqual(selfProbe, { started: false });

    const noProbeMatch = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-3" },
      { tab: { id: 8 }, frameId: 0 },
      { sendToTab: async () => undefined },
    );
    assert.deepEqual(noProbeMatch, { started: false });

    const startRejected = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-4" },
      { tab: { id: 8 }, frameId: 0 },
      {
        sendToTab: async (_tabId, message) =>
          message.type === "frame-gesture-probe" ? { frameId: 5 } : { started: false },
      },
    );
    assert.deepEqual(startRejected, { started: false });
  });

  test("forwards gesture step and stop while refusing self-frame or missing tab", async () => {
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
      },
    };

    assert.deepEqual(
      await handleBackgroundMessage(
        { type: "gesture-relay-step", targetFrameId: 5, gestureId: "g-1", direction: 1 },
        { tab: { id: 3 }, frameId: 0 },
        deps,
      ),
      { ok: true },
    );
    assert.deepEqual(
      await handleBackgroundMessage(
        { type: "gesture-relay-stop", targetFrameId: 5, gestureId: "g-1" },
        { tab: { id: 3 }, frameId: 0 },
        deps,
      ),
      { ok: true },
    );
    assert.deepEqual(sent, [
      {
        tabId: 3,
        message: { type: "frame-gesture-step", gestureId: "g-1", direction: 1 },
        frameId: 5,
      },
      {
        tabId: 3,
        message: { type: "frame-gesture-stop", gestureId: "g-1" },
        frameId: 5,
      },
    ]);

    assert.deepEqual(
      await handleBackgroundMessage(
        { type: "gesture-relay-step", targetFrameId: 5, gestureId: "g-1", direction: -1 },
        { tab: { id: 3 }, frameId: 5 },
        deps,
      ),
      { ok: false },
    );
    assert.deepEqual(
      await handleBackgroundMessage(
        { type: "gesture-relay-stop", targetFrameId: 5, gestureId: "g-1" },
        { frameId: 0 },
        deps,
      ),
      { ok: false },
    );
    assert.equal(sent.length, 2);
  });
});

describe("createSiteStatusTracker", () => {
  test("top frame evaluates own hostname and ignores top-site-status updates", () => {
    const tracker = createSiteStatusTracker({
      isTopFrame: true,
      ownHostname: "host.example",
      initialDisabledHosts: ["host.example"],
    });

    assert.equal(tracker.isDisabled(), true);
    assert.deepEqual(tracker.getOwnSiteStatus(), { hostname: "host.example", disabled: true });
    assert.equal(tracker.applyTopSiteStatus({ hostname: "other.example", disabled: false }), true);
    assert.equal(tracker.applyDisabledHosts([]), false);
    assert.deepEqual(tracker.getOwnSiteStatus(), { hostname: "host.example", disabled: false });
  });

  test("child frame falls back to own hostname, syncs top status, and preserves fresher broadcasts", () => {
    const tracker = createSiteStatusTracker({
      isTopFrame: false,
      ownHostname: "embed.example",
      initialDisabledHosts: ["embed.example"],
    });

    assert.equal(tracker.isDisabled(), true);

    assert.equal(
      tracker.applyTopSiteStatus(
        { hostname: "host.example", disabled: false },
        { onlyIfUnsynced: true },
      ),
      false,
    );
    assert.equal(tracker.applyDisabledHosts(["embed.example"]), false);
    assert.equal(tracker.applyDisabledHosts(["host.example"]), true);
    assert.equal(tracker.applyDisabledHosts([]), false);

    const lateTracker = createSiteStatusTracker({
      isTopFrame: false,
      ownHostname: "embed.example",
      initialDisabledHosts: [],
    });
    assert.equal(
      lateTracker.applyTopSiteStatus({ hostname: "host.example", disabled: true }),
      true,
    );
    assert.equal(
      lateTracker.applyTopSiteStatus(
        { hostname: "host.example", disabled: false },
        { onlyIfUnsynced: true },
      ),
      true,
    );
  });

  test("supports Set-backed hosts and only flips status for affected tabs across 50 tabs", () => {
    const initialSet = createDisabledHostSet(["already-disabled.example"]);
    const trackers = Array.from({ length: 50 }, (_, i) =>
      createSiteStatusTracker({
        isTopFrame: true,
        ownHostname: `tab-${i}.example`,
        initialDisabledHosts: initialSet,
      }),
    );

    const nextSet = createDisabledHostSet(["already-disabled.example", "tab-7.example"]);
    let reportedCount = 0;
    for (const tracker of trackers) {
      const prevDisabled = tracker.isDisabled();
      const disabled = tracker.applyDisabledHosts(nextSet);
      if (disabled !== prevDisabled) reportedCount++;
    }

    assert.equal(reportedCount, 1);
    assert.equal(trackers[7]?.isDisabled(), true);
    assert.equal(trackers[0]?.isDisabled(), false);
  });
});

describe("createOutgoingGestureRelay", () => {
  test("drives idle -> pending -> active -> step -> stop lifecycle", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    const deferred = createDeferred<unknown>();
    const relay = createOutgoingGestureRelay({
      createGestureId: () => "g-1",
      send(message) {
        sent.push(message);
        if (message.type === "gesture-relay-start") return deferred.promise;
        return Promise.resolve({ ok: true });
      },
    });

    assert.equal(relay.isActive(), false);
    assert.equal(relay.isPending(), false);
    assert.equal(relay.step(1), false);

    const startPromise = relay.start(SAMPLE_KEYBIND);
    assert.equal(relay.isPending(), true);
    assert.equal(relay.getHeldKeybind(), SAMPLE_KEYBIND);
    assert.equal(relay.step(1), false);
    assert.equal(await relay.start(SAMPLE_KEYBIND), false);

    deferred.resolve({ started: true, targetFrameId: 4 });
    assert.equal(await startPromise, true);
    assert.equal(relay.isPending(), false);
    assert.equal(relay.isActive(), true);

    assert.equal(relay.step(1), true);
    assert.equal(relay.step(-1), true);
    relay.stop();

    assert.equal(relay.isActive(), false);
    assert.equal(relay.getHeldKeybind(), undefined);
    assert.deepEqual(sent, [
      { type: "gesture-relay-start", gestureId: "g-1" },
      { type: "gesture-relay-step", targetFrameId: 4, gestureId: "g-1", direction: 1 },
      { type: "gesture-relay-step", targetFrameId: 4, gestureId: "g-1", direction: -1 },
      { type: "gesture-relay-stop", targetFrameId: 4, gestureId: "g-1" },
    ]);
  });

  test("sends stop immediately when a cancelled pending start resolves as started", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    const deferred = createDeferred<unknown>();
    const relay = createOutgoingGestureRelay({
      createGestureId: () => "g-race",
      send(message) {
        sent.push(message);
        if (message.type === "gesture-relay-start") return deferred.promise;
        return Promise.resolve({ ok: true });
      },
    });

    const startPromise = relay.start(SAMPLE_KEYBIND);
    relay.stop();
    assert.equal(relay.isPending(), false);
    assert.equal(relay.isActive(), false);

    deferred.resolve({ started: true, targetFrameId: 6 });
    assert.equal(await startPromise, false);
    assert.equal(relay.isActive(), false);
    assert.deepEqual(sent, [
      { type: "gesture-relay-start", gestureId: "g-race" },
      { type: "gesture-relay-stop", targetFrameId: 6, gestureId: "g-race" },
    ]);
  });

  test("resets cleanly when start fails or returns undefined", async () => {
    const responses: unknown[] = [{ started: false }, undefined];
    const relay = createOutgoingGestureRelay({
      send: async () => responses.shift(),
    });

    assert.equal(await relay.start(SAMPLE_KEYBIND), false);
    assert.equal(relay.isActive(), false);
    assert.equal(relay.getHeldKeybind(), undefined);

    assert.equal(await relay.start(SAMPLE_KEYBIND), false);
    assert.equal(relay.isActive(), false);
    assert.equal(relay.getHeldKeybind(), undefined);
  });
});

describe("createFrameMessageHandler", () => {
  test("routes site status requests and broadcasts according to frame role", () => {
    const updates: SiteStatus[] = [];
    const topHandler = createFrameMessageHandler({
      isTopFrame: true,
      getFrameId: () => TOP_FRAME_ID,
      isSiteDisabled: () => false,
      getTopSiteStatus: () => ({ hostname: "host.example", disabled: false }),
      onTopSiteStatusUpdated: (status) => updates.push(status),
      hasLocalGesture: () => false,
      hasResolvedVideo: () => false,
      startRemoteOverride: () => false,
      stepRemoteSpeed: () => {},
      stopRemoteOverride: () => {},
    });

    assert.deepEqual(topHandler.handleMessage({ type: "top-site-status-request" }), {
      handled: true,
      response: { hostname: "host.example", disabled: false },
    });
    assert.deepEqual(
      topHandler.handleMessage({
        type: "site-status-updated",
        hostname: "host.example",
        disabled: true,
      }),
      { handled: false },
    );
    assert.equal(updates.length, 0);

    const childHandler = createFrameMessageHandler({
      isTopFrame: false,
      getFrameId: () => 2,
      isSiteDisabled: () => false,
      getTopSiteStatus: () => ({ hostname: "embed.example", disabled: false }),
      onTopSiteStatusUpdated: (status) => updates.push(status),
      hasLocalGesture: () => false,
      hasResolvedVideo: () => false,
      startRemoteOverride: () => false,
      stepRemoteSpeed: () => {},
      stopRemoteOverride: () => {},
    });

    assert.deepEqual(childHandler.handleMessage({ type: "top-site-status-request" }), {
      handled: false,
    });
    assert.deepEqual(
      childHandler.handleMessage({
        type: "site-status-updated",
        hostname: "host.example",
        disabled: true,
      }),
      { handled: false },
    );
    assert.deepEqual(updates, [{ hostname: "host.example", disabled: true }]);
  });

  test("probes only eligible frames and leaves non-matching frames silent", () => {
    let frameId: number | undefined = 3;
    let disabled = false;
    let localGesture = false;
    let hasVideo = true;

    const handler = createFrameMessageHandler({
      isTopFrame: false,
      getFrameId: () => frameId,
      isSiteDisabled: () => disabled,
      getTopSiteStatus: () => ({ hostname: "embed.example", disabled }),
      onTopSiteStatusUpdated: () => {},
      hasLocalGesture: () => localGesture,
      hasResolvedVideo: () => hasVideo,
      startRemoteOverride: () => true,
      stepRemoteSpeed: () => {},
      stopRemoteOverride: () => {},
    });

    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" }),
      { handled: true, response: { frameId: 3 } },
    );
    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 3, gestureId: "g-1" }),
      { handled: false },
    );

    disabled = true;
    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" }),
      { handled: false },
    );
    disabled = false;

    localGesture = true;
    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" }),
      { handled: false },
    );
    localGesture = false;

    hasVideo = false;
    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" }),
      { handled: false },
    );
    hasVideo = true;

    frameId = undefined;
    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" }),
      { handled: false },
    );
  });

  test("enforces gestureId matching, replaces orphaned remote gestures, and blocks when disabled", () => {
    let disabled = false;
    let localGesture = false;
    const events: string[] = [];

    const handler = createFrameMessageHandler({
      isTopFrame: false,
      getFrameId: () => 5,
      isSiteDisabled: () => disabled,
      getTopSiteStatus: () => ({ hostname: "embed.example", disabled }),
      onTopSiteStatusUpdated: () => {},
      hasLocalGesture: () => localGesture,
      hasResolvedVideo: () => true,
      startRemoteOverride: () => {
        events.push("start");
        return true;
      },
      stepRemoteSpeed: (direction) => events.push(`step:${direction}`),
      stopRemoteOverride: () => events.push("stop"),
    });

    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-1" }), {
      handled: true,
      response: { started: true },
    });
    assert.equal(handler.hasActiveRemoteGesture(), true);

    handler.handleMessage({ type: "frame-gesture-step", gestureId: "stale", direction: 1 });
    handler.handleMessage({ type: "frame-gesture-stop", gestureId: "stale" });
    assert.equal(handler.hasActiveRemoteGesture(), true);

    handler.handleMessage({ type: "frame-gesture-step", gestureId: "g-1", direction: 1 });

    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-2" }), {
      handled: true,
      response: { started: true },
    });
    handler.handleMessage({ type: "frame-gesture-stop", gestureId: "g-1" });
    assert.equal(handler.hasActiveRemoteGesture(), true);

    disabled = true;
    handler.handleMessage({ type: "frame-gesture-step", gestureId: "g-2", direction: -1 });
    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-3" }), {
      handled: true,
      response: { started: false },
    });
    disabled = false;

    handler.handleMessage({ type: "frame-gesture-stop", gestureId: "g-2" });
    assert.equal(handler.hasActiveRemoteGesture(), false);

    localGesture = true;
    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-4" }), {
      handled: true,
      response: { started: false },
    });
    localGesture = false;

    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-5" }), {
      handled: true,
      response: { started: true },
    });
    handler.clearRemoteGesture();
    assert.equal(handler.hasActiveRemoteGesture(), false);

    assert.deepEqual(events, ["start", "step:1", "stop", "start", "stop", "start"]);
  });
});

describe("startup SW wakeup elimination and same-origin optimization", () => {
  test("skips initial top-frame site-status report when site is enabled", () => {
    assert.equal(shouldReportInitialSiteStatus(true, false), false);
    assert.equal(shouldReportInitialSiteStatus(true, true), true);
    assert.equal(shouldReportInitialSiteStatus(false, true), false);
  });

  test("skips child site-status-query for same-origin iframes and empty disabledHosts", () => {
    assert.equal(shouldQueryInitialSiteStatus(false, "host.example", ["host.example"]), false);
    assert.equal(shouldQueryInitialSiteStatus(false, null, []), false);
    assert.equal(shouldQueryInitialSiteStatus(false, null, ["host.example"]), true);
    assert.equal(shouldQueryInitialSiteStatus(true, null, ["host.example"]), false);
  });

  test("reads same-origin top hostname safely and returns null on cross-origin SecurityError", () => {
    assert.equal(
      getSameOriginTopHostname({ top: { location: { hostname: "host.example" } } }),
      "host.example",
    );
    assert.equal(getSameOriginTopHostname({ top: { location: { hostname: "" } } }), null);
    assert.equal(
      getSameOriginTopHostname({
        get top(): never {
          throw new Error("SecurityError");
        },
      }),
      null,
    );
    assert.equal(getSameOriginTopHostname(undefined), null);
  });

  test("tracks synced status cleanly in createSiteStatusTracker", () => {
    const topTracker = createSiteStatusTracker({
      isTopFrame: true,
      ownHostname: "host.example",
      initialDisabledHosts: [],
    });
    assert.equal(topTracker.isTopStatusSynced(), true);

    const childTracker = createSiteStatusTracker({
      isTopFrame: false,
      ownHostname: "embed.example",
      initialDisabledHosts: [],
    });
    assert.equal(childTracker.isTopStatusSynced(), false);
    childTracker.applyTopSiteStatus({ hostname: "host.example", disabled: false });
    assert.equal(childTracker.isTopStatusSynced(), true);
  });

  test("caches and deduplicates concurrent site-status-query pings across 50 iframes", async () => {
    let clock = 1_000;
    const state = createBackgroundRelayState({ siteStatusCacheTtlMs: 2_000, now: () => clock });
    const topDeferred = createDeferred<SiteStatus>();
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      state,
      sendToTab: (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
        return topDeferred.promise;
      },
    };

    const queries = Array.from({ length: 50 }, (_, index) =>
      handleBackgroundMessage(
        { type: "site-status-query" },
        { tab: { id: 10 }, frameId: index + 1 },
        deps,
      ),
    );
    assert.equal(sent.length, 1);

    const topStatus: SiteStatus = { hostname: "host.example", disabled: false };
    topDeferred.resolve(topStatus);
    const results = await Promise.all(queries);
    for (let i = 0; i < 50; i++) {
      assert.deepEqual(results[i], { frameId: i + 1, siteStatus: topStatus });
    }

    // Subsequent query within TTL hits cache (0 new top-frame pings)
    const cached = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 10 }, frameId: 51 },
      deps,
    );
    assert.deepEqual(cached, { frameId: 51, siteStatus: topStatus });
    assert.equal(sent.length, 1);

    // After TTL expires, refreshes cleanly
    clock += 2_500;
    const refreshed = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 10 }, frameId: 52 },
      deps,
    );
    assert.deepEqual(refreshed, { frameId: 52, siteStatus: topStatus });
    assert.equal(sent.length, 2);
  });

  test("serves site-status-query from cached top site-status report with 0 frame-0 pings", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      state,
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
      },
    };

    await handleBackgroundMessage(
      { type: "site-status", hostname: "disabled.example", disabled: true },
      { tab: { id: 22 }, frameId: TOP_FRAME_ID },
      deps,
    );
    sent.length = 0;

    const queryResult = await handleBackgroundMessage(
      { type: "site-status-query" },
      { tab: { id: 22 }, frameId: 9 },
      deps,
    );
    assert.deepEqual(queryResult, {
      frameId: 9,
      siteStatus: { hostname: "disabled.example", disabled: true },
    });
    assert.equal(sent.length, 0);
  });
});

describe("targeted video-frame relay, resilience, and SW restart fallback", () => {
  test("validates video-frame-register messages, responses, and optional steps/elapsedMs", () => {
    assert.equal(isContentToBackgroundMessage({ type: "video-frame-register" }), true);
    assert.equal(isBackgroundToFrameMessage({ type: "video-frame-register" }), false);
    assert.equal(isVideoFrameRegisterResponse({ frameId: 7 }), true);
    assert.equal(isVideoFrameRegisterResponse({ frameId: null }), true);
    assert.equal(isVideoFrameRegisterResponse({ frameId: -1 }), false);

    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-start",
        gestureId: "g-1",
        elapsedMs: 35,
      }),
      true,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-start",
        gestureId: "g-1",
        elapsedMs: -1,
      }),
      false,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-step",
        targetFrameId: 3,
        gestureId: "g-1",
        direction: 1,
        steps: 6,
      }),
      true,
    );
    assert.equal(
      isContentToBackgroundMessage({
        type: "gesture-relay-step",
        targetFrameId: 3,
        gestureId: "g-1",
        direction: 1,
        steps: 0,
      }),
      false,
    );
    assert.equal(
      isBackgroundToFrameMessage({
        type: "frame-gesture-step",
        gestureId: "g-1",
        direction: -1,
        steps: 3,
      }),
      true,
    );
    assert.equal(
      isBackgroundToFrameMessage({
        type: "frame-gesture-step",
        gestureId: "g-1",
        direction: -1,
        steps: 1.5,
      }),
      false,
    );
  });

  test("targets registered video frame directly with 0 broadcast across 100 ad iframes", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      state,
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
        if (message.type === "frame-gesture-start" && frameId === 42) {
          return { started: true };
        }
        return undefined;
      },
    };

    const reg = await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 1 }, frameId: 42 },
      deps,
    );
    assert.deepEqual(reg, { frameId: 42 });

    const started = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-direct", elapsedMs: 35 },
      { tab: { id: 1 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(started, { started: true, targetFrameId: 42 });
    assert.deepEqual(sent, [
      {
        tabId: 1,
        message: { type: "frame-gesture-start", gestureId: "g-direct", elapsedMs: 35 },
        frameId: 42,
      },
    ]);
  });

  test("prunes dead/destroyed video frame and falls back to live candidate without blocking", async () => {
    const state = createBackgroundRelayState();
    const snapshots: Array<Record<string, number[]>> = [];
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    const deps = {
      state,
      onVideoFramesChanged: (snapshot: Record<string, number[]>) => snapshots.push(snapshot),
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
        // Frame 99 was destroyed (returns undefined); frame 12 is alive
        if (message.type === "frame-gesture-start" && frameId === 12) return { started: true };
        return undefined;
      },
    };

    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 4 }, frameId: 12 },
      deps,
    );
    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 4 }, frameId: 99 },
      deps,
    );

    const started = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-prune" },
      { tab: { id: 4 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(started, { started: true, targetFrameId: 12 });
    assert.deepEqual(state.getVideoFrames(4), [12]);
    assert.equal(
      sent.some((entry) => entry.message.type === "frame-gesture-probe"),
      false,
    );
    assert.deepEqual(snapshots.at(-1), { "4": [12] });
  });

  test("hydrates registered video frames after SW restart and falls back to probe when cold", async () => {
    // 1. SW restarted with session snapshot -> 0 broadcast!
    const restartedState = createBackgroundRelayState();
    const restartedSent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];
    const resumed = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-hydrated" },
      { tab: { id: 7 }, frameId: TOP_FRAME_ID },
      {
        state: restartedState,
        loadVideoFramesSnapshot: async () => ({ "7": [15] }),
        sendToTab: async (_tabId, message, frameId) => {
          restartedSent.push({ message, frameId });
          return frameId === 15 ? { started: true } : undefined;
        },
      },
    );
    assert.deepEqual(resumed, { started: true, targetFrameId: 15 });
    assert.deepEqual(restartedSent, [
      { message: { type: "frame-gesture-start", gestureId: "g-hydrated" }, frameId: 15 },
    ]);

    // 2. Cold SW with empty snapshot (or Shadow DOM video) -> probes, starts, and auto-registers
    const coldState = createBackgroundRelayState();
    const coldSent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];
    const coldDeps = {
      state: coldState,
      loadVideoFramesSnapshot: async () => undefined,
      sendToTab: async (_tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        coldSent.push({ message, frameId });
        if (message.type === "frame-gesture-probe") return { frameId: 21 };
        if (message.type === "frame-gesture-start" && frameId === 21) return { started: true };
        return undefined;
      },
    };
    const first = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-cold-1" },
      { tab: { id: 7 }, frameId: TOP_FRAME_ID },
      coldDeps,
    );
    assert.deepEqual(first, { started: true, targetFrameId: 21 });
    assert.deepEqual(coldState.getVideoFrames(7), [21]);

    // Subsequent gesture goes directly without probing!
    coldSent.length = 0;
    const second = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-cold-2" },
      { tab: { id: 7 }, frameId: TOP_FRAME_ID },
      coldDeps,
    );
    assert.deepEqual(second, { started: true, targetFrameId: 21 });
    assert.deepEqual(coldSent, [
      { message: { type: "frame-gesture-start", gestureId: "g-cold-2" }, frameId: 21 },
    ]);
  });

  test("child-originated gesture targets top frame directly without broadcast", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];
    const started = await handleBackgroundMessage(
      { type: "gesture-relay-start", gestureId: "g-child" },
      { tab: { id: 3 }, frameId: 8 },
      {
        state,
        sendToTab: async (_tabId, message, frameId) => {
          sent.push({ message, frameId });
          if (message.type === "frame-gesture-start" && frameId === TOP_FRAME_ID) {
            return { started: true };
          }
          return undefined;
        },
      },
    );
    assert.deepEqual(started, { started: true, targetFrameId: TOP_FRAME_ID });
    assert.deepEqual(sent, [
      { message: { type: "frame-gesture-start", gestureId: "g-child" }, frameId: TOP_FRAME_ID },
    ]);
  });
});

describe("quick-tap cancellation and coalesced clamped wheel stepping", () => {
  test("cancels quick tap within startDelayMs with 0 IPCs sent", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    let scheduledCb: (() => void) | undefined;
    let cancelled = false;

    const relay = createOutgoingGestureRelay({
      createGestureId: () => "g-tap",
      startDelayMs: 35,
      scheduleStartDelay(cb) {
        scheduledCb = cb;
        return () => {
          cancelled = true;
        };
      },
      send: async (message) => {
        sent.push(message);
        return { started: true, targetFrameId: 4 };
      },
    });

    const startPromise = relay.start(SAMPLE_KEYBIND);
    assert.equal(relay.isPending(), true);
    assert.equal(sent.length, 0);

    relay.stop();
    assert.equal(cancelled, true);
    assert.equal(await startPromise, false);
    assert.equal(sent.length, 0);

    // Late timer callback after cancel is a no-op
    scheduledCb?.();
    assert.equal(sent.length, 0);
  });

  test("sends elapsedMs after startDelayMs and forwards through frame message handler", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    let nowValue = 1_000;
    let triggerDelay: (() => void) | undefined;

    const relay = createOutgoingGestureRelay({
      createGestureId: () => "g-hold",
      startDelayMs: 35,
      now: () => nowValue,
      scheduleStartDelay(cb) {
        triggerDelay = cb;
        return () => {};
      },
      send: async (message) => {
        sent.push(message);
        return { started: true, targetFrameId: 5 };
      },
    });

    const startPromise = relay.start(SAMPLE_KEYBIND);
    nowValue = 1_038;
    triggerDelay?.();
    assert.equal(await startPromise, true);
    assert.deepEqual(sent, [{ type: "gesture-relay-start", gestureId: "g-hold", elapsedMs: 38 }]);

    let receivedElapsed: number | undefined;
    const stepCalls: Array<{ direction: number; steps?: number }> = [];
    const handler = createFrameMessageHandler({
      isTopFrame: false,
      getFrameId: () => 5,
      isSiteDisabled: () => false,
      getTopSiteStatus: () => ({ hostname: "embed.example", disabled: false }),
      onTopSiteStatusUpdated: () => {},
      hasLocalGesture: () => false,
      hasResolvedVideo: () => true,
      startRemoteOverride(options) {
        receivedElapsed = options?.elapsedMs;
        return true;
      },
      stepRemoteSpeed(direction, steps) {
        stepCalls.push({ direction, steps });
      },
      stopRemoteOverride: () => {},
    });

    handler.handleMessage({ type: "frame-gesture-start", gestureId: "g-hold", elapsedMs: 38 });
    handler.handleMessage({
      type: "frame-gesture-step",
      gestureId: "g-hold",
      direction: 1,
      steps: 6,
    });
    assert.equal(receivedElapsed, 38);
    assert.deepEqual(stepCalls, [{ direction: 1, steps: 6 }]);
  });

  test("coalesces 20 rapid wheel steps into 1 IPC and drops clamped no-ops at 5.0x / 1.0x", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    let pendingFlush: (() => void) | undefined;
    const runPendingFlush = () => {
      const fn = pendingFlush;
      pendingFlush = undefined;
      fn?.();
    };

    const relay = createOutgoingGestureRelay({
      createGestureId: () => "g-wheel",
      getInitialSpeed: () => 2.0,
      scheduleStepFlush(flush) {
        pendingFlush = flush;
        return () => {
          pendingFlush = undefined;
        };
      },
      send: async (message) => {
        sent.push(message);
        if (message.type === "gesture-relay-start") return { started: true, targetFrameId: 9 };
        return { ok: true };
      },
    });

    assert.equal(await relay.start(SAMPLE_KEYBIND), true);
    sent.length = 0;

    // 20 rapid wheel-up steps from 2.0x -> clamps at 5.0x (only 6 effective steps = 1 IPC)
    for (let i = 0; i < 20; i++) {
      assert.equal(relay.step(1), true);
    }
    assert.equal(sent.length, 0);
    runPendingFlush();
    assert.deepEqual(sent, [
      {
        type: "gesture-relay-step",
        targetFrameId: 9,
        gestureId: "g-wheel",
        direction: 1,
        steps: 6,
      },
    ]);

    // 10 more wheel-up steps while already clamped at 5.0x -> 0 IPCs!
    sent.length = 0;
    for (let i = 0; i < 10; i++) {
      assert.equal(relay.step(1), true);
    }
    assert.equal(pendingFlush, undefined);
    assert.equal(sent.length, 0);

    // Opposite steps within the same frame cancel out -> 0 IPCs!
    relay.step(-1);
    relay.step(1);
    runPendingFlush();
    assert.equal(sent.length, 0);

    // Step down 1 notch -> single step without `steps` field
    relay.step(-1);
    runPendingFlush();
    assert.deepEqual(sent, [
      { type: "gesture-relay-step", targetFrameId: 9, gestureId: "g-wheel", direction: -1 },
    ]);

    // Stop cancels any queued unflushed steps
    sent.length = 0;
    relay.step(-1);
    relay.stop();
    assert.equal(pendingFlush, undefined);
    assert.deepEqual(sent, [
      { type: "gesture-relay-stop", targetFrameId: 9, gestureId: "g-wheel" },
    ]);
  });
});

describe("lazy video-frame media observer cleanup", () => {
  test("removes both loadedmetadata and play capture listeners via AbortSignal once a video is detected", () => {
    const target = new EventTarget();
    const attached: Array<{
      type: string;
      options: AddEventListenerOptions | undefined;
      listener: (event: Event) => void;
    }> = [];
    let listenerInvocations = 0;
    const origAdd = target.addEventListener.bind(target);
    const instrumentedTarget = {
      addEventListener(
        type: string,
        listener: (event: Event) => void,
        options?: AddEventListenerOptions,
      ) {
        const wrapped = (event: Event) => {
          listenerInvocations += 1;
          listener(event);
        };
        attached.push({ type, options, listener: wrapped });
        origAdd(type, wrapped, options);
      },
    };

    let hasVideo = false;
    let detections = 0;
    observeLazyVideoFrameRegistration({
      target: instrumentedTarget,
      hasVideoElement: () => hasVideo,
      isVideoEventTarget: () => false,
      isAlreadyRegistered: () => false,
      onVideoDetected: () => {
        detections += 1;
      },
    });

    assert.equal(attached.length, 2);
    assert.deepEqual(
      attached.map((entry) => entry.type),
      ["loadedmetadata", "play"],
    );
    for (const entry of attached) {
      assert.equal(entry.options?.capture, true);
      assert.equal(entry.options?.passive, true);
      assert.ok(entry.options?.signal instanceof AbortSignal);
      assert.equal(entry.options.signal.aborted, false);
    }

    // Non-video media event leaves both listeners active without registering
    target.dispatchEvent(new Event("play"));
    assert.equal(listenerInvocations, 1);
    assert.equal(detections, 0);
    assert.equal(attached[0].options?.signal?.aborted, false);

    // Video detected on loadedmetadata -> triggers registration once and aborts BOTH listeners
    hasVideo = true;
    target.dispatchEvent(new Event("loadedmetadata"));
    assert.equal(listenerInvocations, 2);
    assert.equal(detections, 1);
    assert.equal(attached[0].options?.signal?.aborted, true);
    assert.equal(attached[1].options?.signal?.aborted, true);

    // Subsequent events on either type must NOT fire because native AbortSignal removed both listeners
    target.dispatchEvent(new Event("loadedmetadata"));
    target.dispatchEvent(new Event("play"));
    assert.equal(listenerInvocations, 2);
    assert.equal(detections, 1);
  });

  test("removes both capture listeners on context invalidation cleanup without registering", () => {
    const target = new EventTarget();
    let listenerInvocations = 0;
    let signal: AbortSignal | undefined;
    const origAdd = target.addEventListener.bind(target);
    const instrumentedTarget = {
      addEventListener(
        type: string,
        listener: (event: Event) => void,
        options?: AddEventListenerOptions,
      ) {
        signal = options?.signal;
        origAdd(
          type,
          (event) => {
            listenerInvocations += 1;
            listener(event);
          },
          options,
        );
      },
    };

    let detections = 0;
    const stop = observeLazyVideoFrameRegistration({
      target: instrumentedTarget,
      hasVideoElement: () => false,
      isVideoEventTarget: () => true,
      isAlreadyRegistered: () => false,
      onVideoDetected: () => {
        detections += 1;
      },
    });

    stop();
    assert.equal(signal?.aborted, true);

    target.dispatchEvent(new Event("loadedmetadata"));
    target.dispatchEvent(new Event("play"));
    assert.equal(listenerInvocations, 0);
    assert.equal(detections, 0);
  });

  test("registers immediately without attaching listeners when a video element already exists", () => {
    let addedListeners = 0;
    let detections = 0;
    observeLazyVideoFrameRegistration({
      target: {
        addEventListener() {
          addedListeners += 1;
        },
      },
      hasVideoElement: () => true,
      isVideoEventTarget: () => false,
      isAlreadyRegistered: () => false,
      onVideoDetected: () => {
        detections += 1;
      },
    });

    assert.equal(detections, 1);
    assert.equal(addedListeners, 0);
  });
});

describe("manifest permissions guardrail", () => {
  test("does not add any new manifest permissions beyond storage and activeTab", () => {
    const configSource = readFileSync(new URL("../wxt.config.ts", import.meta.url), "utf8");
    const match = configSource.match(/permissions:\s*\[([^\]]+)\]/);
    assert.ok(match, "expected permissions array in wxt.config.ts");
    const permissions = Array.from(match[1].matchAll(/"([^"]+)"/g), (entry) => entry[1]);
    assert.deepEqual(permissions, ["storage", "activeTab"]);
  });
});

describe("stateless cross-iframe toggle relay", () => {
  test("toggles single registered video frame ON then OFF in 1 targeted IPC with 0 broadcasts", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ tabId: number; message: BackgroundToFrameMessage; frameId?: number }> = [];
    let frame42Active = false;

    const deps = {
      state,
      sendToTab: async (tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ tabId, message, frameId });
        if (message.type === "frame-gesture-toggle" && frameId === 42) {
          frame42Active = !frame42Active;
          return { handled: true, active: frame42Active };
        }
        return undefined;
      },
    };

    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 1 }, frameId: 42 },
      deps,
    );

    const onResult = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-1" },
      { tab: { id: 1 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(onResult, { handled: true, active: true, targetFrameId: 42 });
    assert.deepEqual(sent, [
      {
        tabId: 1,
        message: { type: "frame-gesture-toggle", gestureId: "t-1" },
        frameId: 42,
      },
    ]);

    sent.length = 0;
    const offResult = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-2" },
      { tab: { id: 1 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(offResult, { handled: true, active: false, targetFrameId: 42 });
    assert.deepEqual(sent, [
      {
        tabId: 1,
        message: { type: "frame-gesture-toggle", gestureId: "t-2" },
        frameId: 42,
      },
    ]);
  });

  test("split-brain guard stops active frame B via onlyStopIfActive without toggling newer frame C ON", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];
    let frameBActive = true;
    let frameCActive = false;

    const deps = {
      state,
      sendToTab: async (_tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ message, frameId });
        if (message.type !== "frame-gesture-toggle") return undefined;
        if (frameId === 2) {
          if (frameBActive) {
            frameBActive = false;
            return { handled: true, active: false };
          }
          if (message.onlyStopIfActive) return { handled: false };
          frameBActive = true;
          return { handled: true, active: true };
        }
        if (frameId === 3) {
          if (frameCActive) {
            frameCActive = false;
            return { handled: true, active: false };
          }
          if (message.onlyStopIfActive) return { handled: false };
          frameCActive = true;
          return { handled: true, active: true };
        }
        return undefined;
      },
    };

    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 5 }, frameId: 2 },
      deps,
    );
    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 5 }, frameId: 3 },
      deps,
    );

    const res = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-guard" },
      { tab: { id: 5 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(res, { handled: true, active: false, targetFrameId: 2 });
    assert.equal(frameBActive, false);
    assert.equal(frameCActive, false);
    assert.deepEqual(sent, [
      {
        message: { type: "frame-gesture-toggle", gestureId: "t-guard", onlyStopIfActive: true },
        frameId: 3,
      },
      {
        message: { type: "frame-gesture-toggle", gestureId: "t-guard", onlyStopIfActive: true },
        frameId: 2,
      },
    ]);
  });

  test("falls through to next candidate when first returns handled:false and updates MRU", async () => {
    const state = createBackgroundRelayState();
    const sent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];

    const deps = {
      state,
      sendToTab: async (_tabId: number, message: BackgroundToFrameMessage, frameId?: number) => {
        sent.push({ message, frameId });
        if (message.type !== "frame-gesture-toggle") return undefined;
        if (message.onlyStopIfActive) return { handled: false };
        if (frameId === 9) return { handled: false };
        if (frameId === 4) return { handled: true, active: true };
        return undefined;
      },
    };

    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 6 }, frameId: 4 },
      deps,
    );
    await handleBackgroundMessage(
      { type: "video-frame-register" },
      { tab: { id: 6 }, frameId: 9 },
      deps,
    );

    const res = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-fallthrough" },
      { tab: { id: 6 }, frameId: TOP_FRAME_ID },
      deps,
    );
    assert.deepEqual(res, { handled: true, active: true, targetFrameId: 4 });
    assert.deepEqual(state.getVideoFrames(6), [4, 9]);
  });

  test("prunes dead frames, hydrates after SW restart, and falls back to cold probe", async () => {
    const prunedSnapshots: Array<Record<string, number[]>> = [];
    const hydratedState = createBackgroundRelayState();
    const hydratedSent: Array<{ message: BackgroundToFrameMessage; frameId?: number }> = [];

    const hydratedRes = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-hydrated" },
      { tab: { id: 7 }, frameId: TOP_FRAME_ID },
      {
        state: hydratedState,
        loadVideoFramesSnapshot: async () => ({ "7": [10, 99] }),
        onVideoFramesChanged: (snapshot) => prunedSnapshots.push(snapshot),
        sendToTab: async (_tabId, message, frameId) => {
          hydratedSent.push({ message, frameId });
          if (message.type !== "frame-gesture-toggle") return undefined;
          if (frameId === 99) return undefined;
          if (frameId === 10) {
            return message.onlyStopIfActive ? { handled: false } : { handled: true, active: true };
          }
          return undefined;
        },
      },
    );
    assert.deepEqual(hydratedRes, { handled: true, active: true, targetFrameId: 10 });
    assert.deepEqual(hydratedState.getVideoFrames(7), [10]);
    assert.deepEqual(prunedSnapshots.at(-1), { "7": [10] });
    assert.equal(
      hydratedSent.some((entry) => entry.message.type === "frame-gesture-probe"),
      false,
    );

    const coldState = createBackgroundRelayState();
    const coldRes = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-cold" },
      { tab: { id: 8 }, frameId: TOP_FRAME_ID },
      {
        state: coldState,
        loadVideoFramesSnapshot: async () => undefined,
        sendToTab: async (_tabId, message, frameId) => {
          if (message.type === "frame-gesture-probe") return { frameId: 22 };
          if (message.type === "frame-gesture-toggle" && frameId === 22) {
            return { handled: true, active: true };
          }
          return undefined;
        },
      },
    );
    assert.deepEqual(coldRes, { handled: true, active: true, targetFrameId: 22 });
    assert.deepEqual(coldState.getVideoFrames(8), [22]);

    const missingSender = await handleBackgroundMessage(
      { type: "gesture-relay-toggle", gestureId: "t-none" },
      {},
      { sendToTab: async () => undefined },
    );
    assert.deepEqual(missingSender, { handled: false });
  });

  test("OutgoingGestureRelay.toggle sends immediately with 0ms delay, guards concurrent calls, and stays idle", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    const deferred = createDeferred<unknown>();
    let delayScheduled = 0;

    const relay = createOutgoingGestureRelay({
      createGestureId: () => "t-imm",
      startDelayMs: 35,
      scheduleStartDelay() {
        delayScheduled += 1;
        return () => {};
      },
      send(message) {
        sent.push(message);
        return deferred.promise;
      },
    });

    const first = relay.toggle();
    assert.equal(delayScheduled, 0);
    assert.equal(relay.isActive(), false);
    assert.equal(relay.isPending(), false);
    assert.equal(relay.getHeldKeybind(), undefined);
    assert.deepEqual(sent, [{ type: "gesture-relay-toggle", gestureId: "t-imm" }]);

    assert.equal(await relay.toggle(), false);
    assert.equal(sent.length, 1);

    deferred.resolve({ handled: true, active: true, targetFrameId: 4 });
    assert.equal(await first, true);
    assert.equal(relay.isActive(), false);
    assert.equal(relay.isPending(), false);
  });

  test("FrameMessageHandler matches probe on active toggle and dispatches frame-gesture-toggle", () => {
    let disabled = false;
    let localGesture = false;
    let activeToggle = true;
    const toggleCalls: Array<{ readonly onlyStopIfActive: boolean }> = [];

    const handler = createFrameMessageHandler({
      isTopFrame: false,
      getFrameId: () => 5,
      isSiteDisabled: () => disabled,
      getTopSiteStatus: () => ({ hostname: "embed.example", disabled }),
      onTopSiteStatusUpdated: () => {},
      hasLocalGesture: () => localGesture,
      hasActiveToggle: () => activeToggle,
      hasResolvedVideo: () => false,
      startRemoteOverride: () => false,
      stepRemoteSpeed: () => {},
      stopRemoteOverride: () => {},
      toggleRemoteOverride(options) {
        toggleCalls.push(options);
        if (activeToggle) {
          activeToggle = false;
          return { handled: true, active: false };
        }
        if (options.onlyStopIfActive) return { handled: false };
        activeToggle = true;
        return { handled: true, active: true };
      },
    });

    assert.deepEqual(
      handler.handleMessage({ type: "frame-gesture-probe", originFrameId: 0, gestureId: "p-1" }),
      { handled: true, response: { frameId: 5 } },
    );

    assert.deepEqual(
      handler.handleMessage({
        type: "frame-gesture-toggle",
        gestureId: "t-1",
        onlyStopIfActive: true,
      }),
      { handled: true, response: { handled: true, active: false } },
    );

    assert.deepEqual(
      handler.handleMessage({
        type: "frame-gesture-toggle",
        gestureId: "t-2",
        onlyStopIfActive: true,
      }),
      { handled: true, response: { handled: false } },
    );

    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-toggle", gestureId: "t-3" }), {
      handled: true,
      response: { handled: true, active: true },
    });

    disabled = true;
    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-toggle", gestureId: "t-4" }), {
      handled: true,
      response: { handled: false },
    });
    disabled = false;

    localGesture = true;
    assert.deepEqual(handler.handleMessage({ type: "frame-gesture-toggle", gestureId: "t-5" }), {
      handled: true,
      response: { handled: false },
    });
    localGesture = false;

    assert.deepEqual(toggleCalls, [
      { onlyStopIfActive: true },
      { onlyStopIfActive: true },
      { onlyStopIfActive: false },
    ]);
  });
});
