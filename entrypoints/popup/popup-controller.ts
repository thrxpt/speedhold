import { DEFAULT_CONFIG } from "@/utils/config";
import { extractHostFromUrl, normalizeHost } from "@/utils/disabled-hosts";
import {
  createKeybindRecorder,
  formatKeybindDescription,
  formatKeybindParts,
  type KeybindPlatform,
  type KeybindRecorder,
  type KeyEventLike,
  type RecorderResult,
} from "@/utils/keybind";
import {
  type ActivationMode,
  getResettableDefaultSettings,
  parseDisabledHostsSetting,
  resolveScalarSettings,
  type Settings,
} from "@/utils/settings-schema";
import { MAX_SPEED, MIN_SPEED } from "@/utils/speed-step";
import { SETTING_KEYS } from "@/utils/storage";

import { clampPopupSpeed } from "./speed-digits";

export const POPUP_STORAGE_KEYS = SETTING_KEYS;

export const SLIDER_DEBOUNCE_MS = 200;

export type PopupSettings = Settings;

export interface PopupState extends PopupSettings {
  disabledHostsSet: ReadonlySet<string>;
  currentHost: string | null;
  showDisabledSites: boolean;
  isRecording: boolean;
  recordingPreviewParts: readonly string[];
  isHydrating: boolean;
}

export interface StorageChangeRecord {
  readonly oldValue?: unknown;
  readonly newValue?: unknown;
}

export type StorageChangedListener = (
  changes: Record<string, StorageChangeRecord>,
  areaName: string,
) => void;

export interface PopupStoragePort {
  getSync(keys: readonly string[]): Promise<Record<string, unknown>>;
  setSync(items: Partial<PopupSettings>): Promise<void>;
  addChangedListener(listener: StorageChangedListener): void;
  removeChangedListener(listener: StorageChangedListener): void;
  queryActiveTabUrl(): Promise<string | null>;
}

export interface PopupTimerPort {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

export interface PopupControllerOptions {
  readonly platform: KeybindPlatform;
  readonly storage: PopupStoragePort;
  readonly timers?: PopupTimerPort;
  readonly debounceMs?: number;
  readonly onStateChange?: (state: Readonly<PopupState>) => void;
}

export interface PopupController {
  readonly state: Readonly<PopupState>;
  hydrate(): Promise<void>;
  isEnabledOnSite(): boolean;
  getKeybindParts(): readonly string[];
  getKeybindTitle(): string;
  getSpeedStepHint(): string;
  setSpeedFromSlider(value: number): void;
  flushPendingSpeedWrite(): Promise<void>;
  setSpeedImmediate(value: number): Promise<void>;
  adjustSpeed(delta: number): Promise<void>;
  setActivationMode(mode: ActivationMode): Promise<void>;
  setShowIndicator(value: boolean): Promise<void>;
  resetToDefaults(): Promise<void>;
  toggleCurrentSite(enabled: boolean): Promise<boolean>;
  reenableHost(host: string): Promise<boolean>;
  toggleDisabledSitesList(): void;
  toggleRecording(): boolean;
  stopRecording(): void;
  handleKeydown(event: KeyEventLike & { readonly isComposing?: boolean }): boolean;
  handleKeyup(event: KeyEventLike): boolean;
  handleBlur(): void;
  destroy(): void;
}

export function parsePopupSettings(raw: Record<string, unknown> | null | undefined): PopupSettings {
  const source = raw && typeof raw === "object" ? raw : null;
  const scalar = resolveScalarSettings(source);
  const parsedHosts = parseDisabledHostsSetting(source?.disabledHosts);

  return {
    ...scalar,
    playbackSpeed: clampPopupSpeed(scalar.playbackSpeed),
    disabledHosts: parsedHosts.ok ? parsedHosts.value : [...DEFAULT_CONFIG.disabledHosts],
  };
}

const defaultTimers: PopupTimerPort = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export function createPopupController(options: PopupControllerOptions): PopupController {
  const { platform, storage, onStateChange } = options;
  const timers = options.timers ?? defaultTimers;
  const debounceMs = options.debounceMs ?? SLIDER_DEBOUNCE_MS;

  const state: PopupState = {
    playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
    keybind: DEFAULT_CONFIG.keybind,
    showIndicator: DEFAULT_CONFIG.showIndicator,
    activationMode: DEFAULT_CONFIG.activationMode,
    disabledHosts: [...DEFAULT_CONFIG.disabledHosts],
    disabledHostsSet: new Set(DEFAULT_CONFIG.disabledHosts),
    currentHost: null,
    showDisabledSites: false,
    isRecording: false,
    recordingPreviewParts: ["..."],
    isHydrating: true,
  };

  let recorder: KeybindRecorder | null = null;
  let speedDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSpeedWrite: number | null = null;
  let disabledHostsWriteVersion = 0;
  let listenerAttached = false;

  const emit = () => {
    onStateChange?.(state);
  };

  const applyDisabledHosts = (hosts: string[]) => {
    state.disabledHosts = hosts;
    state.disabledHostsSet = new Set(hosts);
    if (hosts.length === 0) {
      state.showDisabledSites = false;
    }
  };

  const safeSetSync = async (items: Partial<PopupSettings>): Promise<boolean> => {
    try {
      await storage.setSync(items);
      return true;
    } catch {
      return false;
    }
  };

  const clearPendingSpeedTimer = () => {
    if (speedDebounceTimer !== null) {
      timers.clearTimeout(speedDebounceTimer);
      speedDebounceTimer = null;
    }
    pendingSpeedWrite = null;
  };

  const handleStorageChanged: StorageChangedListener = (changes, areaName) => {
    if (areaName !== "sync" || !Object.prototype.hasOwnProperty.call(changes, "disabledHosts")) {
      return;
    }
    disabledHostsWriteVersion++;
    const parsedHosts = parseDisabledHostsSetting(changes.disabledHosts?.newValue);
    applyDisabledHosts(parsedHosts.ok ? parsedHosts.value : [...DEFAULT_CONFIG.disabledHosts]);
    emit();
  };

  const hydrate = async (): Promise<void> => {
    if (!listenerAttached) {
      storage.addChangedListener(handleStorageChanged);
      listenerAttached = true;
    }

    try {
      const [rawSettings, activeUrl] = await Promise.all([
        storage.getSync(POPUP_STORAGE_KEYS).catch(() => null),
        storage.queryActiveTabUrl().catch(() => null),
      ]);

      const parsed = parsePopupSettings(rawSettings);
      state.playbackSpeed = parsed.playbackSpeed;
      state.keybind = parsed.keybind;
      state.showIndicator = parsed.showIndicator;
      state.activationMode = parsed.activationMode;
      applyDisabledHosts(parsed.disabledHosts);
      state.currentHost = extractHostFromUrl(activeUrl);
      // Emit hydrated values while isHydrating is still true so rolling digits snap without animation
      emit();
    } finally {
      state.isHydrating = false;
      emit();
    }
  };

  const isEnabledOnSite = (): boolean =>
    state.currentHost !== null && !state.disabledHostsSet.has(state.currentHost);

  const getKeybindParts = (): readonly string[] =>
    state.isRecording ? state.recordingPreviewParts : formatKeybindParts(state.keybind, platform);

  const getKeybindTitle = (): string =>
    state.isRecording
      ? "Press a keybind, or Esc to cancel"
      : formatKeybindDescription(state.keybind, platform);

  const getSpeedStepHint = (): string =>
    state.activationMode === "toggle"
      ? "Press keybind to toggle speed on or off"
      : "Hold + ↑/↓ or scroll to adjust speed";

  const flushPendingSpeedWrite = async (): Promise<void> => {
    if (speedDebounceTimer !== null) {
      timers.clearTimeout(speedDebounceTimer);
      speedDebounceTimer = null;
    }
    if (pendingSpeedWrite === null) return;
    const value = pendingSpeedWrite;
    pendingSpeedWrite = null;
    await safeSetSync({ playbackSpeed: value });
  };

  const setSpeedFromSlider = (value: number): void => {
    const clamped = clampPopupSpeed(value);
    state.playbackSpeed = clamped;
    pendingSpeedWrite = clamped;
    if (speedDebounceTimer !== null) {
      timers.clearTimeout(speedDebounceTimer);
    }
    speedDebounceTimer = timers.setTimeout(() => {
      speedDebounceTimer = null;
      void flushPendingSpeedWrite();
    }, debounceMs);
    emit();
  };

  const setSpeedImmediate = async (value: number): Promise<void> => {
    const clamped = clampPopupSpeed(value);
    clearPendingSpeedTimer();
    state.playbackSpeed = clamped;
    emit();
    await safeSetSync({ playbackSpeed: clamped });
  };

  const adjustSpeed = async (delta: number): Promise<void> => {
    const nextSpeed = Math.round((state.playbackSpeed + delta) * 10) / 10;
    if (nextSpeed < MIN_SPEED || nextSpeed > MAX_SPEED) return;
    await setSpeedImmediate(nextSpeed);
  };

  const setActivationMode = async (mode: ActivationMode): Promise<void> => {
    state.activationMode = mode;
    emit();
    await safeSetSync({ activationMode: mode });
  };

  const setShowIndicator = async (value: boolean): Promise<void> => {
    state.showIndicator = value;
    emit();
    await safeSetSync({ showIndicator: value });
  };

  const stopRecording = (): void => {
    recorder?.cancel();
    recorder = null;
    const wasRecording = state.isRecording;
    state.isRecording = false;
    state.recordingPreviewParts = ["..."];
    if (wasRecording) {
      emit();
    }
  };

  const resetToDefaults = async (): Promise<void> => {
    recorder?.cancel();
    recorder = null;
    state.isRecording = false;
    state.recordingPreviewParts = ["..."];
    clearPendingSpeedTimer();

    const defaults = getResettableDefaultSettings();
    state.playbackSpeed = defaults.playbackSpeed;
    state.keybind = defaults.keybind;
    state.showIndicator = defaults.showIndicator;
    state.activationMode = defaults.activationMode;
    emit();

    await safeSetSync(defaults);
  };

  const updateDisabledHosts = async (nextHosts: string[]): Promise<boolean> => {
    const previousHosts = state.disabledHosts;
    const previousShowDisabledSites = state.showDisabledSites;
    const writeVersion = ++disabledHostsWriteVersion;

    applyDisabledHosts(nextHosts);
    emit();

    const ok = await safeSetSync({ disabledHosts: nextHosts });
    if (!ok && writeVersion === disabledHostsWriteVersion) {
      applyDisabledHosts(previousHosts);
      state.showDisabledSites = previousShowDisabledSites && previousHosts.length > 0;
      emit();
    }
    return ok;
  };

  const computeNextHosts = (hostname: string, disabled: boolean): string[] => {
    const target = normalizeHost(hostname);
    if (!target) return state.disabledHosts;
    if (disabled) {
      return state.disabledHostsSet.has(target)
        ? state.disabledHosts
        : [...state.disabledHosts, target];
    }
    return state.disabledHostsSet.has(target)
      ? state.disabledHosts.filter((entry) => entry !== target)
      : state.disabledHosts;
  };

  const toggleCurrentSite = async (enabled: boolean): Promise<boolean> => {
    if (!state.currentHost) return false;
    const nextHosts = computeNextHosts(state.currentHost, !enabled);
    return updateDisabledHosts(nextHosts);
  };

  const reenableHost = async (host: string): Promise<boolean> => {
    const nextHosts = computeNextHosts(host, false);
    return updateDisabledHosts(nextHosts);
  };

  const toggleDisabledSitesList = (): void => {
    if (state.disabledHosts.length === 0) return;
    state.showDisabledSites = !state.showDisabledSites;
    emit();
  };

  const applyRecorderResult = (result: RecorderResult): void => {
    if (result.status === "recording") {
      state.recordingPreviewParts = result.previewParts;
      emit();
      return;
    }
    if (result.status === "committed") {
      state.keybind = result.keybind;
      void safeSetSync({ keybind: result.keybind });
    }
    recorder?.cancel();
    recorder = null;
    state.isRecording = false;
    state.recordingPreviewParts = ["..."];
    emit();
  };

  const toggleRecording = (): boolean => {
    if (state.isRecording) {
      stopRecording();
      return false;
    }
    recorder = createKeybindRecorder(platform);
    state.isRecording = true;
    state.recordingPreviewParts = recorder.getPreviewParts();
    emit();
    return true;
  };

  const handleKeydown = (event: KeyEventLike & { readonly isComposing?: boolean }): boolean => {
    if (!recorder || event.isComposing) return false;
    applyRecorderResult(recorder.onKeyDown(event));
    return true;
  };

  const handleKeyup = (event: KeyEventLike): boolean => {
    if (!recorder) return false;
    applyRecorderResult(recorder.onKeyUp(event));
    return true;
  };

  const handleBlur = (): void => {
    stopRecording();
  };

  const destroy = (): void => {
    void flushPendingSpeedWrite();
    stopRecording();
    if (listenerAttached) {
      storage.removeChangedListener(handleStorageChanged);
      listenerAttached = false;
    }
  };

  return {
    state,
    hydrate,
    isEnabledOnSite,
    getKeybindParts,
    getKeybindTitle,
    getSpeedStepHint,
    setSpeedFromSlider,
    flushPendingSpeedWrite,
    setSpeedImmediate,
    adjustSpeed,
    setActivationMode,
    setShowIndicator,
    resetToDefaults,
    toggleCurrentSite,
    reenableHost,
    toggleDisabledSitesList,
    toggleRecording,
    stopRecording,
    handleKeydown,
    handleKeyup,
    handleBlur,
    destroy,
  };
}
