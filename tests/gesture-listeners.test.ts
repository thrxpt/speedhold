import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createFrameMessageHandler,
  createOutgoingGestureRelay,
  createSiteStatusTracker,
} from "../utils/frame-relay";
import {
  createGestureListenerManager,
  type EventTargetLike,
  type GestureListenerHandlers,
} from "../utils/gesture-listeners";
import {
  isKeybindKey,
  isKeybindRelease,
  type Keybind,
  matchesKeybind,
  parseKeybind,
} from "../utils/keybind";
import { createWheelStepper, getKeyStepDirection, stepSpeed } from "../utils/speed-step";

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
  addCount = 0;
  removeCount = 0;

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    this.addCount++;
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
    this.removeCount++;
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

  find(type: string): RegisteredListener | undefined {
    return this.listeners.find((entry) => entry.type === type);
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
  modifiers: Partial<{
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    repeat: boolean;
    isComposing: boolean;
  }> = {},
) {
  let defaultPrevented = false;
  let immediatePropagationStopped = false;
  return {
    code,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    metaKey: modifiers.metaKey ?? false,
    repeat: modifiers.repeat ?? false,
    isComposing: modifiers.isComposing ?? false,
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

function createNoopHandlers(): GestureListenerHandlers {
  return {
    onKeyDown() {},
    onWheel() {},
    onKeyUp() {},
    onBlur() {},
    onPageHide() {},
    onVisibilityChange() {},
  };
}

describe("createGestureListenerManager", () => {
  test("attaches only capture keydown when idle and enabled (zero passive:false wheel listeners)", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({ enabled: true, localOrOutgoingActive: false, remoteActive: false });

    assert.deepEqual(win.types(), ["keydown"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(win.find("keydown")?.capture, true);
    assert.equal(manager.isKeyDownAttached(), true);
    assert.equal(manager.isLocalOrOutgoingAttached(), false);
    assert.equal(manager.isLifecycleAttached(), false);
  });

  test("attaches zero listeners when site is disabled", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({ enabled: false, localOrOutgoingActive: false, remoteActive: false });
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);

    // Even if active flags are accidentally true while disabled, nothing attaches.
    manager.sync({ enabled: false, localOrOutgoingActive: true, remoteActive: true });
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isKeyDownAttached(), false);
    assert.equal(manager.isLocalOrOutgoingAttached(), false);
    assert.equal(manager.isLifecycleAttached(), false);
  });

  test("attaches active-gesture listeners with exact options only during local/outgoing gesture", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({ enabled: true, localOrOutgoingActive: false, remoteActive: false });
    assert.equal(win.addCount, 1);

    manager.sync({ enabled: true, localOrOutgoingActive: true, remoteActive: false });
    assert.deepEqual(win.types(), ["blur", "keydown", "keyup", "pagehide", "wheel"]);
    assert.deepEqual(doc.types(), ["visibilitychange"]);

    const wheel = win.find("wheel");
    assert.equal(wheel?.capture, true);
    assert.equal(wheel?.passive, false);
    assert.equal(win.find("keyup")?.capture, true);
    assert.equal(win.find("blur")?.capture, false);
    assert.equal(win.find("pagehide")?.capture, false);
    assert.equal(doc.find("visibilitychange")?.capture, false);
    assert.equal(manager.isLocalOrOutgoingAttached(), true);
    assert.equal(manager.isLifecycleAttached(), true);

    // Repeated sync with same state is a strict no-op.
    const addsBefore = win.addCount + doc.addCount;
    manager.sync({ enabled: true, localOrOutgoingActive: true, remoteActive: false });
    assert.equal(win.addCount + doc.addCount, addsBefore);

    // Stopping detaches all active listeners, leaving only keydown.
    manager.sync({ enabled: true, localOrOutgoingActive: false, remoteActive: false });
    assert.deepEqual(win.types(), ["keydown"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isLocalOrOutgoingAttached(), false);
    assert.equal(manager.isLifecycleAttached(), false);
  });

  test("attaches only pagehide and visibilitychange during a remote gesture", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({ enabled: true, localOrOutgoingActive: false, remoteActive: true });

    assert.deepEqual(win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(doc.types(), ["visibilitychange"]);
    assert.equal(manager.isLocalOrOutgoingAttached(), false);
    assert.equal(manager.isLifecycleAttached(), true);

    manager.sync({ enabled: true, localOrOutgoingActive: false, remoteActive: false });
    assert.deepEqual(win.types(), ["keydown"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isLifecycleAttached(), false);
  });

  test("dispose detaches every attached listener and ignores subsequent sync calls", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({ enabled: true, localOrOutgoingActive: true, remoteActive: false });
    assert.equal(win.listeners.length, 5);
    assert.equal(doc.listeners.length, 1);

    manager.dispose();
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isKeyDownAttached(), false);
    assert.equal(manager.isLocalOrOutgoingAttached(), false);
    assert.equal(manager.isLifecycleAttached(), false);

    // Idempotent dispose and ignored late sync (e.g., async relay promise settling after invalidation).
    manager.dispose();
    manager.sync({ enabled: true, localOrOutgoingActive: true, remoteActive: true });
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
  });
});

describe("lazy gesture listener lifecycle integration", () => {
  function createContentHarness(options: {
    keybind?: string;
    hasLocalVideo?: boolean;
    isTopFrame?: boolean;
    childFrameCount?: number;
    ownHostname?: string;
    initialDisabledHosts?: readonly string[];
    sendToBackground?: (message: unknown) => Promise<unknown>;
  }) {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    let documentHidden = false;
    let hasLocalVideo = options.hasLocalVideo ?? true;
    let activeKeybind = parseKeybind(options.keybind ?? "KeyS");
    let localHeldKeybind: Keybind | undefined;
    let baseSpeed = 2.0;
    let gestureSpeed: number | null = null;
    let overrideRunning = false;
    let overrideStartCalls = 0;
    let overrideStopCalls = 0;

    const getEffectiveSpeed = () => gestureSpeed ?? baseSpeed;
    const wheelStepper = createWheelStepper();
    const siteStatus = createSiteStatusTracker({
      isTopFrame: options.isTopFrame ?? true,
      ownHostname: options.ownHostname ?? "example.com",
      initialDisabledHosts: options.initialDisabledHosts ?? [],
    });
    let gestureSequence = 0;
    const outgoingRelay = createOutgoingGestureRelay({
      send: options.sendToBackground ?? (() => Promise.resolve({ started: false })),
      createGestureId: () => `g-${++gestureSequence}`,
    });

    const override = {
      start() {
        overrideStartCalls++;
        if (overrideRunning || !hasLocalVideo) return false;
        overrideRunning = true;
        return true;
      },
      stop() {
        overrideStopCalls++;
        overrideRunning = false;
      },
    };

    const consumeShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const frameMessages = createFrameMessageHandler({
      isTopFrame: options.isTopFrame ?? true,
      getFrameId: () => ((options.isTopFrame ?? true) ? 0 : 2),
      isSiteDisabled: () => siteStatus.isDisabled(),
      getTopSiteStatus: () => siteStatus.getOwnSiteStatus(),
      onTopSiteStatusUpdated(status) {
        if (siteStatus.applyTopSiteStatus(status)) stopGesture();
      },
      hasLocalGesture: () => localHeldKeybind !== undefined,
      hasResolvedVideo: () => hasLocalVideo,
      startRemoteOverride() {
        gestureSpeed = null;
        return override.start();
      },
      stepRemoteSpeed(direction) {
        gestureSpeed = stepSpeed(getEffectiveSpeed(), direction);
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

    const gestureListeners = createGestureListenerManager({
      win,
      doc,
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
          ) {
            return;
          }

          stopRemoteGesture();
          if (override.start()) {
            localHeldKeybind = activeKeybind;
            syncGestureListeners();
            consumeShortcut(event);
            return;
          }

          const topFrame = options.isTopFrame ?? true;
          if (!topFrame || (options.childFrameCount ?? 0) > 0) {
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
          if (documentHidden) stopGesture();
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

    return {
      win,
      doc,
      gestureListeners,
      outgoingRelay,
      frameMessages,
      getEffectiveSpeed,
      isOverrideRunning: () => overrideRunning,
      getOverrideCounts: () => ({ start: overrideStartCalls, stop: overrideStopCalls }),
      setHasLocalVideo(value: boolean) {
        hasLocalVideo = value;
      },
      setDocumentHidden(value: boolean) {
        documentHidden = value;
      },
      setDisabledHosts(hosts: readonly string[]) {
        const disabled = siteStatus.applyDisabledHosts(hosts);
        if (disabled) stopGesture();
        else syncGestureListeners();
      },
      deliverRuntimeMessage(message: unknown) {
        const result = frameMessages.handleMessage(message);
        syncGestureListeners();
        return result;
      },
      invalidate() {
        stopGesture();
        gestureListeners.dispose();
      },
    };
  }

  test("local hold attaches active listeners, handles wheel & arrow stepping, and detaches on keyup", () => {
    const h = createContentHarness({ hasLocalVideo: true });

    // Idle: only keydown attached, no wheel listener.
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    // Wheel while idle is NOT intercepted.
    const idleWheel = createWheelEvent(-120);
    h.win.dispatch("wheel", idleWheel);
    assert.equal(idleWheel.defaultPrevented, false);

    // Start local hold.
    const down = createKeyEvent("KeyS");
    h.win.dispatch("keydown", down);
    assert.equal(down.defaultPrevented, true);
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pagehide", "wheel"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    // Wheel while held IS intercepted and steps speed.
    const heldWheel = createWheelEvent(-120);
    h.win.dispatch("wheel", heldWheel);
    assert.equal(heldWheel.defaultPrevented, true);
    assert.equal(heldWheel.immediatePropagationStopped, true);
    assert.equal(h.getEffectiveSpeed(), 2.5);

    // ArrowDown steps speed back down.
    const arrowDown = createKeyEvent("ArrowDown");
    h.win.dispatch("keydown", arrowDown);
    assert.equal(arrowDown.defaultPrevented, true);
    assert.equal(h.getEffectiveSpeed(), 2.0);

    // Keyup stops gesture and detaches all active listeners.
    const up = createKeyEvent("KeyS");
    h.win.dispatch("keyup", up);
    assert.equal(up.defaultPrevented, true);
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("supports modifier-only (ShiftLeft) and combo (Ctrl+KeyS) keybinds", () => {
    // Modifier-only
    const shiftHarness = createContentHarness({ keybind: "ShiftLeft", hasLocalVideo: true });
    shiftHarness.win.dispatch("keydown", createKeyEvent("ShiftLeft", { shiftKey: true }));
    assert.equal(shiftHarness.isOverrideRunning(), true);
    assert.equal(shiftHarness.gestureListeners.isLocalOrOutgoingAttached(), true);

    shiftHarness.win.dispatch("keyup", createKeyEvent("ShiftLeft", { shiftKey: false }));
    assert.equal(shiftHarness.isOverrideRunning(), false);
    assert.equal(shiftHarness.gestureListeners.isLocalOrOutgoingAttached(), false);

    // Combo keybind
    const comboHarness = createContentHarness({ keybind: "Ctrl+KeyS", hasLocalVideo: true });
    comboHarness.win.dispatch("keydown", createKeyEvent("ControlLeft", { ctrlKey: true }));
    assert.equal(comboHarness.isOverrideRunning(), false);
    assert.equal(comboHarness.gestureListeners.isLocalOrOutgoingAttached(), false);

    comboHarness.win.dispatch("keydown", createKeyEvent("KeyS", { ctrlKey: true }));
    assert.equal(comboHarness.isOverrideRunning(), true);
    assert.equal(comboHarness.gestureListeners.isLocalOrOutgoingAttached(), true);

    // Releasing modifier ends combo hold and detaches listeners.
    comboHarness.win.dispatch("keyup", createKeyEvent("ControlLeft", { ctrlKey: false }));
    assert.equal(comboHarness.isOverrideRunning(), false);
    assert.equal(comboHarness.gestureListeners.isLocalOrOutgoingAttached(), false);
  });

  test("outgoing relay success attaches while pending/active, handles wheel, and detaches on keyup", async () => {
    const sent: unknown[] = [];
    const relayResponse = createDeferred<unknown>();
    const h = createContentHarness({
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground(message) {
        sent.push(message);
        if ((message as { type: string }).type === "gesture-relay-start") {
          return relayResponse.promise;
        }
        return Promise.resolve({ ok: true });
      },
    });

    assert.deepEqual(h.win.types(), ["keydown"]);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    // Active listeners are attached immediately while pending.
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.deepEqual(h.win.types(), ["blur", "keydown", "keyup", "pagehide", "wheel"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    // Relay succeeds.
    relayResponse.resolve({ started: true, targetFrameId: 2 });
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(h.outgoingRelay.isActive(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);

    // Wheel prevents default and relays step.
    const wheel = createWheelEvent(-120);
    h.win.dispatch("wheel", wheel);
    assert.equal(wheel.defaultPrevented, true);
    assert.equal(
      sent.some((m) => (m as { type: string }).type === "gesture-relay-step"),
      true,
    );

    // Keyup stops relay and detaches active listeners.
    const up = createKeyEvent("KeyS");
    h.win.dispatch("keyup", up);
    assert.equal(up.defaultPrevented, true);
    assert.equal(h.outgoingRelay.isActive(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("outgoing relay failure (no video in any iframe) detaches active listeners immediately", async () => {
    const relayResponse = createDeferred<unknown>();
    const h = createContentHarness({
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 2,
      sendToBackground: () => relayResponse.promise,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);
    assert.equal(h.gestureListeners.isLifecycleAttached(), true);

    relayResponse.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(h.outgoingRelay.isPending(), false);
    assert.equal(h.outgoingRelay.isActive(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("quick keyup during pending relay detaches immediately and stale resolve does not break a new hold", async () => {
    const firstRelay = createDeferred<unknown>();
    const secondRelay = createDeferred<unknown>();
    let startCall = 0;

    const h = createContentHarness({
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground(message) {
        if ((message as { type: string }).type === "gesture-relay-start") {
          startCall++;
          return startCall === 1 ? firstRelay.promise : secondRelay.promise;
        }
        return Promise.resolve({ ok: true });
      },
    });

    // Quick tap: keydown then immediate keyup before relay resolves.
    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);

    h.win.dispatch("keyup", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    // Start a second hold BEFORE the first relay settles.
    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);

    // First stale relay resolves to false — must NOT detach the second hold's listeners!
    firstRelay.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(h.outgoingRelay.isPending(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);

    // Now second relay resolves to false — detaches cleanly.
    secondRelay.resolve({ started: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("remote gesture attaches pagehide/visibilitychange and cleans up on pagehide, visibilitychange, and stop", () => {
    const h = createContentHarness({ hasLocalVideo: true, isTopFrame: false });

    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    // Remote gesture starts.
    const startRes = h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-1" });
    assert.deepEqual(startRes, { handled: true, response: { started: true } });
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(h.doc.types(), ["visibilitychange"]);

    // visibilitychange when NOT hidden does not stop gesture.
    h.setDocumentHidden(false);
    h.doc.dispatch("visibilitychange");
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);

    // visibilitychange when hidden stops gesture and detaches lifecycle listeners.
    h.setDocumentHidden(true);
    h.doc.dispatch("visibilitychange");
    assert.equal(h.isOverrideRunning(), false);
    assert.equal(h.frameMessages.hasActiveRemoteGesture(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    // Second remote gesture stopped by pagehide.
    h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-2" });
    assert.equal(h.isOverrideRunning(), true);
    assert.deepEqual(h.win.types(), ["keydown", "pagehide"]);

    h.win.dispatch("pagehide");
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    // Third remote gesture stopped by frame-gesture-stop.
    h.deliverRuntimeMessage({ type: "frame-gesture-start", gestureId: "r-3" });
    assert.equal(h.isOverrideRunning(), true);
    h.deliverRuntimeMessage({ type: "frame-gesture-stop", gestureId: "r-3" });
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("window blur stops local hold and detaches active listeners", () => {
    const h = createContentHarness({ hasLocalVideo: true });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);

    h.win.dispatch("blur");
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);
  });

  test("site disable mid-hold detaches all listeners including keydown, and re-enable restores keydown", () => {
    const h = createContentHarness({ hasLocalVideo: true, ownHostname: "example.com" });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), true);
    assert.equal(h.win.listeners.length, 5);
    assert.equal(h.doc.listeners.length, 1);

    // Disable site mid-hold.
    h.setDisabledHosts(["example.com"]);
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), []);
    assert.deepEqual(h.doc.types(), []);

    // Keydown while disabled does nothing.
    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), false);
    assert.deepEqual(h.win.types(), []);

    // Re-enable site: keydown re-attaches immediately and next hold works.
    h.setDisabledHosts([]);
    assert.deepEqual(h.win.types(), ["keydown"]);
    assert.deepEqual(h.doc.types(), []);

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.isOverrideRunning(), true);
    assert.equal(h.gestureListeners.isLocalOrOutgoingAttached(), true);
  });

  test("context invalidation mid-hold and mid-pending-relay detaches all listeners permanently", async () => {
    const relayResponse = createDeferred<unknown>();
    const h = createContentHarness({
      hasLocalVideo: false,
      isTopFrame: true,
      childFrameCount: 1,
      sendToBackground: () => relayResponse.promise,
    });

    h.win.dispatch("keydown", createKeyEvent("KeyS"));
    assert.equal(h.win.listeners.length, 5);
    assert.equal(h.doc.listeners.length, 1);

    h.invalidate();
    assert.deepEqual(h.win.types(), []);
    assert.deepEqual(h.doc.types(), []);

    // Late relay resolution after invalidation must NOT re-attach anything.
    relayResponse.resolve({ started: true, targetFrameId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(h.win.types(), []);
    assert.deepEqual(h.doc.types(), []);
  });
});
