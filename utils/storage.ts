import { DEFAULT_CONFIG } from "./config";
import {
  migrateLocalSettingsToSync,
  type SettingsStorageAdapter,
  SYNC_SETTING_KEYS,
} from "./storage-migration";

export const playbackSpeedStorage = storage.defineItem<number>(SYNC_SETTING_KEYS.playbackSpeed, {
  fallback: DEFAULT_CONFIG.playbackSpeed,
});

export const keybindStorage = storage.defineItem<string>(SYNC_SETTING_KEYS.keybind, {
  fallback: DEFAULT_CONFIG.keybind,
});

export const showIndicatorStorage = storage.defineItem<boolean>(SYNC_SETTING_KEYS.showIndicator, {
  fallback: DEFAULT_CONFIG.showIndicator,
});

export const disabledHostsStorage = storage.defineItem<string[]>(SYNC_SETTING_KEYS.disabledHosts, {
  fallback: DEFAULT_CONFIG.disabledHosts,
});

const wxtStorageAdapter: SettingsStorageAdapter = {
  getItem: (key) => storage.getItem<unknown>(key),
  setItem: (key, value) => storage.setItem(key, value),
  removeItem: (key) => storage.removeItem(key),
};

let migrationPromise: Promise<void> | undefined;

export function ensureSettingsMigrated(): Promise<void> {
  migrationPromise ??= migrateLocalSettingsToSync(wxtStorageAdapter)
    .then(({ failedKeys }) => {
      if (failedKeys.length > 0) {
        migrationPromise = undefined;
      }
    })
    .catch((error: unknown) => {
      migrationPromise = undefined;
      console.warn("SpeedHold could not migrate local settings to sync storage.", error);
    });
  return migrationPromise;
}
