import { normalizeDisabledHosts } from "./disabled-hosts";
import { type SettingsStorageAdapter, SYNC_SETTING_KEYS } from "./storage-migration";

export const DISABLED_HOSTS_PRIMARY_KEY = "disabledHosts";
export const DISABLED_HOSTS_CHUNKS_KEY = "disabledHosts:chunks";
export const DISABLED_HOSTS_CHUNK_KEY_PREFIX = "disabledHosts:";

export const CHROME_SYNC_QUOTA_BYTES_PER_ITEM = 8_192;
export const CHROME_SYNC_QUOTA_BYTES = 102_400;

/**
 * Per-item UTF-8 byte ceiling (key + JSON value), leaving 1 KiB headroom below
 * Chrome's 8,192 B `QUOTA_BYTES_PER_ITEM` limit.
 */
export const DISABLED_HOSTS_CHUNK_BYTE_LIMIT = 7_168;

/**
 * Total UTF-8 byte budget reserved for disabled hosts across all sync keys,
 * leaving 2 KiB headroom below Chrome's 102,400 B `QUOTA_BYTES` limit for the
 * other small settings (`playbackSpeed`, `keybind`, `showIndicator`,
 * `activationMode`) and transient shrink overlap.
 */
export const DISABLED_HOSTS_TOTAL_BYTE_BUDGET = 100_352;

/**
 * Hard ceiling on extra chunk indices to prevent corrupted metadata from
 * causing unbounded key generation on read.
 */
export const DISABLED_HOSTS_MAX_EXTRA_CHUNKS = 64;

const CHUNK_INDEX_PATTERN = /^[1-9]\d*$/;
const textEncoder = new TextEncoder();

export type DisabledHostsQuotaReason = "item_too_large" | "total_quota_exceeded";

export class DisabledHostsQuotaError extends Error {
  readonly reason: DisabledHostsQuotaReason;
  readonly byteSize: number;
  readonly byteLimit: number;

  constructor(reason: DisabledHostsQuotaReason, byteSize: number, byteLimit: number) {
    const message =
      reason === "item_too_large"
        ? `Disabled host entry (${byteSize} B) exceeds sync item budget (${byteLimit} B).`
        : `Disabled hosts (${byteSize} B) exceed sync storage budget (${byteLimit} B).`;
    super(message);
    this.name = "DisabledHostsQuotaError";
    this.reason = reason;
    this.byteSize = byteSize;
    this.byteLimit = byteLimit;
  }
}

export interface DisabledHostsCodecOptions {
  chunkByteLimit?: number;
  totalByteBudget?: number;
}

export interface EncodedDisabledHostsSync {
  items: Record<string, string[] | number>;
  extraChunkCount: number;
  totalBytes: number;
  normalizedHosts: string[];
}

export interface SyncStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export type SyncStorageChangeListener = (changes: Record<string, SyncStorageChange>) => void;

export interface SyncStorageAreaLike {
  get: (keys?: string | string[] | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  onChanged: {
    addListener: (listener: SyncStorageChangeListener) => void;
    removeListener: (listener: SyncStorageChangeListener) => void;
  };
}

export interface DisabledHostsStorageOptions extends DisabledHostsCodecOptions {
  fallback?: readonly string[];
}

export interface DisabledHostsStorage {
  getStoredValue: () => Promise<string[] | null>;
  getValue: () => Promise<string[]>;
  setValue: (hosts: readonly string[]) => Promise<void>;
  removeValue: () => Promise<void>;
  watch: (callback: (hosts: string[]) => void) => () => void;
}

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function getSyncItemByteSize(key: string, value: unknown): number {
  return utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value));
}

export function getDisabledHostsChunkKey(chunkIndex: number): string {
  return `${DISABLED_HOSTS_CHUNK_KEY_PREFIX}${chunkIndex}`;
}

export function parseDisabledHostsChunkIndex(key: string): number | null {
  if (!key.startsWith(DISABLED_HOSTS_CHUNK_KEY_PREFIX)) return null;
  const suffix = key.slice(DISABLED_HOSTS_CHUNK_KEY_PREFIX.length);
  if (!CHUNK_INDEX_PATTERN.test(suffix)) return null;
  const parsed = Number(suffix);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isDisabledHostsStorageKey(key: string): boolean {
  return (
    key === DISABLED_HOSTS_PRIMARY_KEY ||
    key === DISABLED_HOSTS_CHUNKS_KEY ||
    parseDisabledHostsChunkIndex(key) !== null
  );
}

function parseExtraChunkCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return 0;
  }
  return Math.min(raw, DISABLED_HOSTS_MAX_EXTRA_CHUNKS);
}

function extractValidHostStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const hosts: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      hosts.push(entry);
    }
  }
  return hosts;
}

function areHostListsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function buildChunkKeyRange(startIndex: number, endIndex: number): string[] {
  const keys: string[] = [];
  for (let i = startIndex; i <= endIndex; i++) {
    keys.push(getDisabledHostsChunkKey(i));
  }
  return keys;
}

export function encodeDisabledHostsForSync(
  hosts: readonly string[],
  options: DisabledHostsCodecOptions = {},
): EncodedDisabledHostsSync {
  const chunkByteLimit = options.chunkByteLimit ?? DISABLED_HOSTS_CHUNK_BYTE_LIMIT;
  const totalByteBudget = options.totalByteBudget ?? DISABLED_HOSTS_TOTAL_BYTE_BUDGET;
  const normalizedHosts = normalizeDisabledHosts(hosts);

  const chunks: Array<{ key: string; hosts: string[]; bytes: number }> = [];
  let currentKey = DISABLED_HOSTS_PRIMARY_KEY;
  let currentKeyBytes = utf8ByteLength(currentKey);
  let currentHosts: string[] = [];
  let currentArrayBytes = 2; // "[]"

  for (const host of normalizedHosts) {
    const encodedHostBytes = utf8ByteLength(JSON.stringify(host));
    const addedBytes = currentHosts.length === 0 ? encodedHostBytes : 1 + encodedHostBytes;

    if (currentKeyBytes + currentArrayBytes + addedBytes <= chunkByteLimit) {
      currentHosts.push(host);
      currentArrayBytes += addedBytes;
      continue;
    }

    if (currentHosts.length === 0) {
      throw new DisabledHostsQuotaError(
        "item_too_large",
        currentKeyBytes + 2 + encodedHostBytes,
        chunkByteLimit,
      );
    }

    chunks.push({
      key: currentKey,
      hosts: currentHosts,
      bytes: currentKeyBytes + currentArrayBytes,
    });

    const nextIndex = chunks.length;
    currentKey = getDisabledHostsChunkKey(nextIndex);
    currentKeyBytes = utf8ByteLength(currentKey);
    const singleHostItemBytes = currentKeyBytes + 2 + encodedHostBytes;
    if (singleHostItemBytes > chunkByteLimit) {
      throw new DisabledHostsQuotaError("item_too_large", singleHostItemBytes, chunkByteLimit);
    }

    currentHosts = [host];
    currentArrayBytes = 2 + encodedHostBytes;
  }

  chunks.push({
    key: currentKey,
    hosts: currentHosts,
    bytes: currentKeyBytes + currentArrayBytes,
  });

  const extraChunkCount = chunks.length - 1;
  const items: Record<string, string[] | number> = {};
  let totalBytes = 0;

  for (const chunk of chunks) {
    items[chunk.key] = chunk.hosts;
    totalBytes += chunk.bytes;
  }

  if (extraChunkCount > 0) {
    items[DISABLED_HOSTS_CHUNKS_KEY] = extraChunkCount;
    totalBytes += getSyncItemByteSize(DISABLED_HOSTS_CHUNKS_KEY, extraChunkCount);
  }

  if (extraChunkCount > DISABLED_HOSTS_MAX_EXTRA_CHUNKS || totalBytes > totalByteBudget) {
    throw new DisabledHostsQuotaError("total_quota_exceeded", totalBytes, totalByteBudget);
  }

  return {
    items,
    extraChunkCount,
    totalBytes,
    normalizedHosts,
  };
}

export function decodeDisabledHostsFromSyncRecord(
  record: Record<string, unknown>,
): string[] | null {
  const primaryValue = record[DISABLED_HOSTS_PRIMARY_KEY];
  const hasPrimary = primaryValue !== undefined && primaryValue !== null;
  const extraChunkCount = parseExtraChunkCount(record[DISABLED_HOSTS_CHUNKS_KEY]);

  if (!hasPrimary && extraChunkCount === 0) {
    return null;
  }

  const hosts = extractValidHostStrings(primaryValue);
  for (let i = 1; i <= extraChunkCount; i++) {
    const chunkHosts = extractValidHostStrings(record[getDisabledHostsChunkKey(i)]);
    for (const host of chunkHosts) {
      hosts.push(host);
    }
  }

  return normalizeDisabledHosts(hosts);
}

export function createDisabledHostsStorage(
  area: SyncStorageAreaLike,
  options: DisabledHostsStorageOptions = {},
): DisabledHostsStorage {
  const fallback = options.fallback ?? [];
  const codecOptions: DisabledHostsCodecOptions = {
    chunkByteLimit: options.chunkByteLimit,
    totalByteBudget: options.totalByteBudget,
  };

  let writeQueue: Promise<void> = Promise.resolve();

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = writeQueue.then(task, task);
    writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function findOrphanedChunkKeys(minChunkIndex: number): Promise<string[]> {
    const all = await area.get(null);
    const orphaned: string[] = [];
    for (const key of Object.keys(all)) {
      const index = parseDisabledHostsChunkIndex(key);
      if (index !== null && index >= minChunkIndex) {
        orphaned.push(key);
      }
    }
    return orphaned;
  }

  async function getStoredValue(): Promise<string[] | null> {
    const base = await area.get([DISABLED_HOSTS_PRIMARY_KEY, DISABLED_HOSTS_CHUNKS_KEY]);
    const primaryValue = base[DISABLED_HOSTS_PRIMARY_KEY];
    const hasPrimary = primaryValue !== undefined && primaryValue !== null;
    const extraChunkCount = parseExtraChunkCount(base[DISABLED_HOSTS_CHUNKS_KEY]);

    if (!hasPrimary && extraChunkCount === 0) {
      return null;
    }

    if (extraChunkCount === 0) {
      return normalizeDisabledHosts(extractValidHostStrings(primaryValue));
    }

    const chunkKeys = buildChunkKeyRange(1, extraChunkCount);
    const chunkRecord = await area.get(chunkKeys);
    return decodeDisabledHostsFromSyncRecord({
      [DISABLED_HOSTS_PRIMARY_KEY]: primaryValue,
      [DISABLED_HOSTS_CHUNKS_KEY]: extraChunkCount,
      ...chunkRecord,
    });
  }

  async function getValue(): Promise<string[]> {
    const stored = await getStoredValue();
    return stored ?? [...fallback];
  }

  function setValue(hosts: readonly string[]): Promise<void> {
    return enqueueWrite(async () => {
      const encoded = encodeDisabledHostsForSync(hosts, codecOptions);
      const meta = await area.get([DISABLED_HOSTS_CHUNKS_KEY]);
      const rawPrevExtra = meta[DISABLED_HOSTS_CHUNKS_KEY];
      const prevExtraCount = parseExtraChunkCount(rawPrevExtra);
      const hadZeroSentinel = rawPrevExtra === 0;
      const hadMalformedMeta =
        rawPrevExtra !== undefined &&
        rawPrevExtra !== null &&
        prevExtraCount === 0 &&
        !hadZeroSentinel;

      if (encoded.extraChunkCount === 0) {
        if (prevExtraCount === 0 && !hadZeroSentinel && !hadMalformedMeta) {
          await area.set(encoded.items);
          return;
        }

        if (prevExtraCount > 0) {
          await area.set({
            ...encoded.items,
            [DISABLED_HOSTS_CHUNKS_KEY]: 0,
          });
          await area.remove([DISABLED_HOSTS_CHUNKS_KEY, ...buildChunkKeyRange(1, prevExtraCount)]);
          return;
        }

        await area.set(encoded.items);
        const orphanedKeys = await findOrphanedChunkKeys(1);
        await area.remove([DISABLED_HOSTS_CHUNKS_KEY, ...orphanedKeys]);
        return;
      }

      await area.set(encoded.items);

      if (prevExtraCount > encoded.extraChunkCount) {
        await area.remove(buildChunkKeyRange(encoded.extraChunkCount + 1, prevExtraCount));
      } else if (hadZeroSentinel || hadMalformedMeta) {
        const orphanedKeys = await findOrphanedChunkKeys(encoded.extraChunkCount + 1);
        if (orphanedKeys.length > 0) {
          await area.remove(orphanedKeys);
        }
      }
    });
  }

  function removeValue(): Promise<void> {
    return enqueueWrite(async () => {
      const meta = await area.get([DISABLED_HOSTS_CHUNKS_KEY]);
      const rawPrevExtra = meta[DISABLED_HOSTS_CHUNKS_KEY];
      const prevExtraCount = parseExtraChunkCount(rawPrevExtra);
      const keysToRemove = [DISABLED_HOSTS_PRIMARY_KEY];

      if (prevExtraCount > 0) {
        keysToRemove.push(DISABLED_HOSTS_CHUNKS_KEY, ...buildChunkKeyRange(1, prevExtraCount));
      } else if (rawPrevExtra !== undefined && rawPrevExtra !== null) {
        const orphanedKeys = await findOrphanedChunkKeys(1);
        keysToRemove.push(DISABLED_HOSTS_CHUNKS_KEY, ...orphanedKeys);
      }

      await area.remove(keysToRemove);
    });
  }

  function watch(callback: (hosts: string[]) => void): () => void {
    let active = true;
    let readSeq = 0;
    let lastEmitted: string[] | undefined;

    const listener: SyncStorageChangeListener = (changes) => {
      const hasRelevantChange = Object.keys(changes).some(isDisabledHostsStorageKey);
      if (!hasRelevantChange) return;

      const seq = ++readSeq;
      void getValue()
        .then((hosts) => {
          if (!active || seq !== readSeq) return;
          if (lastEmitted !== undefined && areHostListsEqual(lastEmitted, hosts)) {
            return;
          }
          lastEmitted = hosts;
          callback(hosts);
        })
        .catch(() => {});
    };

    area.onChanged.addListener(listener);
    return () => {
      active = false;
      area.onChanged.removeListener(listener);
    };
  }

  return {
    getStoredValue,
    getValue,
    setValue,
    removeValue,
    watch,
  };
}

export function createShardedSettingsStorageAdapter(
  base: SettingsStorageAdapter,
  disabledHosts: Pick<DisabledHostsStorage, "getStoredValue" | "setValue" | "removeValue">,
): SettingsStorageAdapter {
  return {
    getItem: (key) =>
      key === SYNC_SETTING_KEYS.disabledHosts ? disabledHosts.getStoredValue() : base.getItem(key),
    setItem: (key, value) =>
      key === SYNC_SETTING_KEYS.disabledHosts
        ? disabledHosts.setValue(Array.isArray(value) ? (value as string[]) : [])
        : base.setItem(key, value),
    removeItem: (key) =>
      key === SYNC_SETTING_KEYS.disabledHosts ? disabledHosts.removeValue() : base.removeItem(key),
  };
}
