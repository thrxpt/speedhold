import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_CONFIG } from "../utils/config";
import { getResettableDefaultSettings } from "../utils/settings-schema";
import {
  type BrowserStorageApi,
  commitOptimisticSetting,
  createDebouncedWriter,
  ensureSettingsMigrated,
  MIGRATION_DONE_STORAGE_KEY,
  READ_SETTING_KEYS,
  readSettings,
  type StorageChangeLike,
  type StorageChangeListener,
  watchSettings,
  writeSettings,
} from "../utils/storage";
import { isStorageQuotaError, LEGACY_RAW_SETTING_KEYS } from "../utils/storage-migration";

interface FakeBrowserStorageOptions {
  sync?: Record<string, unknown>;
  local?: Record<string, unknown>;
  failSyncGet?: Error;
  failSyncSet?: (items: Record<string, unknown>) => Error | undefined;
  failLocalGet?: Error;
  throwOnRemoveListener?: boolean;
}

function pickKeys(
  store: Map<string, unknown>,
  keys?: string | string[] | Record<string, unknown> | null,
): Record<string, unknown> {
  if (keys === null || keys === undefined) {
    return Object.fromEntries(store.entries());
  }
  if (typeof keys === "string") {
    return store.has(keys) ? { [keys]: store.get(keys) } : {};
  }
  if (Array.isArray(keys)) {
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (store.has(key)) out[key] = store.get(key);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(keys)) {
    out[key] = store.has(key) ? store.get(key) : fallback;
  }
  return out;
}

function createFakeBrowserStorage(options: FakeBrowserStorageOptions = {}) {
  const syncData = new Map<string, unknown>(Object.entries(options.sync ?? {}));
  const localData = new Map<string, unknown>(Object.entries(options.local ?? {}));
  const listeners = new Set<StorageChangeListener>();

  const calls = {
    syncGet: [] as unknown[],
    syncSet: [] as Array<Record<string, unknown>>,
    syncRemove: [] as Array<string | string[]>,
    localGet: [] as unknown[],
    localSet: [] as Array<Record<string, unknown>>,
    localRemove: [] as Array<string | string[]>,
    addListener: 0,
    removeListener: 0,
  };

  let failSyncGet = options.failSyncGet;
  let failSyncSet = options.failSyncSet;
  let failLocalGet = options.failLocalGet;

  const emitChange = (areaName: string, changes: Record<string, StorageChangeLike>) => {
    for (const listener of listeners) {
      listener(changes, areaName);
    }
  };

  const api: BrowserStorageApi = {
    sync: {
      async get(keys) {
        calls.syncGet.push(keys);
        if (failSyncGet) throw failSyncGet;
        return pickKeys(syncData, keys);
      },
      async set(items) {
        calls.syncSet.push(items);
        const error = failSyncSet?.(items);
        if (error) throw error;
        const changes: Record<string, StorageChangeLike> = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: syncData.get(key), newValue: value };
          syncData.set(key, value);
        }
        emitChange("sync", changes);
      },
      async remove(keys) {
        calls.syncRemove.push(keys);
        const list = Array.isArray(keys) ? keys : [keys];
        const changes: Record<string, StorageChangeLike> = {};
        for (const key of list) {
          changes[key] = { oldValue: syncData.get(key), newValue: undefined };
          syncData.delete(key);
        }
        emitChange("sync", changes);
      },
    },
    local: {
      async get(keys) {
        calls.localGet.push(keys);
        if (failLocalGet) throw failLocalGet;
        return pickKeys(localData, keys);
      },
      async set(items) {
        calls.localSet.push(items);
        const changes: Record<string, StorageChangeLike> = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: localData.get(key), newValue: value };
          localData.set(key, value);
        }
        emitChange("local", changes);
      },
      async remove(keys) {
        calls.localRemove.push(keys);
        const list = Array.isArray(keys) ? keys : [keys];
        for (const key of list) {
          localData.delete(key);
        }
      },
    },
    onChanged: {
      addListener(listener) {
        calls.addListener++;
        listeners.add(listener);
      },
      removeListener(listener) {
        calls.removeListener++;
        if (options.throwOnRemoveListener) {
          throw new Error("Extension context invalidated");
        }
        listeners.delete(listener);
      },
    },
  };

  return {
    api,
    syncData,
    localData,
    listeners,
    calls,
    emitChange,
    setFailSyncGet(error: Error | undefined) {
      failSyncGet = error;
    },
    setFailSyncSet(fn: ((items: Record<string, unknown>) => Error | undefined) | undefined) {
      failSyncSet = fn;
    },
    setFailLocalGet(error: Error | undefined) {
      failLocalGet = error;
    },
    clearCallLog() {
      calls.syncGet.length = 0;
      calls.syncSet.length = 0;
      calls.syncRemove.length = 0;
      calls.localGet.length = 0;
      calls.localSet.length = 0;
      calls.localRemove.length = 0;
    },
  };
}

function suppressWarnings<T>(fn: () => T): T {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    return fn();
  } finally {
    console.warn = originalWarn;
  }
}

async function suppressWarningsAsync<T>(fn: () => Promise<T>): Promise<T> {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = originalWarn;
  }
}

describe("readSettings", () => {
  test("reads all five settings in a single batched sync.get IPC with zero local reads", async () => {
    const fake = createFakeBrowserStorage({
      sync: {
        playbackSpeed: 3.2,
        keybind: "  Space  ",
        showIndicator: false,
        activationMode: "toggle",
        disabledHosts: [" YouTube.COM ", "example.com", "youtube.com"],
      },
    });

    const settings = await readSettings(fake.api);

    assert.equal(fake.calls.syncGet.length, 1);
    assert.deepEqual(fake.calls.syncGet[0], [...READ_SETTING_KEYS]);
    assert.equal(fake.calls.localGet.length, 0);
    assert.deepEqual(settings, {
      playbackSpeed: 3.2,
      keybind: "Space",
      showIndicator: false,
      activationMode: "toggle",
      disabledHosts: ["youtube.com", "example.com"],
    });
  });

  test("preserves valid hold activationMode and falls back to hold when missing", async () => {
    const holdFake = createFakeBrowserStorage({
      sync: { activationMode: "hold" },
    });
    const missingFake = createFakeBrowserStorage({
      sync: {},
    });

    assert.equal((await readSettings(holdFake.api)).activationMode, "hold");
    assert.equal((await readSettings(missingFake.api)).activationMode, "hold");
  });

  test("falls back to DEFAULT_CONFIG for missing or invalid stored values without mutating defaults", async () => {
    const fake = createFakeBrowserStorage({
      sync: {
        playbackSpeed: 99,
        keybind: "   ",
        showIndicator: "yes",
        activationMode: "sticky",
        disabledHosts: [123],
      },
    });

    const settings = await readSettings(fake.api);

    assert.deepEqual(settings, {
      playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
      keybind: DEFAULT_CONFIG.keybind,
      showIndicator: DEFAULT_CONFIG.showIndicator,
      activationMode: DEFAULT_CONFIG.activationMode,
      disabledHosts: [] as string[],
    });

    settings.disabledHosts.push("mutated.example");
    assert.deepEqual(DEFAULT_CONFIG.disabledHosts, []);
  });

  test("falls back gracefully to DEFAULT_CONFIG when sync.get rejects", async () => {
    const fake = createFakeBrowserStorage({
      failSyncGet: new Error("Transient storage IPC failure"),
    });

    const settings = await suppressWarningsAsync(() => readSettings(fake.api));

    assert.equal(fake.calls.syncGet.length, 1);
    assert.deepEqual(settings, {
      playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
      keybind: DEFAULT_CONFIG.keybind,
      showIndicator: DEFAULT_CONFIG.showIndicator,
      activationMode: DEFAULT_CONFIG.activationMode,
      disabledHosts: [],
    });
  });
});

describe("writeSettings", () => {
  test("batches reset writes into a single sync.set IPC and normalizes disabledHosts", async () => {
    const fake = createFakeBrowserStorage();

    await writeSettings(getResettableDefaultSettings(), fake.api);

    assert.equal(fake.calls.syncSet.length, 1);
    assert.deepEqual(fake.calls.syncSet[0], {
      playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
      keybind: DEFAULT_CONFIG.keybind,
      showIndicator: DEFAULT_CONFIG.showIndicator,
      activationMode: DEFAULT_CONFIG.activationMode,
    });

    await writeSettings({}, fake.api);
    assert.equal(fake.calls.syncSet.length, 1);

    await writeSettings({ activationMode: "toggle" }, fake.api);
    assert.deepEqual(fake.calls.syncSet[1], { activationMode: "toggle" });

    await writeSettings({ disabledHosts: [" Example.COM ", "example.com"] }, fake.api);
    assert.deepEqual(fake.calls.syncSet[2], { disabledHosts: ["example.com"] });
  });

  test("propagates sync.set quota errors to callers", async () => {
    const fake = createFakeBrowserStorage({
      failSyncSet: () => new Error("QUOTA_BYTES_PER_ITEM quota exceeded"),
    });

    await assert.rejects(
      () => writeSettings({ disabledHosts: ["a.example"] }, fake.api),
      /QUOTA_BYTES_PER_ITEM/,
    );
  });
});

describe("watchSettings", () => {
  test("registers a single onChanged listener for all callbacks and filters to sync area", async () => {
    const fake = createFakeBrowserStorage();
    const events: Array<{ key: string; value: unknown }> = [];

    const unwatch = watchSettings(
      {
        playbackSpeed: (v) => events.push({ key: "playbackSpeed", value: v }),
        keybind: (v) => events.push({ key: "keybind", value: v }),
        showIndicator: (v) => events.push({ key: "showIndicator", value: v }),
        activationMode: (v) => events.push({ key: "activationMode", value: v }),
        disabledHosts: (v) => events.push({ key: "disabledHosts", value: v }),
      },
      fake.api,
    );

    assert.equal(fake.calls.addListener, 1);
    assert.equal(fake.listeners.size, 1);

    await fake.api.local.set({ playbackSpeed: 4, activationMode: "toggle" });
    assert.deepEqual(events, []);

    await fake.api.sync.set({
      playbackSpeed: 2.5,
      activationMode: "toggle",
      disabledHosts: [" YouTube.COM "],
    });
    assert.deepEqual(events, [
      { key: "playbackSpeed", value: 2.5 },
      { key: "activationMode", value: "toggle" },
      { key: "disabledHosts", value: ["youtube.com"] },
    ]);

    events.length = 0;
    await fake.api.sync.remove("keybind");
    assert.deepEqual(events, [{ key: "keybind", value: DEFAULT_CONFIG.keybind }]);

    unwatch();
    unwatch();
    assert.equal(fake.listeners.size, 0);
    assert.equal(fake.calls.removeListener, 1);
  });

  test("attaches one listener for activationMode alone and falls back to hold on invalid value or removal", async () => {
    const fake = createFakeBrowserStorage();
    const modes: string[] = [];

    const unwatch = watchSettings(
      {
        activationMode: (mode) => modes.push(mode),
      },
      fake.api,
    );

    assert.equal(fake.calls.addListener, 1);
    assert.equal(fake.listeners.size, 1);

    await fake.api.sync.set({ activationMode: "toggle" });
    await fake.api.sync.set({ activationMode: "invalid" });
    await fake.api.sync.set({ activationMode: "hold" });
    await fake.api.sync.remove("activationMode");

    assert.deepEqual(modes, ["toggle", "hold", "hold", "hold"]);

    unwatch();
    assert.equal(fake.listeners.size, 0);
    assert.equal(fake.calls.removeListener, 1);
  });

  test("registers zero listeners when no callbacks are supplied and tolerates invalidated removeListener", () => {
    const fake = createFakeBrowserStorage({ throwOnRemoveListener: true });

    const noopUnwatch = watchSettings({}, fake.api);
    assert.equal(fake.calls.addListener, 0);
    noopUnwatch();

    const unwatch = watchSettings({ playbackSpeed: () => {} }, fake.api);
    assert.equal(fake.calls.addListener, 1);
    assert.doesNotThrow(() => unwatch());
  });
});

describe("createDebouncedWriter", () => {
  test("coalesces 3 full slider drags (120 steps) into 3 flushed writes instead of 120", () => {
    const written: number[] = [];
    const writer = createDebouncedWriter<number>((v) => {
      written.push(v);
    }, 200);

    for (let drag = 0; drag < 3; drag++) {
      for (let step = 0; step < 40; step++) {
        const value = Math.round((1 + step * 0.1) * 10) / 10;
        writer.schedule(value);
      }
      assert.equal(writer.hasPending(), true);
      writer.flush();
      assert.equal(writer.hasPending(), false);
    }

    assert.deepEqual(written, [4.9, 4.9, 4.9]);

    // Extra flush when nothing is pending is a no-op
    writer.flush();
    assert.equal(written.length, 3);
  });

  test("writes after debounce delay, supports immediate preset flush, and cancels cleanly on reset", async () => {
    const written: number[] = [];
    const writer = createDebouncedWriter<number>((v) => {
      written.push(v);
    }, 25);

    writer.schedule(2.4);
    writer.schedule(2.5);
    assert.equal(written.length, 0);

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.deepEqual(written, [2.5]);
    assert.equal(writer.hasPending(), false);

    // Preset click cancels pending drag and writes immediately
    writer.schedule(3.7);
    writer.flush(2.0);
    assert.deepEqual(written, [2.5, 2.0]);
    assert.equal(writer.hasPending(), false);

    // Reset cancels pending drag so stale value never overwrites later
    writer.schedule(4.2);
    writer.cancel();
    assert.equal(writer.hasPending(), false);
    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.deepEqual(written, [2.5, 2.0]);
  });
});

describe("commitOptimisticSetting", () => {
  test("keeps optimistic update on success and rolls back cleanly on quota rejection", async () => {
    let hosts = ["vimeo.com"];

    const ok = await commitOptimisticSetting({
      nextValue: ["vimeo.com", "youtube.com"],
      getCurrent: () => hosts,
      setCurrent: (next) => {
        hosts = next;
      },
      persist: async () => {},
    });
    assert.equal(ok, true);
    assert.deepEqual(hosts, ["vimeo.com", "youtube.com"]);

    let capturedError: unknown;
    const failed = await commitOptimisticSetting({
      nextValue: ["vimeo.com", "youtube.com", "oversized.example"],
      getCurrent: () => hosts,
      setCurrent: (next) => {
        hosts = next;
      },
      persist: async () => {
        throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded");
      },
      onError: (err) => {
        capturedError = err;
      },
    });
    assert.equal(failed, false);
    assert.deepEqual(hosts, ["vimeo.com", "youtube.com"]);
    assert.equal(isStorageQuotaError(capturedError), true);
  });

  test("does not clobber a newer state update when an older write rejects", async () => {
    let hosts = ["a.example"];
    let rejectFirst!: (error: Error) => void;
    const firstPersist = new Promise<void>((_resolve, reject) => {
      rejectFirst = reject;
    });

    const firstAttempt = commitOptimisticSetting({
      nextValue: ["a.example", "b.example"],
      getCurrent: () => hosts,
      setCurrent: (next) => {
        hosts = next;
      },
      persist: () => firstPersist,
    });

    // Newer state replaces hosts before first write fails
    hosts = ["c.example"];
    rejectFirst(new Error("QUOTA_BYTES_PER_ITEM quota exceeded"));

    const saved = await firstAttempt;
    assert.equal(saved, false);
    assert.deepEqual(hosts, ["c.example"]);
  });
});

describe("ensureSettingsMigrated", () => {
  test("persists done flag on fresh install and skips sync reads on subsequent startups", async () => {
    const fake = createFakeBrowserStorage();

    await ensureSettingsMigrated(fake.api);

    assert.equal(fake.calls.localGet.length, 1);
    assert.equal(fake.calls.syncGet.length, 0);
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), true);

    // Calling again on the same API instance is a cached no-op (0 IPCs)
    fake.clearCallLog();
    await ensureSettingsMigrated(fake.api);
    assert.equal(fake.calls.localGet.length, 0);
    assert.equal(fake.calls.syncGet.length, 0);

    // Simulating a fresh SW restart with the persisted flag still does 1 local.get and 0 sync IPCs
    const restarted = createFakeBrowserStorage({
      local: Object.fromEntries(fake.localData.entries()),
    });
    await ensureSettingsMigrated(restarted.api);
    assert.equal(restarted.calls.localGet.length, 1);
    assert.equal(restarted.calls.localSet.length, 0);
    assert.equal(restarted.calls.syncGet.length, 0);
  });

  test("migrates legacy local settings in batched reads and marks migration done", async () => {
    const fake = createFakeBrowserStorage({
      local: {
        playbackSpeed: 2.5,
        keybind: "KeyD",
        showIndicator: false,
        disabledHosts: [" YouTube.COM "],
      },
    });

    await ensureSettingsMigrated(fake.api);

    assert.equal(fake.calls.localGet.length, 1);
    assert.equal(fake.calls.syncGet.length, 1);
    assert.equal(fake.syncData.get("playbackSpeed"), 2.5);
    assert.equal(fake.syncData.get("keybind"), "KeyD");
    assert.equal(fake.syncData.get("showIndicator"), false);
    assert.deepEqual(fake.syncData.get("disabledHosts"), ["youtube.com"]);
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), true);
    assert.equal(fake.localData.has("playbackSpeed"), false);
  });

  test("handles QUOTA_BYTES_PER_ITEM on oversized legacy disabledHosts without infinite retry loop", async () => {
    const oversizedHosts = Array.from({ length: 500 }, (_, i) => `host-${i}.example.com`);
    const fake = createFakeBrowserStorage({
      local: {
        playbackSpeed: 3.0,
        keybind: "KeyF",
        showIndicator: false,
        disabledHosts: oversizedHosts,
      },
      failSyncSet: (items) =>
        "disabledHosts" in items ? new Error("QUOTA_BYTES_PER_ITEM quota exceeded") : undefined,
    });

    await suppressWarningsAsync(() => ensureSettingsMigrated(fake.api));

    assert.equal(fake.syncData.get("playbackSpeed"), 3.0);
    assert.equal(fake.syncData.get("keybind"), "KeyF");
    assert.equal(fake.syncData.get("showIndicator"), false);
    assert.deepEqual(fake.localData.get("disabledHosts"), oversizedHosts);
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), true);

    // Repeated calls and simulated restarts do NOT hammer sync.set in a loop
    fake.clearCallLog();
    await ensureSettingsMigrated(fake.api);
    assert.equal(fake.calls.syncSet.length, 0);

    const restarted = createFakeBrowserStorage({
      local: Object.fromEntries(fake.localData.entries()),
      sync: Object.fromEntries(fake.syncData.entries()),
      failSyncSet: (items) =>
        "disabledHosts" in items ? new Error("QUOTA_BYTES_PER_ITEM quota exceeded") : undefined,
    });
    await ensureSettingsMigrated(restarted.api);
    assert.equal(restarted.calls.syncSet.length, 0);
    assert.equal(restarted.calls.syncGet.length, 0);
  });

  test("reads only the 4 legacy raw keys from local and ignores an unrelated activationMode key", async () => {
    const fake = createFakeBrowserStorage({
      local: {
        activationMode: "toggle",
      },
    });

    await ensureSettingsMigrated(fake.api);

    assert.equal(fake.calls.localGet.length, 1);
    assert.deepEqual(fake.calls.localGet[0], [
      MIGRATION_DONE_STORAGE_KEY,
      ...LEGACY_RAW_SETTING_KEYS,
    ]);
    assert.equal(fake.calls.syncGet.length, 0);
    assert.equal(fake.calls.syncSet.length, 0);
    assert.equal(fake.syncData.has("activationMode"), false);
    assert.equal(fake.localData.get("activationMode"), "toggle");
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), true);
  });

  test("retries cleanly after a transient non-quota error", async () => {
    const fake = createFakeBrowserStorage({
      local: { playbackSpeed: 2.5 },
      failSyncSet: () => new Error("Temporary IPC disconnect"),
    });

    await ensureSettingsMigrated(fake.api);
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), undefined);
    assert.equal(fake.localData.get("playbackSpeed"), 2.5);

    fake.setFailSyncSet(undefined);
    await ensureSettingsMigrated(fake.api);
    assert.equal(fake.syncData.get("playbackSpeed"), 2.5);
    assert.equal(fake.localData.get(MIGRATION_DONE_STORAGE_KEY), true);
  });
});

describe("isStorageQuotaError", () => {
  test("distinguishes size quota errors from transient or rate-limit errors", () => {
    assert.equal(isStorageQuotaError(new Error("QUOTA_BYTES_PER_ITEM quota exceeded")), true);
    assert.equal(isStorageQuotaError(new Error("QUOTA_BYTES quota exceeded")), true);
    assert.equal(isStorageQuotaError(new Error("QuotaExceededError")), true);
    assert.equal(
      isStorageQuotaError(
        new Error("This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota."),
      ),
      false,
    );
    assert.equal(isStorageQuotaError(new Error("storage write interrupted")), false);
    assert.equal(
      suppressWarnings(() => isStorageQuotaError(null)),
      false,
    );
  });
});
