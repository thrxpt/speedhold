import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  type ContentToBackgroundMessage,
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
} from "../utils/frame-relay";
import {
  createGestureController,
  deriveGestureListenerState,
  type GestureController,
} from "../utils/gesture-controller";
import { createGestureListenerManager, type EventTargetLike } from "../utils/gesture-listeners";
import { parseKeybind } from "../utils/keybind";
import type { PlaybackOverrideStartOptions } from "../utils/playback-override";
import type { ActivationMode } from "../utils/settings-schema";

interface RegisteredListener {
  readonly type: string;
  readonly listener: EventListenerOrEventListenerObject;
  readonly capture: boolean;
  readonly passive: boolean | undefined;
}

function normalizeCapture(options?: boolean | EventListenerOptions): boolean {
  if (typeof options === "boolean") return options;
  return Boolean(options?.capture);
}

function normalizePassive(options?: boolean | AddEventListenerOptions): boolean | undefined {
  if (typeof options === "object" && options !== null && "passive" in options) {
    return options.passive;
  }
  return undefined;
}

class FakeEventTarget implements EventTargetLike {
  readonly listeners: RegisteredListener[] = [];

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    const capture = normalizeCapture(options);
    const exists = this.listeners.some(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (exists) return;
    this.listeners.push({
      type,
      listener,
      capture,
      passive: normalizePassive(options),
    });
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void {
    const capture = normalizeCapture(options);
    const index = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    assert.notEqual(
      index,
      -1,
      `Expected matching listener to exist when removing ${type} (capture=${capture})`,
    );
    this.listeners.splice(index, 1);
  }

  dispatch(type: string, event: unknown = {}): void {
    const snapshot = this.listeners.filter((entry) => entry.type === type);
    for (const entry of snapshot) {
      if (typeof entry.listener === "function") {
        entry.listener(event as Event);
      } else {
        entry.listener.handleEvent(event as Event);
      }
    }
  }

  types(): string[] {
    return this.listeners.map((entry) => entry.type).sort();
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createKeyEvent(
  code: string,
  options: Partial<{
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    repeat: boolean;
    isComposing: boolean;
    target: unknown;
  }> = {},
) {
  let defaultPrevented = false;
  let immediatePropagationStopped = false;
  return {
    code,
    ctrlKey: options.ctrlKey ?? false,
    altKey: options.altKey ?? false,
    shiftKey: options.shiftKey ?? false,
    metaKey: options.metaKey ?? false,
    repeat: options.repeat ?? false,
    isComposing: options.isComposing ?? false,
    target: options.target ?? null,
    preventDefault() {
      defaultPrevented = true;
    },
    stopImmediatePropagation() {
      immediatePropagationStopped = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    get immediatePropagationStopped() {
      return immediatePropagationStopped;
    },
  };
}

function createWheelEvent(deltaY: number, deltaMode = 0) {
  let defaultPrevented = false;
  let immediatePropagationStopped = false;
  return {
    deltaX: 0,
    deltaY,
    deltaMode,
    preventDefault() {
      defaultPrevented = true;
    },
    stopImmediatePropagation() {
      immediatePropagationStopped = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    get immediatePropagationStopped() {
      return immediatePropagationStopped;
    },
  };
}

interface HarnessOptions {
  activationMode?: ActivationMode;
  keybind?: string;
  playbackSpeed?: number;
  hasLocalVideo?: boolean;
  canStartOverride?: (options?: PlaybackOverrideStartOptions) => boolean;
  isTopFrame?: boolean;
  childFrameCount?: number;
  ownHostname?: string;
  initialDisabledHosts?: readonly string[];
  sendToBackground?: (message: ContentToBackgroundMessage) => Promise<unknown>;
}

function createControllerHarness(options: HarnessOptions = {}) {
  const win = new FakeEventTarget();
  const doc = new FakeEventTarget();
  let documentHidden = false;
  let hasLocalVideo = options.hasLocalVideo ?? true;
  let overrideRunning = false;
  const startCalls: Array<PlaybackOverrideStartOptions | undefined> = [];
  let stopCalls = 0;
  let syncCalls = 0;
  const speedDisplays: number[] = [];
  let localToggleStartedCalls = 0;

  const topFrame = options.isTopFrame ?? true;
  const siteStatus = createSiteStatusTracker({
    isTopFrame: topFrame,
    ownHostname: options.ownHostname ?? "example.com",
    initialDisabledHosts: options.initialDisabledHosts ?? [],
  });

  let gestureSequence = 0;
  const outgoingRelay = createOutgoingGestureRelay({
    send: options.sendToBackground ?? (() => Promise.resolve({ started: false, handled: false })),
    createGestureId: () => `g-${++gestureSequence}`,
  });

  const override = {
    start(startOptions?: PlaybackOverrideStartOptions) {
      startCalls.push(startOptions);
      if (overrideRunning) return false;
      const allowed = options.canStartOverride
        ? options.canStartOverride(startOptions)
        : hasLocalVideo;
      if (!allowed) return false;
      overrideRunning = true;
      return true;
    },
    stop() {
      stopCalls += 1;
      overrideRunning = false;
    },
    sync() {
      syncCalls += 1;
    },
  };

  let controller!: GestureController;

  const frameMessages = createFrameMessageHandler({
    isTopFrame: topFrame,
    getFrameId: () => (topFrame ? 0 : 2),
    isSiteDisabled: () => siteStatus.isDisabled(),
    getTopSiteStatus: () => siteStatus.getOwnSiteStatus(),
    onTopSiteStatusUpdated(status) {
      controller.setDisabled(siteStatus.applyTopSiteStatus(status));
    },
    hasLocalGesture: () => controller.hasLocalHold(),
    hasActiveToggle: () => controller.isToggled(),
    hasResolvedVideo: () => hasLocalVideo,
    startRemoteOverride(startOptions) {
      const holdDelayMs =
        startOptions?.elapsedMs !== undefined
          ? Math.max(0, 100 - startOptions.elapsedMs)
          : undefined;
      return controller.startRemoteHold(holdDelayMs !== undefined ? { holdDelayMs } : undefined);
    },
    stepRemoteSpeed(direction, steps) {
      controller.stepRemoteHold(direction, steps);
    },
    stopRemoteOverride() {
      controller.stopRemoteHold();
    },
    toggleRemoteOverride(toggleOptions) {
      return controller.toggleRemote(toggleOptions);
    },
  });

  const gestureListeners = createGestureListenerManager({
    win,
    doc,
    handlers: {
      onKeyDown: (event) => controller.onKeyDown(event),
      onWheel: (event) => controller.onWheel(event),
      onKeyUp: (event) => controller.onKeyUp(event),
      onPointerDown: (event) => controller.onPointerDown(event),
      onBlur: () => controller.onBlur(),
      onPageHide: () => controller.onPageHide(),
      onVisibilityChange: () => controller.onVisibilityChange(documentHidden),
    },
  });

  controller = createGestureController({
    initialConfig: {
      activationMode: options.activationMode ?? "hold",
      playbackSpeed: options.playbackSpeed ?? 2.0,
      keybind: parseKeybind(options.keybind ?? "KeyS"),
      disabled: siteStatus.isDisabled(),
    },
    override,
    relay: outgoingRelay,
    listeners: gestureListeners,
    canRelayToOtherFrames: () => !topFrame || (options.childFrameCount ?? 0) > 0,
    onSpeedDisplayChange: (speed) => speedDisplays.push(speed),
    onStopRemoteHold: () => frameMessages.clearRemoteGesture(),
    onLocalToggleStarted: () => {
      localToggleStartedCalls += 1;
    },
  });

  return {
    win,
    doc,
    controller,
    gestureListeners,
    outgoingRelay,
    frameMessages,
    startCalls,
    speedDisplays,
    getStopCalls: () => stopCalls,
    getSyncCalls: () => syncCalls,
    getLocalToggleStartedCalls: () => localToggleStartedCalls,
    isOverrideRunning: () => overrideRunning,
    setHasLocalVideo(value: boolean) {
      hasLocalVideo = value;
    },
    setDocumentHidden(value: boolean) {
      documentHidden = value;
    },
    setDisabledHosts(hosts: readonly string[]) {
      controller.setDisabled(siteStatus.applyDisabledHosts(hosts));
    },
    deliverRuntimeMessage(message: unknown) {
      return frameMessages.handleMessage(message);
    },
    invalidate() {
      controller.stopAll();
      gestureListeners.dispose();
    },
  };
}

describe("deriveGestureListenerState", () => {
  const keyS = parseKeybind("KeyS")!;
  const shiftLeft = parseKeybind("ShiftLeft")!;

  test("derives exact orthogonal listener flags for every state", () => {
    assert.deepEqual(deriveGestureListenerState(true, { kind: "toggled" }, { kind: "none" }), {
      enabled: false,
      wheelStep: false,
      keyRelease: false,
      pointerCancel: false,
      pageHide: false,
      visibilityHide: false,
    });

    assert.deepEqual(deriveGestureListenerState(false, { kind: "idle" }, { kind: "none" }), {
      enabled: true,
      wheelStep: false,
      keyRelease: false,
      pointerCancel: false,
      pageHide: false,
      visibilityHide: false,
    });

    assert.deepEqual(
      deriveGestureListenerState(
        false,
        { kind: "local-hold", keybind: keyS, gestureSpeed: null },
        { kind: "none" },
      ),
      {
        enabled: true,
        wheelStep: true,
        keyRelease: true,
        pointerCancel: false,
        pageHide: true,
        visibilityHide: true,
      },
    );

    assert.deepEqual(
      deriveGestureListenerState(
        false,
        { kind: "remote-hold", gestureSpeed: null },
        { kind: "none" },
      ),
      {
        enabled: true,
        wheelStep: false,
        keyRelease: false,
        pointerCancel: false,
        pageHide: true,
        visibilityHide: true,
      },
    );

    assert.deepEqual(deriveGestureListenerState(false, { kind: "toggled" }, { kind: "none" }), {
      enabled: true,
      wheelStep: false,
      keyRelease: false,
      pointerCancel: false,
      pageHide: true,
      visibilityHide: false,
    });

    assert.deepEqual(
      deriveGestureListenerState(
        false,
        { kind: "idle" },
        { kind: "modifier-tap", keybind: shiftLeft },
      ),
      {
        enabled: true,
        wheelStep: false,
        keyRelease: true,
        pointerCancel: true,
        pageHide: false,
        visibilityHide: true,
      },
    );

    assert.deepEqual(
      deriveGestureListenerState(
        false,
        { kind: "toggled" },
        { kind: "swallow-release", code: "KeyS" },
      ),
      {
        enabled: true,
        wheelStep: false,
        keyRelease: true,
        pointerCancel: false,
        pageHide: true,
        visibilityHide: true,
      },
    );
  });
});

describe("createGestureController (hold mode)", () => {
  test("local hold attaches active listeners, handles wheel and arrow stepping, and detaches on keyup", () => {
    const h = createControllerHarness({ activationMode: "hold", hasLocalVideo: true });

    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    const idleWheel = createWheelEvent(-120);
    h.win.dispatch("wheel", idleWheel);
    assert.equal(idleWheel.defaultPrevented, false);

    const down = createKeyEvent("KeyS");
    h.win.dispatch("keydown", down);
    assert.equal(down.defaultPrevented, true);
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.startCalls.at(-1), { session: "momentary" });
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pagehide", "wheel"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    const heldWheel = createWheelEvent(-120);
    h.win.dispatch("wheel", heldWheel);
    assert.equal(heldWheel.defaultPrevented, true);
    assert.equal(heldWheel.immediatePropagationStopped, true);
    assert.equal(h.controller.getEffectiveSpeed(), 2.5);

    const arrowDown = createKeyEvent("ArrowDown");
    h.win.dispatch("keydown", arrowDown);
    assert.equal(arrowDown.defaultPrevented, true);
    assert.equal(h.controller.getEffectiveSpeed(), 2.0);

    const up = createKeyEvent("KeyS");
    h.win.dispatch("keyup", up);
    assert.equal(up.defaultPrevented, true);
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("supports modifier-only (ShiftLeft) and combo (Ctrl+KeyS) keybinds", () => {
    const shiftH = createControllerHarness({
      activationMode: "hold",
      keybind: "ShiftLeft",
      hasLocalVideo: true,
    });
    shiftH.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    assert.equal(shiftH.isOverrideRunning(), true);
    assert.equal(shiftH.gestureListeners.isWheelStepAttached(), true);
    assert.equal(shiftH.gestureListeners.isKeyReleaseAttached(), true);

    shiftH.win.dispatch("keyup", createKeyEvent("ShiftLeft", { shiftKey: false }));
    assert.equal(shiftH.isOverrideRunning(), false);
    assert.equal(shiftH.gestureListeners.isWheelStepAttached(), false);

    const comboH = createControllerHarness({
      activationMode: "hold",
      keybind: "Ctrl+KeyS",
      hasLocalVideo: true,
    });
    comboH.win.dispatch("keydown", createKeyEvent("ControlLeft", { ctrlKey: true }));
    assert.equal(comboH.isOverrideRunning(), false);

    comboH.win.dispatch("keydown", createKeyEvent("KeyS", { ctrlKey: true }));
    assert.equal(comboH.isOverrideRunning(), true);
    assert.equal(comboH.gestureListeners.isWheelStepAttached(), true);

    comboH.win.dispatch("keyup", createKeyEvent("ControlLeft", { ctrlKey: false }));
    assert.equal(comboH.isOverrideRunning(), false);
    assert.equal(comboH.gestureListeners.isWheelStepAttached(), false);
  });

  test("outgoing relay attaches while pending and active, handles wheel, and detaches on keyup", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    const relayResponse = createDeferred<unknown>();
    const h = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground(message) {
        sent.push(message);
        if (message.type === "gesture-relay-start") return relayResponse.promise;
        return Promise.resolve({ ok: true });
      },
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pagehide", "wheel"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    relayResponse.resolve({ started: true, targetFrameId: 2 });
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(h.outgoingRelay.isActive(), true);
    assert.equal(h.gestureListeners.isWheelStepAttached(), true);

    const wheel = createWheelEvent(-120);
    h.win.dispatch("wheel", wheel);
    assert.equal(wheel.defaultPrevented, true);
    assert.equal(
      sent.some((m) => m.type === "gesture-relay-step"),
      true,
    );

    const up = createKeyEvent("KeyS");
    h.win.dispatch("keyup", up);
    assert.equal(up.defaultPrevented, true);
    assert.equal(h.outgoingRelay.isActive(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("outgoing relay failure detaches active listeners immediately", async () => {
    const relayResponse = createDeferred<unknown>();
    const h = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 2,
      sendToBackground: () => relayResponse.promise,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.gestureListeners.isWheelStepAttached(), true);

    relayResponse.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(h.outgoingRelay.isPending(), false);
    assert.equal(h.controller.getModeState().kind, "idle");
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("quick keyup during pending relay detaches immediately and stale resolve does not break a new hold", async () => {
    const firstRelay = createDeferred<unknown>();
    const secondRelay = createDeferred<unknown>();
    let startCall = 0;

    const h = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground(message) {
        if (message.type === "gesture-relay-start") {
          startCall += 1;
          return startCall === 1 ? firstRelay.promise : secondRelay.promise;
        }
        return Promise.resolve({ ok: true });
      },
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    h.win.dispatch("keyup", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.gestureListeners.isWheelStepAttached(), true);

    firstRelay.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.controller.getModeState().kind, "outgoing-hold");
    assert.equal(h.gestureListeners.isWheelStepAttached(), true);

    secondRelay.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.controller.getModeState().kind, "idle");
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("remote hold attaches pagehide and visibilitychange and cleans up on hidden, pagehide, and stop", () => {
    const h = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: true,
      isTopFrame: false,
    });

    const startRes = h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-1" });
    assert.deepEqual(startRes, { handled: true, response: { started: true } });
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    h.setDocumentHidden(false);
    h.doc.dispatch("visibilitychange");
    assert.equal(h.isOverrideRunning(), true);

    h.setDocumentHidden(true);
    h.doc.dispatch("visibilitychange");
    assert.equal(h.isOverrideRunning(), false);
    assert.equal(h.frameMessages.hasActiveRemoteGesture(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-2" });
    assert.equal(h.isOverrideRunning(), true);
    h.win.dispatch("pagehide");
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-3" });
    h.deliverRuntimeMessage({ type: "frame-gesture-stop", gestureId: "r-3" });
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("blur stops local hold, site disable detaches all listeners, and invalidation disposes permanently", async () => {
    const h = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: true,
      ownHostname: "example.com",
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), true);
    h.win.dispatch("blur");
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    h.setDisabledHosts(["example.com"]);
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), []);
    assert.deepEqual(h.doc.types(), []);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), false);

    h.setDisabledHosts([]);
    assert.deepEqual(h.win.types(), ["keydown"]);
    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), true);

    const relayResponse = createDeferred<unknown>();
    const relayH = createControllerHarness({
      activationMode: "hold",
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground: () => relayResponse.promise,
    });
    relayH.win.dispatch("keydown", createKeyEvent("KeyS"));
    relayH.invalidate();
    assert.deepEqual(relayH.win.types(), []);
    assert.deepEqual(relayH.doc.types(), []);

    relayResponse.resolve({ started: true, targetFrameId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(relayH.win.types(), []);
    assert.deepEqual(relayH.doc.types(), []);
  });
});

describe("createGestureController (toggle mode)", () => {
  test("non-modifier key toggles ON and OFF, swallows repeat and release, and uses zero wheel listeners", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
    });

    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    const downOn = createKeyEvent("KeyS");
    h.win.dispatch("keydown", downOn);
    assert.equal(downOn.defaultPrevented, true);
    assert.equal(downOn.immediatePropagationStopped, true);
    assert.equal(h.isOverrideRunning(), true);
    assert.equal(h.controller.isToggled(), true);
    assert.deepEqual(h.startCalls.at(-1), { session: "latched" });
    assert.equal(h.getLocalToggleStartedCalls(), 1);
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pagehide"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    const repeatOn = createKeyEvent("KeyS", { repeat: true });
    h.win.dispatch("keydown", repeatOn);
    assert.equal(repeatOn.defaultPrevented, true);
    assert.equal(repeatOn.immediatePropagationStopped, true);
    assert.equal(h.controller.isToggled(), true);

    const upOn = createKeyEvent("KeyS");
    h.win.dispatch("keyup", upOn);
    assert.equal(upOn.defaultPrevented, true);
    assert.equal(upOn.immediatePropagationStopped, true);
    assert.equal(h.controller.isToggled(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), []);

    const wheel = createWheelEvent(-120);
    h.win.dispatch("wheel", wheel);
    assert.equal(wheel.defaultPrevented, false);

    const arrowUp = createKeyEvent("ArrowUp");
    h.win.dispatch("keydown", arrowUp);
    assert.equal(arrowUp.defaultPrevented, false);
    assert.equal(h.controller.getEffectiveSpeed(), 2.0);

    const downOff = createKeyEvent("KeyS");
    h.win.dispatch("keydown", downOff);
    assert.equal(downOff.defaultPrevented, true);
    assert.equal(h.isOverrideRunning(), false);
    assert.equal(h.controller.isToggled(), false);

    const upOff = createKeyEvent("KeyS");
    h.win.dispatch("keyup", upOff);
    assert.equal(upOff.defaultPrevented, true);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("ignores editable targets on both toggle ON and toggle OFF", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
    });
    const inputTarget = { tagName: "INPUT" };

    const editableOn = createKeyEvent("KeyS", { target: inputTarget });
    h.win.dispatch("keydown", editableOn);
    assert.equal(editableOn.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    h.win.dispatch("keyup", createKeyEvent("KeyS"));
    assert.equal(h.controller.isToggled(), true);

    const editableOff = createKeyEvent("KeyS", { target: inputTarget });
    h.win.dispatch("keydown", editableOff);
    assert.equal(editableOff.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), true);
  });

  test("blur and visibilitychange preserve active toggle while clearing stuck pending key states", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.controller.isToggled(), true);
    assert.equal(h.controller.getPendingKeyState().kind, "swallow-release");

    h.win.dispatch("blur");
    assert.equal(h.controller.isToggled(), true);
    assert.equal(h.isOverrideRunning(), true);
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), []);

    h.setDocumentHidden(true);
    h.controller.onVisibilityChange(true);
    assert.equal(h.controller.isToggled(), true);
    assert.equal(h.isOverrideRunning(), true);

    const modH = createControllerHarness({
      activationMode: "toggle",
      keybind: "ShiftLeft",
      hasLocalVideo: true,
    });
    modH.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    modH.win.dispatch("keyup", createKeyEvent("ShiftLeft"));
    assert.equal(modH.controller.isToggled(), true);

    modH.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    assert.equal(modH.controller.getPendingKeyState().kind, "modifier-tap");

    modH.setDocumentHidden(true);
    modH.doc.dispatch("visibilitychange");
    assert.equal(modH.controller.isToggled(), true);
    assert.equal(modH.controller.getPendingKeyState().kind, "none");
    assert.deepEqual(modH.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(modH.doc.types(), []);
  });

  test("pagehide stops toggle and keeps keydown attached for bfcache", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    h.win.dispatch("keyup", createKeyEvent("KeyS"));
    assert.equal(h.controller.isToggled(), true);

    h.win.dispatch("pagehide");
    assert.equal(h.controller.isToggled(), false);
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("combo Ctrl+KeyS ignores bare Ctrl, Ctrl+C, and bare S", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "Ctrl+KeyS",
      hasLocalVideo: true,
    });

    const bareCtrl = createKeyEvent("ControlLeft", { ctrlKey: true });
    h.win.dispatch("keydown", bareCtrl);
    assert.equal(bareCtrl.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);

    const ctrlC = createKeyEvent("KeyC", { ctrlKey: true });
    h.win.dispatch("keydown", ctrlC);
    assert.equal(ctrlC.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);

    const bareS = createKeyEvent("KeyS");
    h.win.dispatch("keydown", bareS);
    assert.equal(bareS.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);

    const ctrlS = createKeyEvent("KeyS", { ctrlKey: true });
    h.win.dispatch("keydown", ctrlS);
    assert.equal(ctrlS.defaultPrevented, true);
    assert.equal(h.controller.isToggled(), true);

    const upCtrl = createKeyEvent("ControlLeft");
    h.win.dispatch("keyup", upCtrl);
    assert.equal(upCtrl.defaultPrevented, false);
    assert.equal(h.controller.getPendingKeyState().kind, "swallow-release");

    const upS = createKeyEvent("KeyS");
    h.win.dispatch("keyup", upS);
    assert.equal(upS.defaultPrevented, true);
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
  });

  test("standalone modifier ShiftLeft cancels on Shift+A, Shift+Click, and blur, and toggles on clean tap", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "ShiftLeft",
      hasLocalVideo: true,
    });

    const downForChord = createKeyEvent("ShiftLeft", { shiftKey: true });
    h.win.dispatch("keydown", downForChord);
    assert.equal(downForChord.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pointerdown"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    const chordKey = createKeyEvent("KeyA", { shiftKey: true });
    h.win.dispatch("keydown", chordKey);
    assert.equal(chordKey.defaultPrevented, false);
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    assert.deepEqual(h.win.types(), ["keydown"]);

    h.win.dispatch("keyup", createKeyEvent("ShiftLeft"));
    assert.equal(h.controller.isToggled(), false);

    h.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    assert.equal(h.gestureListeners.isPointerCancelAttached(), true);
    h.win.dispatch("pointerdown");
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    assert.equal(h.gestureListeners.isPointerCancelAttached(), false);
    h.win.dispatch("keyup", createKeyEvent("ShiftLeft"));
    assert.equal(h.controller.isToggled(), false);

    h.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    h.win.dispatch("blur");
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    h.win.dispatch("keyup", createKeyEvent("ShiftLeft"));
    assert.equal(h.controller.isToggled(), false);

    h.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    h.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true, repeat: true }));
    assert.equal(h.controller.getPendingKeyState().kind, "modifier-tap");

    const upTap = createKeyEvent("ShiftLeft");
    h.win.dispatch("keyup", upTap);
    assert.equal(upTap.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), []);

    h.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    h.win.dispatch("keyup", createKeyEvent("ShiftLeft"));
    assert.equal(h.controller.isToggled(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
  });

  test("rejects ghost toggle when override.start returns false and falls through to relay.toggle", async () => {
    const sent: ContentToBackgroundMessage[] = [];
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      canStartOverride: () => false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground: async (message) => {
        sent.push(message);
        return { handled: true, active: true, targetFrameId: 2 };
      },
    });

    const down = createKeyEvent("KeyS");
    h.win.dispatch("keydown", down);
    assert.equal(down.defaultPrevented, false);
    assert.equal(h.controller.isToggled(), false);
    assert.equal(h.controller.getPendingKeyState().kind, "none");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.type, "gesture-relay-toggle");
    assert.deepEqual(h.win.types(), ["keydown"]);
  });

  test("hot-reloads speed, activationMode, keybind, and disabled state cleanly", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      playbackSpeed: 2.0,
      hasLocalVideo: true,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    h.win.dispatch("keyup", createKeyEvent("KeyS"));
    assert.equal(h.controller.isToggled(), true);

    h.controller.setPlaybackSpeed(3.0);
    assert.equal(h.controller.getEffectiveSpeed(), 3.0);
    assert.equal(h.speedDisplays.at(-1), 3.0);
    assert.equal(h.getSyncCalls(), 1);
    assert.equal(h.controller.isToggled(), true);

    h.controller.setKeybind(parseKeybind("KeyK"));
    assert.equal(h.controller.isToggled(), false);
    assert.equal(h.isOverrideRunning(), false);

    h.win.dispatch("keydown", createKeyEvent("KeyK"));
    h.win.dispatch("keyup", createKeyEvent("KeyK"));
    assert.equal(h.controller.isToggled(), true);

    h.controller.setActivationMode("hold");
    assert.equal(h.controller.isToggled(), false);
    assert.equal(h.isOverrideRunning(), false);

    h.controller.setActivationMode("toggle");
    h.win.dispatch("keydown", createKeyEvent("KeyK"));
    h.win.dispatch("keyup", createKeyEvent("KeyK"));
    assert.equal(h.controller.isToggled(), true);

    h.controller.setDisabled(true);
    assert.equal(h.controller.isToggled(), false);
    assert.deepEqual(h.win.types(), []);

    h.controller.setDisabled(false);
    assert.deepEqual(h.win.types(), ["keydown"]);
  });

  test("cross-iframe toggleRemote honors onlyStopIfActive, disabled, and active hold states", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
      isTopFrame: false,
    });

    assert.deepEqual(
      h.deliverRuntimeMessage({
        type: "frame-gesture-toggle",
        gestureId: "rt-1",
        onlyStopIfActive: true,
      }),
      { handled: true, response: { handled: false } },
    );
    assert.equal(h.controller.isToggled(), false);

    assert.deepEqual(
      h.deliverRuntimeMessage({
        type: "frame-gesture-toggle",
        gestureId: "rt-2",
      }),
      { handled: true, response: { handled: true, active: true } },
    );
    assert.equal(h.controller.isToggled(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);

    assert.deepEqual(
      h.deliverRuntimeMessage({
        type: "frame-gesture-probe",
        originFrameId: 0,
        gestureId: "rt-probe",
      }),
      { handled: true, response: { frameId: 2 } },
    );

    assert.deepEqual(
      h.deliverRuntimeMessage({
        type: "frame-gesture-toggle",
        gestureId: "rt-3",
        onlyStopIfActive: true,
      }),
      { handled: true, response: { handled: true, active: false } },
    );
    assert.equal(h.controller.isToggled(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);

    h.controller.setActivationMode("hold");
    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.controller.hasLocalHold(), true);
    assert.deepEqual(
      h.deliverRuntimeMessage({
        type: "frame-gesture-toggle",
        gestureId: "rt-4",
      }),
      { handled: true, response: { handled: false } },
    );
  });

  test("startRemoteHold stops a stale toggled override and clears pending key state", () => {
    const h = createControllerHarness({
      activationMode: "toggle",
      keybind: "KeyS",
      hasLocalVideo: true,
      isTopFrame: false,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.controller.isToggled(), true);
    assert.deepEqual(h.controller.getPendingKeyState(), { kind: "swallow-release", code: "KeyS" });
    assert.equal(h.getStopCalls(), 0);
    const startCountBefore = h.startCalls.length;

    assert.equal(h.controller.startRemoteHold({ holdDelayMs: 40 }), true);
    assert.equal(h.getStopCalls(), 1);
    assert.equal(h.controller.isToggled(), false);
    assert.deepEqual(h.controller.getModeState(), { kind: "remote-hold", gestureSpeed: null });
    assert.deepEqual(h.controller.getPendingKeyState(), { kind: "none" });
    assert.equal(h.startCalls.length, startCountBefore + 1);
    assert.deepEqual(h.startCalls.at(-1), { session: "momentary", holdDelayMs: 40 });
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);
  });
});
