import { DEFAULT_CONFIG } from "./config";
import {
  createDisabledHostsStorage,
  createShardedSettingsStorageAdapter,
  type SyncStorageAreaLike,
  type SyncStorageChange,
  type SyncStorageChangeListener,
} from "./disabled-hosts-storage";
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

const fallbackSyncChangeListeners = new Map<
  SyncStorageChangeListener,
  (changes: Record<string, SyncStorageChange>, areaName: string) => void
>();

const browserSyncStorageArea: SyncStorageAreaLike = {
  get: (keys) => browser.storage.sync.get(keys ?? undefined),
  set: (items) => browser.storage.sync.set(items),
  remove: (keys) => browser.storage.sync.remove(keys),
  onChanged: {
    addListener(listener) {
      if (browser.storage.sync.onChanged) {
        browser.storage.sync.onChanged.addListener(listener);
        return;
      }
      const wrapped = (changes: Record<string, SyncStorageChange>, areaName: string) => {
        if (areaName === "sync") listener(changes);
      };
      fallbackSyncChangeListeners.set(listener, wrapped);
      browser.storage.onChanged.addListener(wrapped);
    },
    removeListener(listener) {
      if (browser.storage.sync.onChanged) {
        browser.storage.sync.onChanged.removeListener(listener);
        return;
      }
      const wrapped = fallbackSyncChangeListeners.get(listener);
      if (wrapped) {
        fallbackSyncChangeListeners.delete(listener);
        browser.storage.onChanged.removeListener(wrapped);
      }
    },
  },
};

export const disabledHostsStorage = createDisabledHostsStorage(browserSyncStorageArea, {
  fallback: DEFAULT_CONFIG.disabledHosts,
});

const wxtStorageAdapter: SettingsStorageAdapter = createShardedSettingsStorageAdapter(
  {
    getItem: (key) => storage.getItem<unknown>(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  },
  disabledHostsStorage,
);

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
