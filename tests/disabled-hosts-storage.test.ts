import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CHROME_SYNC_QUOTA_BYTES,
  CHROME_SYNC_QUOTA_BYTES_PER_ITEM,
  createDisabledHostsStorage,
  createShardedSettingsStorageAdapter,
  decodeDisabledHostsFromSyncRecord,
  DISABLED_HOSTS_CHUNK_BYTE_LIMIT,
  DISABLED_HOSTS_CHUNKS_KEY,
  DISABLED_HOSTS_MAX_EXTRA_CHUNKS,
  DISABLED_HOSTS_PRIMARY_KEY,
  DisabledHostsQuotaError,
  encodeDisabledHostsForSync,
  getDisabledHostsChunkKey,
  getSyncItemByteSize,
  isDisabledHostsStorageKey,
  parseDisabledHostsChunkIndex,
  type SyncStorageAreaLike,
  type SyncStorageChange,
  type SyncStorageChangeListener,
} from "../utils/disabled-hosts-storage";
import {
  migrateLocalSettingsToSync,
  type SettingStorageKey,
  type SettingsStorageAdapter,
} from "../utils/storage-migration";

interface FakeChromeSyncOptions {
  initial?: Record<string, unknown>;
  quotaBytesPerItem?: number;
  quotaBytes?: number;
  maxItems?: number;
  getDelayMs?: number;
  setDelayMs?: number;
  failNextSet?: Error;
  failNextRemove?: Error;
}

function createFakeChromeSyncArea(options: FakeChromeSyncOptions = {}) {
  const data = new Map<string, unknown>(Object.entries(options.initial ?? {}));
  const listeners = new Set<SyncStorageChangeListener>();
  const quotaBytesPerItem = options.quotaBytesPerItem ?? CHROME_SYNC_QUOTA_BYTES_PER_ITEM;
  const quotaBytes = options.quotaBytes ?? CHROME_SYNC_QUOTA_BYTES;
  const maxItems = options.maxItems ?? 512;
  let getDelayMs = options.getDelayMs ?? 0;
  let setDelayMs = options.setDelayMs ?? 0;
  let failNextSet = options.failNextSet;
  let failNextRemove = options.failNextRemove;

  let getCount = 0;
  let setCount = 0;
  let removeCount = 0;
  let onChangedEventCount = 0;

  const sleep = (ms: number) =>
    ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

  function emitChanges(changes: Record<string, SyncStorageChange>) {
    if (Object.keys(changes).length === 0) return;
    onChangedEventCount++;
    for (const listener of Array.from(listeners)) {
      listener(changes);
    }
  }

  function cloneValue<T>(value: T): T {
    return value === undefined ? value : structuredClone(value);
  }

  const area: SyncStorageAreaLike = {
    async get(keys) {
      getCount++;
      await sleep(getDelayMs);
      if (keys === null || keys === undefined) {
        const result: Record<string, unknown> = {};
        for (const [k, v] of data.entries()) {
          result[k] = cloneValue(v);
        }
        return result;
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const k of keyList) {
        if (data.has(k)) {
          result[k] = cloneValue(data.get(k));
        }
      }
      return result;
    },

    async set(items) {
      setCount++;
      await sleep(setDelayMs);
      if (failNextSet) {
        const err = failNextSet;
        failNextSet = undefined;
        throw err;
      }

      // Enforce Chrome's exact per-item and total sync quotas atomically before mutating.
      const next = new Map(data);
      for (const [k, v] of Object.entries(items)) {
        const itemBytes = getSyncItemByteSize(k, v);
        if (itemBytes > quotaBytesPerItem) {
          throw new Error(
            `QUOTA_BYTES_PER_ITEM quota exceeded for "${k}" (${itemBytes} > ${quotaBytesPerItem})`,
          );
        }
        next.set(k, cloneValue(v));
      }

      if (next.size > maxItems) {
        throw new Error(`MAX_ITEMS quota exceeded (${next.size} > ${maxItems})`);
      }

      let totalBytes = 0;
      for (const [k, v] of next.entries()) {
        totalBytes += getSyncItemByteSize(k, v);
      }
      if (totalBytes > quotaBytes) {
        throw new Error(`QUOTA_BYTES quota exceeded (${totalBytes} > ${quotaBytes})`);
      }

      const changes: Record<string, SyncStorageChange> = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = data.has(k) ? cloneValue(data.get(k)) : undefined;
        const newValue = cloneValue(v);
        data.set(k, newValue);
        changes[k] = { oldValue, newValue };
      }
      emitChanges(changes);
    },

    async remove(keys) {
      removeCount++;
      if (failNextRemove) {
        const err = failNextRemove;
        failNextRemove = undefined;
        throw err;
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, SyncStorageChange> = {};
      for (const k of keyList) {
        if (data.has(k)) {
          const oldValue = cloneValue(data.get(k));
          data.delete(k);
          changes[k] = { oldValue, newValue: undefined };
        }
      }
      emitChanges(changes);
    },

    onChanged: {
      addListener(listener) {
        listeners.add(listener);
      },
      removeListener(listener) {
        listeners.delete(listener);
      },
    },
  };

  return {
    area,
    data,
    listeners,
    get stats() {
      return { getCount, setCount, removeCount, onChangedEventCount };
    },
    resetStats() {
      getCount = 0;
      setCount = 0;
      removeCount = 0;
      onChangedEventCount = 0;
    },
    setDelays(delays: { getDelayMs?: number; setDelayMs?: number }) {
      if (delays.getDelayMs !== undefined) getDelayMs = delays.getDelayMs;
      if (delays.setDelayMs !== undefined) setDelayMs = delays.setDelayMs;
    },
    setFailNextSet(error: Error | undefined) {
      failNextSet = error;
    },
    setFailNextRemove(error: Error | undefined) {
      failNextRemove = error;
    },
    emitExternalChange(changes: Record<string, SyncStorageChange>) {
      emitChanges(changes);
    },
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(data.entries());
    },
    totalBytes(): number {
      let total = 0;
      for (const [k, v] of data.entries()) {
        total += getSyncItemByteSize(k, v);
      }
      return total;
    },
  };
}

function makeHosts(count: number, prefix = "video-site"): string[] {
  const hosts: string[] = [];
  for (let i = 0; i < count; i++) {
    hosts.push(`${prefix}-${String(i).padStart(4, "0")}.example.com`);
  }
  return hosts;
}

function flushMicrotasks(turns = 6): Promise<void> {
  let promise = Promise.resolve();
  for (let i = 0; i < turns; i++) {
    promise = promise.then(() => undefined);
  }
  return promise;
}

describe("disabled-hosts-storage key helpers & codec", () => {
  test("recognizes disabledHosts primary, manifest, and positive chunk keys only", () => {
    assert.equal(isDisabledHostsStorageKey("disabledHosts"), true);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:chunks"), true);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:1"), true);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:14"), true);

    assert.equal(isDisabledHostsStorageKey("disabledHosts:0"), false);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:01"), false);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:-1"), false);
    assert.equal(isDisabledHostsStorageKey("disabledHosts:foo"), false);
    assert.equal(isDisabledHostsStorageKey("playbackSpeed"), false);

    assert.equal(parseDisabledHostsChunkIndex("disabledHosts:1"), 1);
    assert.equal(parseDisabledHostsChunkIndex("disabledHosts:12"), 12);
    assert.equal(parseDisabledHostsChunkIndex("disabledHosts:0"), null);
    assert.equal(parseDisabledHostsChunkIndex("disabledHosts:chunks"), null);
  });

  test("uses single-item fast path for 0, 1, and 200 typical hosts with zero extra keys", () => {
    for (const count of [0, 1, 200]) {
      const hosts = makeHosts(count);
      const encoded = encodeDisabledHostsForSync(hosts);

      assert.equal(encoded.extraChunkCount, 0);
      assert.deepEqual(Object.keys(encoded.items), [DISABLED_HOSTS_PRIMARY_KEY]);
      assert.deepEqual(encoded.items[DISABLED_HOSTS_PRIMARY_KEY], hosts);
      assert.ok(
        getSyncItemByteSize(
          DISABLED_HOSTS_PRIMARY_KEY,
          encoded.items[DISABLED_HOSTS_PRIMARY_KEY],
        ) <= DISABLED_HOSTS_CHUNK_BYTE_LIMIT,
      );
      assert.deepEqual(decodeDisabledHostsFromSyncRecord(encoded.items), hosts);
    }
  });

  test("shards large lists (250, 400, 1000, 3000) with every item strictly <= 7,168 B and <= 8,192 B", () => {
    for (const count of [250, 400, 1_000, 3_000]) {
      const hosts = makeHosts(count);
      const encoded = encodeDisabledHostsForSync(hosts);

      assert.ok(encoded.extraChunkCount >= 1, `expected sharding for ${count} hosts`);
      assert.equal(encoded.items[DISABLED_HOSTS_CHUNKS_KEY], encoded.extraChunkCount);
      assert.ok(encoded.totalBytes <= CHROME_SYNC_QUOTA_BYTES);

      let measuredTotal = 0;
      for (const [key, value] of Object.entries(encoded.items)) {
        const bytes = getSyncItemByteSize(key, value);
        measuredTotal += bytes;
        assert.ok(
          bytes <= DISABLED_HOSTS_CHUNK_BYTE_LIMIT,
          `key ${key} exceeded chunk budget (${bytes} > ${DISABLED_HOSTS_CHUNK_BYTE_LIMIT})`,
        );
        assert.ok(
          bytes <= CHROME_SYNC_QUOTA_BYTES_PER_ITEM,
          `key ${key} exceeded Chrome item quota (${bytes} > ${CHROME_SYNC_QUOTA_BYTES_PER_ITEM})`,
        );
      }
      assert.equal(measuredTotal, encoded.totalBytes);
      assert.deepEqual(decodeDisabledHostsFromSyncRecord(encoded.items), hosts);
    }
  });

  test("accounts accurately for multi-byte UTF-8 and JSON-escaped host strings", () => {
    const hosts: string[] = [];
    for (let i = 0; i < 400; i++) {
      // Multi-byte UTF-8 characters (3-4 bytes each in UTF-8, 1-2 UTF-16 code units)
      hosts.push(`動画-${String(i).padStart(4, "0")}-münchen-🎬.example.com`);
    }

    const encoded = encodeDisabledHostsForSync(hosts);
    assert.ok(encoded.extraChunkCount >= 1);

    for (const [key, value] of Object.entries(encoded.items)) {
      const bytes = getSyncItemByteSize(key, value);
      assert.ok(
        bytes <= DISABLED_HOSTS_CHUNK_BYTE_LIMIT,
        `multi-byte chunk ${key} exceeded limit (${bytes} B)`,
      );
      assert.ok(bytes <= CHROME_SYNC_QUOTA_BYTES_PER_ITEM);
    }
    assert.deepEqual(decodeDisabledHostsFromSyncRecord(encoded.items), hosts);
  });

  test("throws typed DisabledHostsQuotaError when total budget or single item limit is exceeded", () => {
    const hugeHosts = makeHosts(4_000);
    assert.throws(
      () => encodeDisabledHostsForSync(hugeHosts),
      (err: unknown) =>
        err instanceof DisabledHostsQuotaError && err.reason === "total_quota_exceeded",
    );

    const oversizedHost = `${"a".repeat(8_000)}.example.com`;
    assert.throws(
      () => encodeDisabledHostsForSync([oversizedHost]),
      (err: unknown) => err instanceof DisabledHostsQuotaError && err.reason === "item_too_large",
    );
  });
});

describe("createDisabledHostsStorage integration & transitions", () => {
  test("reads legacy single-item storage in 1 get call and returns fallback when unset", async () => {
    const emptySync = createFakeChromeSyncArea();
    const emptyStorage = createDisabledHostsStorage(emptySync.area, { fallback: [] });

    assert.equal(await emptyStorage.getStoredValue(), null);
    assert.deepEqual(await emptyStorage.getValue(), []);
    assert.equal(emptySync.stats.getCount, 2);

    const legacySync = createFakeChromeSyncArea({
      initial: { [DISABLED_HOSTS_PRIMARY_KEY]: [" YouTube.COM ", "vimeo.com", "youtube.com"] },
    });
    const legacyStorage = createDisabledHostsStorage(legacySync.area);

    const loaded = await legacyStorage.getValue();
    assert.deepEqual(loaded, ["youtube.com", "vimeo.com"]);
    assert.equal(legacySync.stats.getCount, 1);
  });

  test("transitions cleanly: single-item -> sharded (250 -> 400 -> 1000 -> 3000) -> smaller -> single-item", async () => {
    const sync = createFakeChromeSyncArea();
    const hostsStorage = createDisabledHostsStorage(sync.area);

    // 1. Single-item fast path (200 hosts)
    const hosts200 = makeHosts(200);
    await hostsStorage.setValue(hosts200);
    assert.deepEqual(Object.keys(sync.snapshot()), [DISABLED_HOSTS_PRIMARY_KEY]);
    sync.resetStats();
    assert.deepEqual(await hostsStorage.getValue(), hosts200);
    assert.equal(sync.stats.getCount, 1);

    // 2. Grow through sharded tiers under strict Chrome 8 KB / 100 KB enforcement
    for (const count of [250, 400, 1_000, 3_000]) {
      const hosts = makeHosts(count);
      await hostsStorage.setValue(hosts);

      const snapshot = sync.snapshot();
      const extraChunks = snapshot[DISABLED_HOSTS_CHUNKS_KEY];
      assert.equal(typeof extraChunks, "number");
      assert.ok((extraChunks as number) >= 1);

      for (const [k, v] of Object.entries(snapshot)) {
        assert.ok(getSyncItemByteSize(k, v) <= DISABLED_HOSTS_CHUNK_BYTE_LIMIT);
      }
      assert.ok(sync.totalBytes() <= CHROME_SYNC_QUOTA_BYTES);

      sync.resetStats();
      assert.deepEqual(await hostsStorage.getValue(), hosts);
      assert.equal(sync.stats.getCount, 2); // 1 base/meta get + 1 batched chunks get
    }

    // 3. Shrink from 3,000 -> 500 hosts: stale trailing chunks must be removed
    const hosts500 = makeHosts(500);
    await hostsStorage.setValue(hosts500);
    const snapshot500 = sync.snapshot();
    const extra500 = snapshot500[DISABLED_HOSTS_CHUNKS_KEY] as number;
    assert.equal(
      Object.keys(snapshot500).length,
      extra500 + 2, // primary + manifest + 1..extra500
    );
    assert.equal(snapshot500[getDisabledHostsChunkKey(extra500 + 1)], undefined);
    assert.deepEqual(await hostsStorage.getValue(), hosts500);

    // 4. Shrink from sharded (500) back to single-item (50): all shard + manifest keys cleaned up
    const hosts50 = makeHosts(50);
    await hostsStorage.setValue(hosts50);
    assert.deepEqual(Object.keys(sync.snapshot()), [DISABLED_HOSTS_PRIMARY_KEY]);
    assert.deepEqual(await hostsStorage.getValue(), hosts50);

    // 5. removeValue clears everything cleanly
    await hostsStorage.setValue(hosts500);
    await hostsStorage.removeValue();
    assert.deepEqual(sync.snapshot(), {});
    assert.equal(await hostsStorage.getStoredValue(), null);
  });

  test("recovers from mid-shrink crash where chunks=0 sentinel and orphan chunks remain", async () => {
    const sync = createFakeChromeSyncArea({
      initial: {
        [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com", "b.com"],
        [DISABLED_HOSTS_CHUNKS_KEY]: 0,
        [getDisabledHostsChunkKey(1)]: ["stale1.com"],
        [getDisabledHostsChunkKey(2)]: ["stale2.com"],
      },
    });
    const hostsStorage = createDisabledHostsStorage(sync.area);

    // Readers immediately ignore stale chunks when manifest is 0
    assert.deepEqual(await hostsStorage.getValue(), ["a.com", "b.com"]);

    // Next write cleans up sentinel and all orphaned chunk keys
    await hostsStorage.setValue(["a.com", "b.com", "c.com"]);
    assert.deepEqual(sync.snapshot(), {
      [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com", "b.com", "c.com"],
    });
  });

  test("keeps existing stored chunks intact when total quota is exceeded (preflight and backend)", async () => {
    const sync = createFakeChromeSyncArea();
    const hostsStorage = createDisabledHostsStorage(sync.area);

    const initialHosts = makeHosts(1_000);
    await hostsStorage.setValue(initialHosts);
    const snapshotBefore = structuredClone(sync.snapshot());
    sync.resetStats();

    // Preflight rejection: never touches storage
    await assert.rejects(
      () => hostsStorage.setValue(makeHosts(4_000)),
      (err: unknown) =>
        err instanceof DisabledHostsQuotaError && err.reason === "total_quota_exceeded",
    );
    assert.equal(sync.stats.setCount, 0);
    assert.equal(sync.stats.removeCount, 0);
    assert.deepEqual(sync.snapshot(), snapshotBefore);

    // Backend QUOTA_BYTES rejection (e.g. another extension key uses remaining quota)
    sync.data.set("otherLargeKey", "x".repeat(7_500));
    sync.setFailNextSet(new Error("QUOTA_BYTES quota exceeded"));
    await assert.rejects(() => hostsStorage.setValue(makeHosts(300)), /QUOTA_BYTES/);
    assert.equal(sync.stats.removeCount, 0);
    assert.deepEqual(await hostsStorage.getValue(), initialHosts);
  });

  test("recovers gracefully from missing, corrupted, or extreme metadata chunks without throwing", async () => {
    // Missing chunk 2 + corrupted chunk 3 + mixed non-string entries
    const partialSync = createFakeChromeSyncArea({
      initial: {
        [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com", 123, null, "b.com"],
        [DISABLED_HOSTS_CHUNKS_KEY]: 4,
        [getDisabledHostsChunkKey(1)]: ["c.com"],
        // chunk 2 missing
        [getDisabledHostsChunkKey(3)]: "not-an-array",
        [getDisabledHostsChunkKey(4)]: ["d.com", "A.COM"],
      },
    });
    const partialStorage = createDisabledHostsStorage(partialSync.area);
    assert.deepEqual(await partialStorage.getValue(), ["a.com", "b.com", "c.com", "d.com"]);

    // Absurdly large manifest count is clamped safely
    const clampedSync = createFakeChromeSyncArea({
      initial: {
        [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com"],
        [DISABLED_HOSTS_CHUNKS_KEY]: 999_999_999,
        [getDisabledHostsChunkKey(1)]: ["b.com"],
        [getDisabledHostsChunkKey(DISABLED_HOSTS_MAX_EXTRA_CHUNKS + 5)]: ["unreachable.com"],
      },
    });
    const clampedStorage = createDisabledHostsStorage(clampedSync.area);
    assert.deepEqual(await clampedStorage.getValue(), ["a.com", "b.com"]);

    // Missing primary key while shard chunks exist
    const missingPrimarySync = createFakeChromeSyncArea({
      initial: {
        [DISABLED_HOSTS_CHUNKS_KEY]: 1,
        [getDisabledHostsChunkKey(1)]: ["survivor.com"],
      },
    });
    const missingPrimaryStorage = createDisabledHostsStorage(missingPrimarySync.area);
    assert.deepEqual(await missingPrimaryStorage.getValue(), ["survivor.com"]);

    // Malformed manifest string cleaned up on next single-item write
    const malformedMetaSync = createFakeChromeSyncArea({
      initial: {
        [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com"],
        [DISABLED_HOSTS_CHUNKS_KEY]: "corrupt",
      },
    });
    const malformedMetaStorage = createDisabledHostsStorage(malformedMetaSync.area);
    assert.deepEqual(await malformedMetaStorage.getValue(), ["a.com"]);
    await malformedMetaStorage.setValue(["a.com", "b.com"]);
    assert.deepEqual(malformedMetaSync.snapshot(), {
      [DISABLED_HOSTS_PRIMARY_KEY]: ["a.com", "b.com"],
    });
  });

  test("watch fires once per multi-chunk write and once per sharded-to-single shrink, ignoring unrelated keys", async () => {
    const sync = createFakeChromeSyncArea();
    const hostsStorage = createDisabledHostsStorage(sync.area);
    const observed: string[][] = [];

    const unwatch = hostsStorage.watch((hosts) => {
      observed.push(hosts);
    });

    // Unrelated sync key change triggers 0 reads and 0 callbacks
    sync.resetStats();
    await sync.area.set({ playbackSpeed: 2.5 });
    await flushMicrotasks();
    assert.equal(sync.stats.getCount, 0);
    assert.equal(observed.length, 0);

    // Multi-chunk write (1,000 hosts across 5 chunks) -> 1 notification
    const hosts1000 = makeHosts(1_000);
    await hostsStorage.setValue(hosts1000);
    await flushMicrotasks();
    assert.equal(observed.length, 1);
    assert.deepEqual(observed[0], hosts1000);

    // Shrink from 1,000 hosts (5 chunks) -> 20 hosts (single item, set + remove) -> 1 notification
    const hosts20 = makeHosts(20);
    await hostsStorage.setValue(hosts20);
    await flushMicrotasks();
    assert.equal(observed.length, 2);
    assert.deepEqual(observed[1], hosts20);

    unwatch();

    // No notifications after unwatch
    await hostsStorage.setValue(makeHosts(5));
    await flushMicrotasks();
    assert.equal(observed.length, 2);
  });

  test("handles slow storage and overlapping writes without stale watcher emissions", async () => {
    const sync = createFakeChromeSyncArea({ getDelayMs: 15, setDelayMs: 5 });
    const hostsStorage = createDisabledHostsStorage(sync.area);
    const observed: string[][] = [];

    const unwatch = hostsStorage.watch((hosts) => {
      observed.push(hosts);
    });

    // Trigger two writes back-to-back while get is slow
    const write1 = hostsStorage.setValue(["first.com"]);
    const write2 = hostsStorage.setValue(["first.com", "second.com"]);
    await Promise.all([write1, write2]);

    // Wait for slow watcher get to finish
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.ok(observed.length >= 1);
    assert.deepEqual(observed[observed.length - 1], ["first.com", "second.com"]);

    // Trigger an update and unwatch immediately while slow get is in flight
    const countBefore = observed.length;
    await hostsStorage.setValue(["third.com"]);
    unwatch();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(observed.length, countBefore);
  });

  test("a failed write does not poison subsequent queued writes", async () => {
    const sync = createFakeChromeSyncArea();
    const hostsStorage = createDisabledHostsStorage(sync.area);

    const p1 = hostsStorage.setValue(makeHosts(4_000));
    const p2 = hostsStorage.setValue(["recovered.com"]);

    await assert.rejects(() => p1, DisabledHostsQuotaError);
    await p2;
    assert.deepEqual(await hostsStorage.getValue(), ["recovered.com"]);
  });
});

describe("sharded legacy migration (500 and 2,000 hosts)", () => {
  function createCombinedLocalAndSync(initialLocal: Record<string, unknown> = {}) {
    const localData = new Map<string, unknown>(Object.entries(initialLocal));
    const sync = createFakeChromeSyncArea();
    const hostsStorage = createDisabledHostsStorage(sync.area);

    const baseAdapter: SettingsStorageAdapter = {
      async getItem(key: SettingStorageKey) {
        if (key.startsWith("local:")) {
          const rawKey = key.slice(6);
          return localData.has(rawKey) ? localData.get(rawKey) : null;
        }
        const rawKey = key.slice(5);
        const result = await sync.area.get(rawKey);
        return result[rawKey] ?? null;
      },
      async setItem(key: SettingStorageKey, value: unknown) {
        if (key.startsWith("local:")) {
          localData.set(key.slice(6), value);
          return;
        }
        await sync.area.set({ [key.slice(5)]: value });
      },
      async removeItem(key: SettingStorageKey) {
        if (key.startsWith("local:")) {
          localData.delete(key.slice(6));
          return;
        }
        await sync.area.remove(key.slice(5));
      },
    };

    const adapter = createShardedSettingsStorageAdapter(baseAdapter, hostsStorage);
    return { localData, sync, hostsStorage, adapter };
  }

  for (const count of [500, 2_000]) {
    test(`migrates ${count} legacy local:disabledHosts into sharded sync storage in one pass with 0 retries`, async () => {
      const legacyHosts = makeHosts(count);
      const env = createCombinedLocalAndSync({
        playbackSpeed: 2.5,
        keybind: "KeyD",
        showIndicator: false,
        disabledHosts: legacyHosts,
      });

      const first = await migrateLocalSettingsToSync(env.adapter);
      assert.deepEqual(first, { failedKeys: [] });
      assert.equal(env.localData.size, 0);
      assert.deepEqual(await env.hostsStorage.getValue(), legacyHosts);

      // Verify every written sync item obeys Chrome's 8,192 B item limit
      for (const [k, v] of env.sync.data.entries()) {
        assert.ok(getSyncItemByteSize(k, v) <= CHROME_SYNC_QUOTA_BYTES_PER_ITEM);
      }
      assert.ok(env.sync.totalBytes() <= CHROME_SYNC_QUOTA_BYTES);

      // Second pass is a pure no-op (0 sync reads, writes, or deletes)
      env.sync.resetStats();
      const second = await migrateLocalSettingsToSync(env.adapter);
      assert.deepEqual(second, { failedKeys: [] });
      assert.equal(env.sync.stats.getCount, 0);
      assert.equal(env.sync.stats.setCount, 0);
      assert.equal(env.sync.stats.removeCount, 0);
    });
  }

  test("preserves existing sharded sync disabledHosts during migration and removes stale legacy key", async () => {
    const syncedHosts = makeHosts(600, "synced-site");
    const legacyHosts = makeHosts(400, "stale-site");
    const env = createCombinedLocalAndSync({
      disabledHosts: legacyHosts,
    });

    await env.hostsStorage.setValue(syncedHosts);
    env.sync.resetStats();

    const result = await migrateLocalSettingsToSync(env.adapter);
    assert.deepEqual(result, { failedKeys: [] });
    assert.equal(env.localData.has("disabledHosts"), false);
    assert.equal(env.sync.stats.setCount, 0);
    assert.deepEqual(await env.hostsStorage.getValue(), syncedHosts);
  });
});
