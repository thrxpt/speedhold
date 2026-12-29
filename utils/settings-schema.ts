import { normalizeDisabledHosts } from "./disabled-hosts";

export type ActivationMode = "hold" | "toggle";

export const ACTIVATION_MODES = ["hold", "toggle"] as const satisfies readonly ActivationMode[];

export type ParseResult<T> = { ok: true; value: T } | { ok: false };

export interface ScalarSettingSpec<T> {
  readonly fallback: T;
  readonly parse: (value: unknown) => ParseResult<T>;
}

function defineScalarSetting<T>(
  fallback: T,
  parse: (value: unknown) => ParseResult<T>,
): ScalarSettingSpec<T> {
  return { fallback, parse };
}

export function parsePlaybackSpeedSetting(value: unknown): ParseResult<number> {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 5) {
    return { ok: false };
  }
  return { ok: true, value };
}

export function parseKeybindSetting(value: unknown): ParseResult<string> {
  if (typeof value !== "string") {
    return { ok: false };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function parseShowIndicatorSetting(value: unknown): ParseResult<boolean> {
  if (typeof value !== "boolean") {
    return { ok: false };
  }
  return { ok: true, value };
}

export function parseActivationModeSetting(value: unknown): ParseResult<ActivationMode> {
  if (value === "hold" || value === "toggle") {
    return { ok: true, value };
  }
  return { ok: false };
}

export function parseDisabledHostsSetting(value: unknown): ParseResult<string[]> {
  if (
    !Array.isArray(value) ||
    !value.every((entry): entry is string => typeof entry === "string")
  ) {
    return { ok: false };
  }
  return { ok: true, value: normalizeDisabledHosts(value) };
}

export const SCALAR_SETTINGS = {
  playbackSpeed: defineScalarSetting(2.0, parsePlaybackSpeedSetting),
  keybind: defineScalarSetting("KeyS", parseKeybindSetting),
  showIndicator: defineScalarSetting(true, parseShowIndicatorSetting),
  activationMode: defineScalarSetting<ActivationMode>("hold", parseActivationModeSetting),
} as const;

export type ScalarSettingKey = keyof typeof SCALAR_SETTINGS;

export type ScalarSettings = {
  [K in ScalarSettingKey]: (typeof SCALAR_SETTINGS)[K] extends ScalarSettingSpec<infer T>
    ? T
    : never;
};

export interface Settings extends ScalarSettings {
  disabledHosts: string[];
}

export type SettingKey = keyof Settings;

export const SCALAR_SETTING_KEYS = [
  "playbackSpeed",
  "keybind",
  "showIndicator",
  "activationMode",
] as const satisfies readonly ScalarSettingKey[];

type MissingScalarKeys = Exclude<ScalarSettingKey, (typeof SCALAR_SETTING_KEYS)[number]>;
const _assertAllScalarKeys: MissingScalarKeys extends never ? true : never = true;
void _assertAllScalarKeys;

export function resolveScalarSetting<K extends ScalarSettingKey>(
  key: K,
  raw: unknown,
): ScalarSettings[K] {
  const spec = SCALAR_SETTINGS[key];
  const parsed = spec.parse(raw);
  return (parsed.ok ? parsed.value : spec.fallback) as ScalarSettings[K];
}

export function resolveScalarSettings(
  raw: Readonly<Record<string, unknown>> | null | undefined,
): ScalarSettings {
  const source = raw ?? {};
  return {
    playbackSpeed: resolveScalarSetting("playbackSpeed", source.playbackSpeed),
    keybind: resolveScalarSetting("keybind", source.keybind),
    showIndicator: resolveScalarSetting("showIndicator", source.showIndicator),
    activationMode: resolveScalarSetting("activationMode", source.activationMode),
  };
}

export function getResettableDefaultSettings(): ScalarSettings {
  return {
    playbackSpeed: SCALAR_SETTINGS.playbackSpeed.fallback,
    keybind: SCALAR_SETTINGS.keybind.fallback,
    showIndicator: SCALAR_SETTINGS.showIndicator.fallback,
    activationMode: SCALAR_SETTINGS.activationMode.fallback,
  };
}
