import {
  type ParseResult,
  parseDisabledHostsSetting,
  parseKeybindSetting,
  parsePlaybackSpeedSetting,
  parseShowIndicatorSetting,
} from "./settings-schema";

export const LEGACY_RAW_SETTING_KEYS = [
  "playbackSpeed",
  "keybind",
  "showIndicator",
  "disabledHosts",
] as const;

export const LEGACY_SETTING_KEYS = {
  playbackSpeed: "local:playbackSpeed",
  keybind: "local:keybind",
  showIndicator: "local:showIndicator",
  disabledHosts: "local:disabledHosts",
} as const;

export const SYNC_SETTING_KEYS = {
  playbackSpeed: "sync:playbackSpeed",
  keybind: "sync:keybind",
  showIndicator: "sync:showIndicator",
  disabledHosts: "sync:disabledHosts",
} as const;

export type LegacySettingKey = (typeof LEGACY_SETTING_KEYS)[keyof typeof LEGACY_SETTING_KEYS];
export type SyncSettingKey = (typeof SYNC_SETTING_KEYS)[keyof typeof SYNC_SETTING_KEYS];
export type SettingStorageKey = LegacySettingKey | SyncSettingKey;

export interface SettingsStorageAdapter {
  getItem: (key: SettingStorageKey) => Promise<unknown>;
  setItem: (key: SettingStorageKey, value: unknown) => Promise<void>;
  removeItem: (key: SettingStorageKey) => Promise<void>;
}

export interface SettingsMigrationResult {
  failedKeys: LegacySettingKey[];
}

interface SettingMigrationEntry {
  localKey: LegacySettingKey;
  syncKey: SyncSettingKey;
  parse: (value: unknown) => ParseResult<unknown>;
}

export function isStorageQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /QUOTA_BYTES(?:_PER_ITEM)?|QuotaExceededError|quota exceeded/i.test(message);
}

export const SETTING_MIGRATIONS: readonly SettingMigrationEntry[] = [
  {
    localKey: LEGACY_SETTING_KEYS.playbackSpeed,
    syncKey: SYNC_SETTING_KEYS.playbackSpeed,
    parse: parsePlaybackSpeedSetting,
  },
  {
    localKey: LEGACY_SETTING_KEYS.keybind,
    syncKey: SYNC_SETTING_KEYS.keybind,
    parse: parseKeybindSetting,
  },
  {
    localKey: LEGACY_SETTING_KEYS.showIndicator,
    syncKey: SYNC_SETTING_KEYS.showIndicator,
    parse: parseShowIndicatorSetting,
  },
  {
    localKey: LEGACY_SETTING_KEYS.disabledHosts,
    syncKey: SYNC_SETTING_KEYS.disabledHosts,
    parse: parseDisabledHostsSetting,
  },
];

async function migrateSetting(
  adapter: SettingsStorageAdapter,
  entry: SettingMigrationEntry,
): Promise<LegacySettingKey | null> {
  try {
    const localValue = await adapter.getItem(entry.localKey);
    if (localValue === null || localValue === undefined) {
      return null;
    }

    const syncValue = await adapter.getItem(entry.syncKey);
    if (syncValue === null || syncValue === undefined) {
      const parsed = entry.parse(localValue);
      if (parsed.ok) {
        await adapter.setItem(entry.syncKey, parsed.value);
      }
    }

    await adapter.removeItem(entry.localKey);
    return null;
  } catch {
    return entry.localKey;
  }
}

export async function migrateLocalSettingsToSync(
  adapter: SettingsStorageAdapter,
): Promise<SettingsMigrationResult> {
  const results = await Promise.all(
    SETTING_MIGRATIONS.map((entry) => migrateSetting(adapter, entry)),
  );
  return {
    failedKeys: results.filter((key): key is LegacySettingKey => key !== null),
  };
}
