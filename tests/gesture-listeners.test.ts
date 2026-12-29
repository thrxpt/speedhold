import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createGestureListenerManager,
  type EventTargetLike,
  type GestureListenerHandlers,
  type GestureListenerState,
} from "../utils/gesture-listeners";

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

  types(): string[] {
    return this.listeners.map((entry) => entry.type).sort();
  }

  find(type: string): RegisteredListener | undefined {
    return this.listeners.find((entry) => entry.type === type);
  }
}

function createState(overrides: Partial<GestureListenerState> = {}): GestureListenerState {
  return {
    enabled: false,
    wheelStep: false,
    keyRelease: false,
    pointerCancel: false,
    pageHide: false,
    visibilityHide: false,
    ...overrides,
  };
}

function createNoopHandlers(includePointerDown = true): GestureListenerHandlers {
  return {
    onKeyDown() {},
    onWheel() {},
    onKeyUp() {},
    ...(includePointerDown ? { onPointerDown() {} } : {}),
    onBlur() {},
    onPageHide() {},
    onVisibilityChange() {},
  };
}

describe("createGestureListenerManager", () => {
  test("attaches only capture keydown when idle and enabled", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync(createState({ enabled: true }));

    assert.deepEqual(win.types(), ["keydown"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(win.find("keydown")?.capture, true);
    assert.equal(manager.isKeyDownAttached(), true);
    assert.equal(manager.isWheelStepAttached(), false);
    assert.equal(manager.isKeyReleaseAttached(), false);
    assert.equal(manager.isPointerCancelAttached(), false);
    assert.equal(manager.isPageHideAttached(), false);
    assert.equal(manager.isVisibilityHideAttached(), false);
  });

  test("attaches zero listeners when disabled even if other flags are true", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync(createState());
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);

    manager.sync({
      enabled: false,
      wheelStep: true,
      keyRelease: true,
      pointerCancel: true,
      pageHide: true,
      visibilityHide: true,
    });
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isKeyDownAttached(), false);
    assert.equal(manager.isWheelStepAttached(), false);
    assert.equal(manager.isKeyReleaseAttached(), false);
    assert.equal(manager.isPointerCancelAttached(), false);
    assert.equal(manager.isPageHideAttached(), false);
    assert.equal(manager.isVisibilityHideAttached(), false);
  });

  test("attaches each orthogonal flag with exact capture and passive options", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({
      enabled: true,
      wheelStep: true,
      keyRelease: true,
      pointerCancel: true,
      pageHide: true,
      visibilityHide: true,
    });

    assert.deepEqual(win.types(), ["blur", "keydown", "keyup", "pagehide", "pointerdown", "wheel"]);
    assert.deepEqual(doc.types(), ["visibilitychange"]);

    assert.equal(win.find("keydown")?.capture, true);
    assert.equal(win.find("wheel")?.capture, true);
    assert.equal(win.find("wheel")?.passive, false);
    assert.equal(win.find("keyup")?.capture, true);
    assert.equal(win.find("blur")?.capture, false);
    assert.equal(win.find("pointerdown")?.capture, true);
    assert.equal(win.find("pointerdown")?.passive, true);
    assert.equal(win.find("pagehide")?.capture, false);
    assert.equal(doc.find("visibilitychange")?.capture, false);

    assert.equal(manager.isKeyDownAttached(), true);
    assert.equal(manager.isWheelStepAttached(), true);
    assert.equal(manager.isKeyReleaseAttached(), true);
    assert.equal(manager.isPointerCancelAttached(), true);
    assert.equal(manager.isPageHideAttached(), true);
    assert.equal(manager.isVisibilityHideAttached(), true);

    const addsBefore = win.addCount + doc.addCount;
    manager.sync({
      enabled: true,
      wheelStep: true,
      keyRelease: true,
      pointerCancel: true,
      pageHide: true,
      visibilityHide: true,
    });
    assert.equal(win.addCount + doc.addCount, addsBefore);

    manager.sync(createState({ enabled: true }));
    assert.deepEqual(win.types(), ["keydown"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isWheelStepAttached(), false);
    assert.equal(manager.isKeyReleaseAttached(), false);
    assert.equal(manager.isPointerCancelAttached(), false);
    assert.equal(manager.isPageHideAttached(), false);
    assert.equal(manager.isVisibilityHideAttached(), false);
  });

  test("attaches only keydown and pagehide for steady-state toggle", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync(createState({ enabled: true, pageHide: true }));

    assert.deepEqual(win.types(), ["keydown", "pagehide"]);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isKeyDownAttached(), true);
    assert.equal(manager.isWheelStepAttached(), false);
    assert.equal(manager.isKeyReleaseAttached(), false);
    assert.equal(manager.isPointerCancelAttached(), false);
    assert.equal(manager.isPageHideAttached(), true);
    assert.equal(manager.isVisibilityHideAttached(), false);
  });

  test("skips pointerdown when onPointerDown handler is not provided", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(false),
    });

    manager.sync(createState({ enabled: true, pointerCancel: true }));

    assert.deepEqual(win.types(), ["keydown"]);
    assert.equal(manager.isPointerCancelAttached(), false);
  });

  test("dispose detaches every attached listener and ignores subsequent sync calls", () => {
    const win = new FakeEventTarget();
    const doc = new FakeEventTarget();
    const manager = createGestureListenerManager({
      win,
      doc,
      handlers: createNoopHandlers(),
    });

    manager.sync({
      enabled: true,
      wheelStep: true,
      keyRelease: true,
      pointerCancel: true,
      pageHide: true,
      visibilityHide: true,
    });
    assert.equal(win.listeners.length, 6);
    assert.equal(doc.listeners.length, 1);

    manager.dispose();
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
    assert.equal(manager.isKeyDownAttached(), false);
    assert.equal(manager.isWheelStepAttached(), false);
    assert.equal(manager.isKeyReleaseAttached(), false);
    assert.equal(manager.isPointerCancelAttached(), false);
    assert.equal(manager.isPageHideAttached(), false);
    assert.equal(manager.isVisibilityHideAttached(), false);

    manager.dispose();
    manager.sync({
      enabled: true,
      wheelStep: true,
      keyRelease: true,
      pointerCancel: true,
      pageHide: true,
      visibilityHide: true,
    });
    assert.deepEqual(win.types(), []);
    assert.deepEqual(doc.types(), []);
  });
});
