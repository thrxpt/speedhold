import { DEFAULT_CONFIG } from "./config";
import { normalizeDisabledHosts } from "./disabled-hosts";
import {
  isStorageQuotaError,
  type LegacySettingKey,
  migrateLocalSettingsToSync,
  parseDisabledHostsSetting,
  parseKeybindSetting,
  parsePlaybackSpeedSetting,
  parseShowIndicatorSetting,
  type SettingStorageKey,
  type SettingsStorageAdapter,
} from "./storage-migration";

export interface Settings {
  playbackSpeed: number;
  keybind: string;
  showIndicator: boolean;
  disabledHosts: string[];
}

export type PartialSettings = Partial<Settings>;
export type SettingKey = keyof Settings;

export const SETTING_KEYS = [
  "playbackSpeed",
  "keybind",
  "showIndicator",
  "disabledHosts",
] as const satisfies readonly SettingKey[];

export const MIGRATION_DONE_STORAGE_KEY = "settingsMigratedToSync";
export const SPEED_WRITE_DEBOUNCE_MS = 200;

export interface StorageAreaLike {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface StorageChangeLike {
  oldValue?: unknown;
  newValue?: unknown;
}

export type StorageChangeListener = (
  changes: Record<string, StorageChangeLike>,
  areaName: string,
) => void;

export interface BrowserStorageApi {
  readonly sync: StorageAreaLike;
  readonly local: StorageAreaLike;
  readonly onChanged: {
    addListener(listener: StorageChangeListener): void;
    removeListener(listener: StorageChangeListener): void;
  };
}

export interface SettingsWatchCallbacks {
  playbackSpeed?: (speed: number) => void;
  keybind?: (keybind: string) => void;
  showIndicator?: (showIndicator: boolean) => void;
  disabledHosts?: (disabledHosts: string[]) => void;
}

export interface DebouncedWriter<T> {
  schedule(value: T): void;
  flush(value?: T): void;
  cancel(): void;
  hasPending(): boolean;
}

export interface OptimisticCommitOptions<T> {
  readonly nextValue: T;
  readonly getCurrent: () => T;
  readonly setCurrent: (value: T) => void;
  readonly persist: (value: T) => Promise<void>;
  readonly onError?: (error: unknown) => void;
}

function getDefaultStorageApi(): BrowserStorageApi {
  return browser.storage as unknown as BrowserStorageApi;
}

export function getDefaultSettings(): Settings {
  return {
    playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
    keybind: DEFAULT_CONFIG.keybind,
    showIndicator: DEFAULT_CONFIG.showIndicator,
    disabledHosts: [...DEFAULT_CONFIG.disabledHosts],
  };
}

function resolvePlaybackSpeed(raw: unknown): number {
  const parsed = parsePlaybackSpeedSetting(raw);
  return parsed.ok ? parsed.value : DEFAULT_CONFIG.playbackSpeed;
}

function resolveKeybind(raw: unknown): string {
  const parsed = parseKeybindSetting(raw);
  return parsed.ok ? parsed.value : DEFAULT_CONFIG.keybind;
}

function resolveShowIndicator(raw: unknown): boolean {
  const parsed = parseShowIndicatorSetting(raw);
  return parsed.ok ? parsed.value : DEFAULT_CONFIG.showIndicator;
}

function resolveDisabledHosts(raw: unknown): string[] {
  const parsed = parseDisabledHostsSetting(raw);
  return parsed.ok ? parsed.value : [...DEFAULT_CONFIG.disabledHosts];
}

function splitStorageKey(key: SettingStorageKey): { area: "local" | "sync"; rawKey: SettingKey } {
  if (key.startsWith("local:")) {
    return { area: "local", rawKey: key.slice("local:".length) as SettingKey };
  }
  return { area: "sync", rawKey: key.slice("sync:".length) as SettingKey };
}

export async function readSettings(
  storageApi: BrowserStorageApi = getDefaultStorageApi(),
): Promise<Settings> {
  try {
    const raw = await storageApi.sync.get([...SETTING_KEYS]);
    return {
      playbackSpeed: resolvePlaybackSpeed(raw.playbackSpeed),
      keybind: resolveKeybind(raw.keybind),
      showIndicator: resolveShowIndicator(raw.showIndicator),
      disabledHosts: resolveDisabledHosts(raw.disabledHosts),
    };
  } catch (error) {
    console.warn("SpeedHold could not read settings from sync storage.", error);
    return getDefaultSettings();
  }
}

export async function writeSettings(
  partial: PartialSettings,
  storageApi: BrowserStorageApi = getDefaultStorageApi(),
): Promise<void> {
  const payload: Record<string, unknown> = {};

  if (partial.playbackSpeed !== undefined) {
    payload.playbackSpeed = partial.playbackSpeed;
  }
  if (partial.keybind !== undefined) {
    payload.keybind = partial.keybind;
  }
  if (partial.showIndicator !== undefined) {
    payload.showIndicator = partial.showIndicator;
  }
  if (partial.disabledHosts !== undefined) {
    payload.disabledHosts = normalizeDisabledHosts(partial.disabledHosts);
  }

  if (Object.keys(payload).length === 0) return;

  await storageApi.sync.set(payload);
}

export function watchSettings(
  callbacks: SettingsWatchCallbacks,
  storageApi: BrowserStorageApi = getDefaultStorageApi(),
): () => void {
  const hasAnyCallback =
    callbacks.playbackSpeed !== undefined ||
    callbacks.keybind !== undefined ||
    callbacks.showIndicator !== undefined ||
    callbacks.disabledHosts !== undefined;
  if (!hasAnyCallback) return () => {};

  const listener: StorageChangeListener = (changes, areaName) => {
    if (areaName !== "sync") return;

    if (callbacks.playbackSpeed && "playbackSpeed" in changes) {
      callbacks.playbackSpeed(resolvePlaybackSpeed(changes.playbackSpeed.newValue));
    }
    if (callbacks.keybind && "keybind" in changes) {
      callbacks.keybind(resolveKeybind(changes.keybind.newValue));
    }
    if (callbacks.showIndicator && "showIndicator" in changes) {
      callbacks.showIndicator(resolveShowIndicator(changes.showIndicator.newValue));
    }
    if (callbacks.disabledHosts && "disabledHosts" in changes) {
      callbacks.disabledHosts(resolveDisabledHosts(changes.disabledHosts.newValue));
    }
  };

  storageApi.onChanged.addListener(listener);
  let active = true;

  return () => {
    if (!active) return;
    active = false;
    try {
      storageApi.onChanged.removeListener(listener);
    } catch {}
  };
}

export function createDebouncedWriter<T>(
  write: (value: T) => Promise<void> | void,
  delayMs = SPEED_WRITE_DEBOUNCE_MS,
): DebouncedWriter<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hasPendingValue = false;
  let pendingValue!: T;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    schedule(value) {
      pendingValue = value;
      hasPendingValue = true;
      clearTimer();
      timer = setTimeout(() => {
        timer = undefined;
        if (!hasPendingValue) return;
        const next = pendingValue;
        hasPendingValue = false;
        void write(next);
      }, delayMs);
    },
    flush(value) {
      clearTimer();
      if (value !== undefined) {
        hasPendingValue = false;
        void write(value);
        return;
      }
      if (!hasPendingValue) return;
      const next = pendingValue;
      hasPendingValue = false;
      void write(next);
    },
    cancel() {
      clearTimer();
      hasPendingValue = false;
    },
    hasPending: () => hasPendingValue,
  };
}

export async function commitOptimisticSetting<T>(
  options: OptimisticCommitOptions<T>,
): Promise<boolean> {
  const previousValue = options.getCurrent();
  options.setCurrent(options.nextValue);
  try {
    await options.persist(options.nextValue);
    return true;
  } catch (error) {
    if (options.getCurrent() === options.nextValue) {
      options.setCurrent(previousValue);
    }
    options.onError?.(error);
    return false;
  }
}

const migrationPromises = new WeakMap<BrowserStorageApi, Promise<void>>();

async function runSettingsMigration(storageApi: BrowserStorageApi): Promise<boolean> {
  const localData = await storageApi.local.get([MIGRATION_DONE_STORAGE_KEY, ...SETTING_KEYS]);
  if (localData[MIGRATION_DONE_STORAGE_KEY] === true) {
    return true;
  }

  const presentLocalKeys = SETTING_KEYS.filter(
    (key) => localData[key] !== undefined && localData[key] !== null,
  );
  if (presentLocalKeys.length === 0) {
    await storageApi.local.set({ [MIGRATION_DONE_STORAGE_KEY]: true }).catch(() => {});
    return true;
  }

  let prefetchedSync: Record<string, unknown> | null = null;
  try {
    prefetchedSync = await storageApi.sync.get([...presentLocalKeys]);
  } catch {
    prefetchedSync = null;
  }

  const quotaFailedKeys = new Set<LegacySettingKey>();
  const adapter: SettingsStorageAdapter = {
    async getItem(key) {
      const { area, rawKey } = splitStorageKey(key);
      if (area === "local") {
        return localData[rawKey] ?? null;
      }
      if (prefetchedSync !== null) {
        return prefetchedSync[rawKey] ?? null;
      }
      const result = await storageApi.sync.get(rawKey);
      return result[rawKey] ?? null;
    },
    async setItem(key, value) {
      const { area, rawKey } = splitStorageKey(key);
      try {
        await storageApi[area].set({ [rawKey]: value });
      } catch (error) {
        if (area === "sync" && isStorageQuotaError(error)) {
          quotaFailedKeys.add(`local:${rawKey}` as LegacySettingKey);
        }
        throw error;
      }
    },
    async removeItem(key) {
      const { area, rawKey } = splitStorageKey(key);
      await storageApi[area].remove(rawKey);
    },
  };

  const { failedKeys } = await migrateLocalSettingsToSync(adapter);
  if (failedKeys.length === 0) {
    await storageApi.local.set({ [MIGRATION_DONE_STORAGE_KEY]: true }).catch(() => {});
    return true;
  }

  if (quotaFailedKeys.size > 0) {
    console.warn("SpeedHold skipped migrating legacy settings that exceed sync storage quota.", [
      ...quotaFailedKeys,
    ]);
  }

  const retryableFailures = failedKeys.filter((key) => !quotaFailedKeys.has(key));
  if (retryableFailures.length === 0) {
    await storageApi.local.set({ [MIGRATION_DONE_STORAGE_KEY]: true }).catch(() => {});
    return true;
  }

  return false;
}

export function ensureSettingsMigrated(
  storageApi: BrowserStorageApi = getDefaultStorageApi(),
): Promise<void> {
  const existing = migrationPromises.get(storageApi);
  if (existing) return existing;

  const promise = runSettingsMigration(storageApi)
    .then((settled) => {
      if (!settled) {
        migrationPromises.delete(storageApi);
      }
    })
    .catch((error: unknown) => {
      migrationPromises.delete(storageApi);
      console.warn("SpeedHold could not migrate local settings to sync storage.", error);
    });

  migrationPromises.set(storageApi, promise);
  return promise;
}
