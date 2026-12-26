import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createDisabledHostSet } from "../utils/disabled-hosts";
import {
  type BackgroundToFrameMessage,
  type BadgeActionApi,
  canRelayToOtherFrames,
  type ContentToBackgroundMessage,
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
  DISABLED_BADGE_BG_COLOR,
  DISABLED_BADGE_TEXT,
  DISABLED_BADGE_TEXT_COLOR,
  handleBackgroundMessage,
  isBackgroundToFrameMessage,
  isContentToBackgroundMessage,
  isFrameGestureProbeResponse,
  isFrameGestureStartResponse,
  isGestureRelayStartResponse,
  isSiteStatus,
  isSiteStatusQueryResponse,
  isTopFrame,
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
  ];

  const backgroundMessages: BackgroundToFrameMessage[] = [
    { type: "top-site-status-request" },
    { type: "site-status-updated", hostname: "example.com", disabled: false },
    { type: "frame-gesture-probe", originFrameId: 0, gestureId: "g-1" },
    { type: "frame-gesture-start", gestureId: "g-1" },
    { type: "frame-gesture-step", gestureId: "g-1", direction: -1 },
    { type: "frame-gesture-stop", gestureId: "g-1" },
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
