import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createPopupController,
  parsePopupSettings,
  POPUP_STORAGE_KEYS,
  type PopupSettings,
  type PopupStoragePort,
  type PopupTimerPort,
  SLIDER_DEBOUNCE_MS,
  type StorageChangedListener,
} from "../entrypoints/popup/popup-controller";
import { clampPopupSpeed, formatSpeedDigits } from "../entrypoints/popup/speed-digits";
import {
  computeVirtualWindow,
  DISABLED_SITE_ROW_GAP,
  DISABLED_SITE_ROW_HEIGHT,
  DISABLED_SITES_LIST_PADDING,
} from "../entrypoints/popup/virtual-list";
import { DEFAULT_CONFIG } from "../utils/config";

interface FakeStorageOptions {
  initial?: Record<string, unknown>;
  activeUrl?: string | null;
  failGet?: Error;
  failSet?: Error;
  failTabQuery?: Error;
}

function createFakePopupStorage(options: FakeStorageOptions = {}) {
  const store: Record<string, unknown> = { ...options.initial };
  const getCalls: Array<readonly string[]> = [];
  const setCalls: Array<Partial<PopupSettings>> = [];
  const listeners = new Set<StorageChangedListener>();
  let failGet = options.failGet;
  let failSet = options.failSet;
  let failTabQuery = options.failTabQuery;
  let activeUrl: string | null = options.activeUrl ?? "https://www.youtube.com/watch?v=1";

  let deferredSet: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  let holdNextSet = false;

  const port: PopupStoragePort = {
    async getSync(keys) {
      getCalls.push([...keys]);
      if (failGet) throw failGet;
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        if (key in store) result[key] = store[key];
      }
      return result;
    },
    async setSync(items) {
      setCalls.push(structuredClone(items));
      if (holdNextSet) {
        holdNextSet = false;
        return new Promise<void>((resolve, reject) => {
          deferredSet = { resolve, reject };
        });
      }
      if (failSet) throw failSet;
      Object.assign(store, items);
    },
    addChangedListener(listener) {
      listeners.add(listener);
    },
    removeChangedListener(listener) {
      listeners.delete(listener);
    },
    async queryActiveTabUrl() {
      if (failTabQuery) throw failTabQuery;
      return activeUrl;
    },
  };

  return {
    port,
    store,
    getCalls,
    setCalls,
    listeners,
    setFailGet(err?: Error) {
      failGet = err;
    },
    setFailSet(err?: Error) {
      failSet = err;
    },
    setFailTabQuery(err?: Error) {
      failTabQuery = err;
    },
    setActiveUrl(url: string | null) {
      activeUrl = url;
    },
    holdNextSetWrite() {
      holdNextSet = true;
    },
    rejectHeldSet(error: Error) {
      assert.ok(deferredSet, "expected a held setSync call");
      const current = deferredSet;
      deferredSet = null;
      current.reject(error);
    },
    resolveHeldSet() {
      assert.ok(deferredSet, "expected a held setSync call");
      const current = deferredSet;
      deferredSet = null;
      current.resolve();
    },
    emitChanged(
      changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
      area = "sync",
    ) {
      for (const listener of listeners) {
        listener(changes, area);
      }
    },
  };
}

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map<number, { callback: () => void; delayMs: number }>();

  const port: PopupTimerPort = {
    setTimeout(callback, delayMs) {
      const id = nextId++;
      scheduled.set(id, { callback, delayMs });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(id) {
      scheduled.delete(id as unknown as number);
    },
  };

  return {
    port,
    scheduled,
    runAll() {
      const entries = Array.from(scheduled.entries());
      scheduled.clear();
      for (const [, entry] of entries) {
        entry.callback();
      }
    },
  };
}

describe("speed-digits", () => {
  test("clamps and rounds speeds to 0.1 increments within [1.0, 5.0]", () => {
    assert.equal(clampPopupSpeed(0.2), 1);
    assert.equal(clampPopupSpeed(6.5), 5);
    assert.equal(clampPopupSpeed(2.34), 2.3);
    assert.equal(clampPopupSpeed(2.36), 2.4);
    assert.equal(clampPopupSpeed(Number.NaN), 1);
    assert.equal(clampPopupSpeed(Number.POSITIVE_INFINITY), 1);
  });

  test("splits formatted speed into integer and tenth digits with suffix label", () => {
    assert.deepEqual(formatSpeedDigits(1), {
      integerDigit: 1,
      fractionDigit: 0,
      formatted: "1.0",
      label: "1.0×",
    });
    assert.deepEqual(formatSpeedDigits(2.7), {
      integerDigit: 2,
      fractionDigit: 7,
      formatted: "2.7",
      label: "2.7×",
    });
    assert.deepEqual(formatSpeedDigits(5), {
      integerDigit: 5,
      fractionDigit: 0,
      formatted: "5.0",
      label: "5.0×",
    });
  });
});

describe("virtual-list", () => {
  test("returns empty window when totalCount is 0", () => {
    assert.deepEqual(computeVirtualWindow({ totalCount: 0, scrollTop: 0 }), {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalContentHeight: 0,
    });
  });

  test("renders all rows with zero spacers for small lists", () => {
    const win = computeVirtualWindow({ totalCount: 3, scrollTop: 0 });
    assert.equal(win.startIndex, 0);
    assert.equal(win.endIndex, 3);
    assert.equal(win.topSpacerHeight, 0);
    assert.equal(win.bottomSpacerHeight, 0);
    assert.equal(win.totalContentHeight, 3 * DISABLED_SITE_ROW_HEIGHT + 2 * DISABLED_SITE_ROW_GAP);
  });

  test("windows 5,000 items with constant total scroll height across all scroll offsets", () => {
    const totalCount = 5000;
    const expectedScrollHeight =
      2 * DISABLED_SITES_LIST_PADDING +
      totalCount * DISABLED_SITE_ROW_HEIGHT +
      (totalCount - 1) * DISABLED_SITE_ROW_GAP;

    for (const scrollTop of [-50, 0, 120, 75000, 149874, 999999]) {
      const win = computeVirtualWindow({ totalCount, scrollTop });
      const visibleCount = win.endIndex - win.startIndex;
      assert.ok(visibleCount > 0 && visibleCount <= 16, `unexpected visible count ${visibleCount}`);

      const topContribution =
        win.topSpacerHeight > 0 ? win.topSpacerHeight + DISABLED_SITE_ROW_GAP : 0;
      const renderedItemsHeight =
        visibleCount * DISABLED_SITE_ROW_HEIGHT + (visibleCount - 1) * DISABLED_SITE_ROW_GAP;
      const bottomContribution =
        win.bottomSpacerHeight > 0 ? win.bottomSpacerHeight + DISABLED_SITE_ROW_GAP : 0;
      const computedScrollHeight =
        2 * DISABLED_SITES_LIST_PADDING +
        topContribution +
        renderedItemsHeight +
        bottomContribution;

      assert.equal(computedScrollHeight, expectedScrollHeight);
    }
  });
});

describe("parsePopupSettings", () => {
  test("falls back to DEFAULT_CONFIG on null, undefined, or invalid values", () => {
    assert.deepEqual(parsePopupSettings(null), DEFAULT_CONFIG);
    assert.deepEqual(parsePopupSettings(undefined), DEFAULT_CONFIG);
    assert.deepEqual(
      parsePopupSettings({
        playbackSpeed: 99,
        keybind: "   ",
        showIndicator: "yes",
        activationMode: "sticky",
        disabledHosts: [123],
      }),
      DEFAULT_CONFIG,
    );
  });

  test("parses valid settings and normalizes disabledHosts", () => {
    assert.deepEqual(
      parsePopupSettings({
        playbackSpeed: 3.5,
        keybind: "  Shift+KeyD  ",
        showIndicator: false,
        activationMode: "toggle",
        disabledHosts: [" Example.COM ", "example.com", "vimeo.com"],
      }),
      {
        playbackSpeed: 3.5,
        keybind: "Shift+KeyD",
        showIndicator: false,
        activationMode: "toggle",
        disabledHosts: ["example.com", "vimeo.com"],
      },
    );
  });
});

describe("createPopupController", () => {
  test("hydrates all 5 settings in 1 batched sync.get call and detects active tab host", async () => {
    const fake = createFakePopupStorage({
      initial: {
        playbackSpeed: 3.2,
        keybind: "Alt+KeyF",
        showIndicator: false,
        activationMode: "toggle",
        disabledHosts: ["Netflix.COM", "vimeo.com"],
      },
      activeUrl: "https://NETFLIX.com/watch/123",
    });

    const hydrationStates: boolean[] = [];
    const controller = createPopupController({
      platform: "mac",
      storage: fake.port,
      onStateChange: (state) => {
        hydrationStates.push(state.isHydrating);
      },
    });

    await controller.hydrate();

    assert.equal(fake.getCalls.length, 1);
    assert.deepEqual(fake.getCalls[0], [...POPUP_STORAGE_KEYS]);
    assert.equal(controller.state.playbackSpeed, 3.2);
    assert.equal(controller.state.keybind, "Alt+KeyF");
    assert.equal(controller.state.showIndicator, false);
    assert.equal(controller.state.activationMode, "toggle");
    assert.equal(controller.getSpeedStepHint(), "Press keybind to toggle speed on or off");
    assert.deepEqual(controller.state.disabledHosts, ["netflix.com", "vimeo.com"]);
    assert.equal(controller.state.currentHost, "netflix.com");
    assert.equal(controller.isEnabledOnSite(), false);
    assert.equal(controller.state.isHydrating, false);
    // First emit happens while isHydrating is still true (suppresses digit transition on startup)
    assert.deepEqual(hydrationStates, [true, false]);
    assert.equal(fake.listeners.size, 1);

    controller.destroy();
    assert.equal(fake.listeners.size, 0);
  });

  test("falls back cleanly to DEFAULT_CONFIG when sync.get or tabs.query rejects", async () => {
    const fake = createFakePopupStorage({
      failGet: new Error("storage unavailable"),
      failTabQuery: new Error("tabs unavailable"),
    });

    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
    });

    await controller.hydrate();

    assert.equal(controller.state.playbackSpeed, DEFAULT_CONFIG.playbackSpeed);
    assert.equal(controller.state.keybind, DEFAULT_CONFIG.keybind);
    assert.equal(controller.state.showIndicator, DEFAULT_CONFIG.showIndicator);
    assert.equal(controller.state.activationMode, DEFAULT_CONFIG.activationMode);
    assert.deepEqual(controller.state.disabledHosts, []);
    assert.equal(controller.state.currentHost, null);
    assert.equal(controller.state.isHydrating, false);
  });

  test("updates activationMode, persists it, and switches speed step hint copy", async () => {
    const fake = createFakePopupStorage();
    const modes: string[] = [];
    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
      onStateChange: (state) => {
        modes.push(state.activationMode);
      },
    });

    await controller.hydrate();
    assert.equal(controller.state.activationMode, "hold");
    assert.equal(controller.getSpeedStepHint(), "Hold + ↑/↓ or scroll to adjust speed");

    await controller.setActivationMode("toggle");
    assert.equal(controller.state.activationMode, "toggle");
    assert.equal(controller.getSpeedStepHint(), "Press keybind to toggle speed on or off");
    assert.deepEqual(fake.setCalls, [{ activationMode: "toggle" }]);

    await controller.setActivationMode("hold");
    assert.equal(controller.state.activationMode, "hold");
    assert.equal(controller.getSpeedStepHint(), "Hold + ↑/↓ or scroll to adjust speed");
    assert.deepEqual(fake.setCalls, [{ activationMode: "toggle" }, { activationMode: "hold" }]);
    assert.deepEqual(modes.slice(-2), ["toggle", "hold"]);
  });

  test("debounces slider drag writes and flushes immediately on change or destroy", async () => {
    const fake = createFakePopupStorage();
    const timers = createFakeTimers();
    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
      timers: timers.port,
    });

    await controller.hydrate();

    // Simulate 3 full drags of 40 steps each (120 slider input events) + 3 change flushes
    for (let drag = 0; drag < 3; drag++) {
      for (let step = 1; step <= 40; step++) {
        controller.setSpeedFromSlider(1 + step * 0.1);
      }
      assert.equal(timers.scheduled.size, 1);
      const [pendingTimer] = timers.scheduled.values();
      assert.equal(pendingTimer.delayMs, SLIDER_DEBOUNCE_MS);
      await controller.flushPendingSpeedWrite();
    }

    assert.equal(fake.setCalls.length, 3);
    assert.deepEqual(fake.setCalls, [
      { playbackSpeed: 5 },
      { playbackSpeed: 5 },
      { playbackSpeed: 5 },
    ]);

    // Debounced timer firing without manual flush
    controller.setSpeedFromSlider(2.7);
    assert.equal(fake.setCalls.length, 3);
    timers.runAll();
    await Promise.resolve();
    assert.equal(fake.setCalls.length, 4);
    assert.deepEqual(fake.setCalls[3], { playbackSpeed: 2.7 });

    // Pending slider drag flushed on destroy (pagehide)
    controller.setSpeedFromSlider(3.4);
    assert.equal(fake.setCalls.length, 4);
    controller.destroy();
    await Promise.resolve();
    assert.equal(fake.setCalls.length, 5);
    assert.deepEqual(fake.setCalls[4], { playbackSpeed: 3.4 });
  });

  test("immediate preset, +/- adjust, and reset cancel pending debounced slider writes", async () => {
    const fake = createFakePopupStorage({
      initial: {
        activationMode: "toggle",
        disabledHosts: ["netflix.com"],
      },
    });
    const timers = createFakeTimers();
    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
      timers: timers.port,
    });

    await controller.hydrate();
    assert.equal(controller.state.activationMode, "toggle");

    controller.setSpeedFromSlider(4.8);
    assert.equal(timers.scheduled.size, 1);

    await controller.setSpeedImmediate(3.0);
    assert.equal(timers.scheduled.size, 0);
    assert.equal(controller.state.playbackSpeed, 3.0);
    assert.deepEqual(fake.setCalls, [{ playbackSpeed: 3 }]);

    await controller.adjustSpeed(0.1);
    assert.equal(controller.state.playbackSpeed, 3.1);
    assert.deepEqual(fake.setCalls[1], { playbackSpeed: 3.1 });

    controller.setSpeedFromSlider(4.2);
    await controller.resetToDefaults();
    assert.equal(timers.scheduled.size, 0);
    assert.equal(fake.setCalls.length, 3);
    assert.deepEqual(fake.setCalls[2], {
      playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
      keybind: DEFAULT_CONFIG.keybind,
      showIndicator: DEFAULT_CONFIG.showIndicator,
      activationMode: DEFAULT_CONFIG.activationMode,
    });
    assert.equal(controller.state.activationMode, DEFAULT_CONFIG.activationMode);
    assert.deepEqual(controller.state.disabledHosts, ["netflix.com"]);
  });

  test("rolls back optimistic site toggle and reenableHost on QUOTA_BYTES_PER_ITEM error", async () => {
    const fake = createFakePopupStorage({
      initial: { disabledHosts: ["netflix.com"] },
      activeUrl: "https://youtube.com/watch?v=1",
    });

    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
    });
    await controller.hydrate();
    assert.equal(controller.isEnabledOnSite(), true);

    fake.setFailSet(new Error("QUOTA_BYTES_PER_ITEM quota exceeded"));
    const disableResult = await controller.toggleCurrentSite(false);

    assert.equal(disableResult, false);
    assert.equal(controller.isEnabledOnSite(), true);
    assert.deepEqual(controller.state.disabledHosts, ["netflix.com"]);

    // Expanding list and failing to remove last item also rolls back cleanly
    controller.toggleDisabledSitesList();
    assert.equal(controller.state.showDisabledSites, true);

    const removeResult = await controller.reenableHost("netflix.com");
    assert.equal(removeResult, false);
    assert.deepEqual(controller.state.disabledHosts, ["netflix.com"]);
    assert.equal(controller.state.showDisabledSites, true);
  });

  test("does not clobber newer storage.onChanged update when an older write fails", async () => {
    const fake = createFakePopupStorage({
      initial: { disabledHosts: [] },
      activeUrl: "https://youtube.com/watch?v=1",
    });

    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
    });
    await controller.hydrate();

    fake.holdNextSetWrite();
    const pendingToggle = controller.toggleCurrentSite(false);

    // Concurrent external sync update arrives before the first write rejects
    fake.emitChanged({ disabledHosts: { newValue: ["vimeo.com"] } }, "sync");
    assert.deepEqual(controller.state.disabledHosts, ["vimeo.com"]);

    fake.rejectHeldSet(new Error("QUOTA_BYTES_PER_ITEM"));
    await pendingToggle;

    assert.deepEqual(controller.state.disabledHosts, ["vimeo.com"]);
  });

  test("reacts to sync storage.onChanged for disabledHosts and auto-collapses when empty", async () => {
    const fake = createFakePopupStorage({
      initial: { disabledHosts: ["youtube.com"] },
      activeUrl: "https://youtube.com/watch?v=1",
    });

    const controller = createPopupController({
      platform: "other",
      storage: fake.port,
    });
    await controller.hydrate();

    controller.toggleDisabledSitesList();
    assert.equal(controller.state.showDisabledSites, true);

    // Ignore local area updates
    fake.emitChanged({ disabledHosts: { newValue: [] } }, "local");
    assert.deepEqual(controller.state.disabledHosts, ["youtube.com"]);

    // Sync area emptying disabledHosts collapses list
    fake.emitChanged({ disabledHosts: { newValue: [] } }, "sync");
    assert.deepEqual(controller.state.disabledHosts, []);
    assert.equal(controller.state.showDisabledSites, false);
    assert.equal(controller.isEnabledOnSite(), true);
  });

  test("integrates keybind recorder: preview, commit, Esc cancel, blur cancel, and composing guard", async () => {
    const fake = createFakePopupStorage();
    const controller = createPopupController({
      platform: "mac",
      storage: fake.port,
    });
    await controller.hydrate();

    assert.deepEqual(controller.getKeybindParts(), ["S"]);
    assert.equal(controller.getKeybindTitle(), "S");

    // Start recording
    assert.equal(controller.toggleRecording(), true);
    assert.equal(controller.state.isRecording, true);
    assert.deepEqual(controller.getKeybindParts(), ["..."]);
    assert.equal(controller.getKeybindTitle(), "Press a keybind, or Esc to cancel");

    // Composing keydown ignored
    assert.equal(
      controller.handleKeydown({
        code: "KeyA",
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        isComposing: true,
      }),
      false,
    );
    assert.equal(controller.state.isRecording, true);

    // Hold Shift modifier shows preview
    assert.equal(
      controller.handleKeydown({
        code: "ShiftLeft",
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
      true,
    );
    assert.deepEqual(controller.getKeybindParts(), ["⇧", "..."]);

    // Commit Shift+KeyD
    controller.handleKeydown({
      code: "KeyD",
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    });
    assert.equal(controller.state.isRecording, false);
    assert.equal(controller.state.keybind, "Shift+KeyD");
    assert.deepEqual(controller.getKeybindParts(), ["⇧", "D"]);
    assert.deepEqual(fake.setCalls.at(-1), { keybind: "Shift+KeyD" });

    // Start recording and cancel via Escape
    controller.toggleRecording();
    controller.handleKeydown({
      code: "Escape",
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    });
    assert.equal(controller.state.isRecording, false);
    assert.equal(controller.state.keybind, "Shift+KeyD");

    // Start recording and cancel via blur
    controller.toggleRecording();
    controller.handleBlur();
    assert.equal(controller.state.isRecording, false);
  });
});
