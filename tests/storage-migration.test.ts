import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  LEGACY_RAW_SETTING_KEYS,
  LEGACY_SETTING_KEYS,
  migrateLocalSettingsToSync,
  type SettingStorageKey,
  type SettingsStorageAdapter,
  SYNC_SETTING_KEYS,
} from "../utils/storage-migration";

interface FakeStorageOptions {
  initial?: Partial<Record<SettingStorageKey, unknown>>;
  failGet?: Partial<Record<SettingStorageKey, Error>>;
  failSet?: Partial<Record<SettingStorageKey, Error>>;
  failRemove?: Partial<Record<SettingStorageKey, Error>>;
}

function createFakeStorage(options: FakeStorageOptions = {}) {
  const data = new Map<SettingStorageKey, unknown>();
  for (const [key, value] of Object.entries(options.initial ?? {})) {
    if (value !== undefined) {
      data.set(key as SettingStorageKey, value);
    }
  }

  const getCalls: SettingStorageKey[] = [];
  const setCalls: Array<{ key: SettingStorageKey; value: unknown }> = [];
  const removeCalls: SettingStorageKey[] = [];
  const failGet = new Map<SettingStorageKey, Error>(
    Object.entries(options.failGet ?? {}) as Array<[SettingStorageKey, Error]>,
  );
  const failSet = new Map<SettingStorageKey, Error>(
    Object.entries(options.failSet ?? {}) as Array<[SettingStorageKey, Error]>,
  );
  const failRemove = new Map<SettingStorageKey, Error>(
    Object.entries(options.failRemove ?? {}) as Array<[SettingStorageKey, Error]>,
  );

  const adapter: SettingsStorageAdapter = {
    async getItem(key) {
      getCalls.push(key);
      const error = failGet.get(key);
      if (error) throw error;
      return data.has(key) ? data.get(key) : null;
    },
    async setItem(key, value) {
      setCalls.push({ key, value });
      const error = failSet.get(key);
      if (error) throw error;
      data.set(key, value);
    },
    async removeItem(key) {
      removeCalls.push(key);
      const error = failRemove.get(key);
      if (error) throw error;
      data.delete(key);
    },
  };

  return {
    adapter,
    data,
    getCalls,
    setCalls,
    removeCalls,
    failGet,
    failSet,
    failRemove,
    snapshot() {
      return Object.fromEntries(data.entries());
    },
    clearCallLog() {
      getCalls.length = 0;
      setCalls.length = 0;
      removeCalls.length = 0;
    },
  };
}

describe("migrateLocalSettingsToSync", () => {
  test("freezes LEGACY_RAW_SETTING_KEYS to the four historical setting keys", () => {
    assert.deepEqual(
      [...LEGACY_RAW_SETTING_KEYS],
      ["playbackSpeed", "keybind", "showIndicator", "disabledHosts"],
    );
  });

  test("migrates all four legacy local settings into empty sync storage and removes local keys", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 2.5,
        [LEGACY_SETTING_KEYS.keybind]: "  KeyD  ",
        [LEGACY_SETTING_KEYS.showIndicator]: false,
        [LEGACY_SETTING_KEYS.disabledHosts]: [
          " YouTube.COM ",
          "",
          "example.com",
          "youtube.com",
          "   ",
        ],
      },
    });

    const result = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(result, { failedKeys: [] });
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 2.5,
      [SYNC_SETTING_KEYS.keybind]: "KeyD",
      [SYNC_SETTING_KEYS.showIndicator]: false,
      [SYNC_SETTING_KEYS.disabledHosts]: ["youtube.com", "example.com"],
    });
  });

  test("preserves existing sync values including falsy ones while removing stale local keys", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 3.5,
        [LEGACY_SETTING_KEYS.keybind]: "KeyJ",
        [LEGACY_SETTING_KEYS.showIndicator]: true,
        [LEGACY_SETTING_KEYS.disabledHosts]: ["stale.example"],
        [SYNC_SETTING_KEYS.playbackSpeed]: 1.5,
        [SYNC_SETTING_KEYS.keybind]: "KeyK",
        [SYNC_SETTING_KEYS.showIndicator]: false,
        [SYNC_SETTING_KEYS.disabledHosts]: [],
      },
    });

    const result = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(result, { failedKeys: [] });
    assert.deepEqual(fake.setCalls, []);
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 1.5,
      [SYNC_SETTING_KEYS.keybind]: "KeyK",
      [SYNC_SETTING_KEYS.showIndicator]: false,
      [SYNC_SETTING_KEYS.disabledHosts]: [],
    });
  });

  test("migrates only missing sync keys during a partial migration", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 4,
        [LEGACY_SETTING_KEYS.keybind]: "Space",
        [LEGACY_SETTING_KEYS.showIndicator]: false,
        [LEGACY_SETTING_KEYS.disabledHosts]: ["old.example"],
        [SYNC_SETTING_KEYS.playbackSpeed]: 2,
        [SYNC_SETTING_KEYS.disabledHosts]: ["synced.example"],
      },
    });

    const result = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(result, { failedKeys: [] });
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 2,
      [SYNC_SETTING_KEYS.keybind]: "Space",
      [SYNC_SETTING_KEYS.showIndicator]: false,
      [SYNC_SETTING_KEYS.disabledHosts]: ["synced.example"],
    });
    assert.deepEqual(
      fake.setCalls.map((call) => call.key).sort(),
      [SYNC_SETTING_KEYS.keybind, SYNC_SETTING_KEYS.showIndicator].sort(),
    );
  });

  test("is idempotent and performs no sync reads, writes, or deletes on the second pass", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 2,
        [LEGACY_SETTING_KEYS.keybind]: "KeyS",
        [LEGACY_SETTING_KEYS.showIndicator]: true,
        [LEGACY_SETTING_KEYS.disabledHosts]: ["example.com"],
      },
    });

    const first = await migrateLocalSettingsToSync(fake.adapter);
    const afterFirst = fake.snapshot();
    fake.clearCallLog();

    const second = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(first, { failedKeys: [] });
    assert.deepEqual(second, { failedKeys: [] });
    assert.deepEqual(fake.snapshot(), afterFirst);
    assert.deepEqual(fake.setCalls, []);
    assert.deepEqual(fake.removeCalls, []);
    assert.deepEqual(
      fake.getCalls.filter((key) => key.startsWith("sync:")),
      [],
    );
  });

  test("does nothing when neither local nor sync storage contains settings", async () => {
    const fake = createFakeStorage();

    const result = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(result, { failedKeys: [] });
    assert.deepEqual(fake.snapshot(), {});
    assert.deepEqual(fake.setCalls, []);
    assert.deepEqual(fake.removeCalls, []);
  });

  test("preserves failed local key on quota error, migrates other keys, and converges on retry", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 3,
        [LEGACY_SETTING_KEYS.keybind]: "KeyF",
        [LEGACY_SETTING_KEYS.showIndicator]: false,
        [LEGACY_SETTING_KEYS.disabledHosts]: ["Example.COM"],
      },
      failSet: {
        [SYNC_SETTING_KEYS.disabledHosts]: new Error("QUOTA_BYTES_PER_ITEM quota exceeded"),
      },
    });

    const first = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(first, { failedKeys: [LEGACY_SETTING_KEYS.disabledHosts] });
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 3,
      [SYNC_SETTING_KEYS.keybind]: "KeyF",
      [SYNC_SETTING_KEYS.showIndicator]: false,
      [LEGACY_SETTING_KEYS.disabledHosts]: ["Example.COM"],
    });

    fake.failSet.delete(SYNC_SETTING_KEYS.disabledHosts);
    fake.clearCallLog();

    const second = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(second, { failedKeys: [] });
    assert.deepEqual(fake.setCalls, [
      { key: SYNC_SETTING_KEYS.disabledHosts, value: ["example.com"] },
    ]);
    assert.deepEqual(fake.removeCalls, [LEGACY_SETTING_KEYS.disabledHosts]);
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 3,
      [SYNC_SETTING_KEYS.keybind]: "KeyF",
      [SYNC_SETTING_KEYS.showIndicator]: false,
      [SYNC_SETTING_KEYS.disabledHosts]: ["example.com"],
    });
  });

  test("recovers cleanly when removeItem fails after sync write and respects newer sync updates", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 2.5,
      },
      failRemove: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: new Error("storage write interrupted"),
      },
    });

    const first = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(first, { failedKeys: [LEGACY_SETTING_KEYS.playbackSpeed] });
    assert.equal(fake.data.get(SYNC_SETTING_KEYS.playbackSpeed), 2.5);
    assert.equal(fake.data.get(LEGACY_SETTING_KEYS.playbackSpeed), 2.5);

    fake.failRemove.delete(LEGACY_SETTING_KEYS.playbackSpeed);
    fake.data.set(SYNC_SETTING_KEYS.playbackSpeed, 4);
    fake.clearCallLog();

    const second = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(second, { failedKeys: [] });
    assert.deepEqual(fake.setCalls, []);
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 4,
    });
  });

  test("isolates getItem failures per key without rejecting or losing the local key", async () => {
    const fake = createFakeStorage({
      initial: {
        [LEGACY_SETTING_KEYS.playbackSpeed]: 2,
        [LEGACY_SETTING_KEYS.keybind]: "KeyH",
      },
      failGet: {
        [LEGACY_SETTING_KEYS.keybind]: new Error("transient read error"),
      },
    });

    const result = await migrateLocalSettingsToSync(fake.adapter);

    assert.deepEqual(result, { failedKeys: [LEGACY_SETTING_KEYS.keybind] });
    assert.deepEqual(fake.snapshot(), {
      [SYNC_SETTING_KEYS.playbackSpeed]: 2,
      [LEGACY_SETTING_KEYS.keybind]: "KeyH",
    });
  });

  test("skips invalid playbackSpeed values, cleans up legacy keys, and accepts bounds 1 and 5", async () => {
    const invalidSpeeds: unknown[] = [
      0.9,
      5.1,
      0,
      -2,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "2",
      true,
    ];
    for (const value of invalidSpeeds) {
      const fake = createFakeStorage({
        initial: { [LEGACY_SETTING_KEYS.playbackSpeed]: value },
      });

      const result = await migrateLocalSettingsToSync(fake.adapter);

      assert.deepEqual(result, { failedKeys: [] }, `expected no failure for ${String(value)}`);
      assert.deepEqual(fake.setCalls, [], `expected no sync write for ${String(value)}`);
      assert.deepEqual(fake.snapshot(), {}, `expected local cleanup for ${String(value)}`);
    }

    for (const validSpeed of [1, 5]) {
      const fake = createFakeStorage({
        initial: { [LEGACY_SETTING_KEYS.playbackSpeed]: validSpeed },
      });

      const result = await migrateLocalSettingsToSync(fake.adapter);

      assert.deepEqual(result, { failedKeys: [] });
      assert.deepEqual(fake.snapshot(), { [SYNC_SETTING_KEYS.playbackSpeed]: validSpeed });
    }
  });

  test("skips invalid keybind, showIndicator, and disabledHosts values while cleaning up local keys", async () => {
    const invalidCases: Array<{ key: SettingStorageKey; values: unknown[] }> = [
      { key: LEGACY_SETTING_KEYS.keybind, values: ["", "   ", 123, false, {}] },
      { key: LEGACY_SETTING_KEYS.showIndicator, values: ["true", 1, 0, {}] },
      {
        key: LEGACY_SETTING_KEYS.disabledHosts,
        values: ["youtube.com", 123, ["youtube.com", 42], [null]],
      },
    ];

    for (const { key, values } of invalidCases) {
      for (const value of values) {
        const fake = createFakeStorage({
          initial: { [key]: value },
        });

        const result = await migrateLocalSettingsToSync(fake.adapter);

        assert.deepEqual(result, { failedKeys: [] }, `expected no failure for ${key}`);
        assert.deepEqual(fake.setCalls, [], `expected no sync write for ${key}`);
        assert.deepEqual(fake.snapshot(), {}, `expected local cleanup for ${key}`);
      }
    }

    const emptyHostsFake = createFakeStorage({
      initial: { [LEGACY_SETTING_KEYS.disabledHosts]: [] },
    });
    const emptyHostsResult = await migrateLocalSettingsToSync(emptyHostsFake.adapter);

    assert.deepEqual(emptyHostsResult, { failedKeys: [] });
    assert.deepEqual(emptyHostsFake.snapshot(), { [SYNC_SETTING_KEYS.disabledHosts]: [] });
  });
});
