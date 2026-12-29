export type ModifierFlag = "ctrl" | "alt" | "shift" | "meta";

export type KeybindPlatform = "mac" | "windows" | "other";

export interface PlatformSource {
  readonly userAgentData?: { readonly platform?: string };
  readonly platform?: string;
  readonly userAgent?: string;
}

export interface Keybind {
  readonly code: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

export interface KeyEventLike {
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly repeat?: boolean;
}

export type RecorderResult =
  | {
      readonly status: "recording";
      readonly preview: string;
      readonly previewParts: readonly string[];
    }
  | { readonly status: "committed"; readonly keybind: string }
  | { readonly status: "cancelled" };

export interface KeybindRecorder {
  onKeyDown(event: KeyEventLike): RecorderResult;
  onKeyUp(event: KeyEventLike): RecorderResult;
  cancel(): RecorderResult;
  getPreview(): string;
  getPreviewParts(): readonly string[];
}

const MODIFIER_ORDER = [
  { flag: "ctrl", token: "Ctrl", eventKey: "ctrlKey" },
  { flag: "alt", token: "Alt", eventKey: "altKey" },
  { flag: "shift", token: "Shift", eventKey: "shiftKey" },
  { flag: "meta", token: "Meta", eventKey: "metaKey" },
] as const;

interface ModifierCodeInfo {
  readonly flag: ModifierFlag;
  readonly side: "left" | "right";
}

const MODIFIER_CODE_INFO = new Map<string, ModifierCodeInfo>([
  ["ControlLeft", { flag: "ctrl", side: "left" }],
  ["ControlRight", { flag: "ctrl", side: "right" }],
  ["AltLeft", { flag: "alt", side: "left" }],
  ["AltRight", { flag: "alt", side: "right" }],
  ["ShiftLeft", { flag: "shift", side: "left" }],
  ["ShiftRight", { flag: "shift", side: "right" }],
  ["MetaLeft", { flag: "meta", side: "left" }],
  ["MetaRight", { flag: "meta", side: "right" }],
]);

const MODIFIER_TOKEN_TO_FLAG = new Map<string, ModifierFlag>([
  ["ctrl", "ctrl"],
  ["alt", "alt"],
  ["shift", "shift"],
  ["meta", "meta"],
]);

interface KeyDisplay {
  readonly symbol: string;
  readonly name: string;
}

type DisplayMode = keyof KeyDisplay;

const PLATFORM_MODIFIER_DISPLAY: Record<KeybindPlatform, Record<ModifierFlag, KeyDisplay>> = {
  mac: {
    ctrl: { symbol: "⌃", name: "Control" },
    alt: { symbol: "⌥", name: "Option" },
    shift: { symbol: "⇧", name: "Shift" },
    meta: { symbol: "⌘", name: "Command" },
  },
  windows: {
    ctrl: { symbol: "Ctrl", name: "Ctrl" },
    alt: { symbol: "Alt", name: "Alt" },
    shift: { symbol: "⇧", name: "Shift" },
    meta: { symbol: "⊞", name: "Win" },
  },
  other: {
    ctrl: { symbol: "Ctrl", name: "Ctrl" },
    alt: { symbol: "Alt", name: "Alt" },
    shift: { symbol: "⇧", name: "Shift" },
    meta: { symbol: "Meta", name: "Meta" },
  },
};

const CODE_DISPLAY = new Map<string, KeyDisplay>([
  ["ArrowUp", { symbol: "↑", name: "Up Arrow" }],
  ["ArrowDown", { symbol: "↓", name: "Down Arrow" }],
  ["ArrowLeft", { symbol: "←", name: "Left Arrow" }],
  ["ArrowRight", { symbol: "→", name: "Right Arrow" }],
  ["Backquote", { symbol: "`", name: "`" }],
  ["Minus", { symbol: "-", name: "-" }],
  ["Equal", { symbol: "=", name: "=" }],
  ["BracketLeft", { symbol: "[", name: "[" }],
  ["BracketRight", { symbol: "]", name: "]" }],
  ["Backslash", { symbol: "\\", name: "\\" }],
  ["Semicolon", { symbol: ";", name: ";" }],
  ["Quote", { symbol: "'", name: "'" }],
  ["Comma", { symbol: ",", name: "," }],
  ["Period", { symbol: ".", name: "." }],
  ["Slash", { symbol: "/", name: "/" }],
  ["Space", { symbol: "␣", name: "Space" }],
  ["Tab", { symbol: "⇥", name: "Tab" }],
  ["Enter", { symbol: "⏎", name: "Enter" }],
  ["Backspace", { symbol: "⌫", name: "Backspace" }],
  ["Delete", { symbol: "⌦", name: "Delete" }],
  ["CapsLock", { symbol: "⇪", name: "Caps Lock" }],
  ["Escape", { symbol: "⎋", name: "Escape" }],
]);

interface ModifierFlags {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

function normalizeKeybind(keybind: Keybind): Keybind {
  const selfFlag = MODIFIER_CODE_INFO.get(keybind.code)?.flag;
  if (!selfFlag || !keybind[selfFlag]) return keybind;
  return { ...keybind, [selfFlag]: false };
}

function collectModifierTokens(flags: Readonly<ModifierFlags>): string[] {
  const tokens: string[] = [];
  for (const { flag, token } of MODIFIER_ORDER) {
    if (flags[flag]) tokens.push(token);
  }
  return tokens;
}

function collectModifierDisplay(
  flags: Readonly<ModifierFlags>,
  platform: KeybindPlatform,
  mode: DisplayMode,
): string[] {
  const displays: string[] = [];
  for (const { flag } of MODIFIER_ORDER) {
    if (flags[flag]) displays.push(PLATFORM_MODIFIER_DISPLAY[platform][flag][mode]);
  }
  return displays;
}

function formatKeyCode(code: string, platform: KeybindPlatform, mode: DisplayMode): string {
  const modifier = MODIFIER_CODE_INFO.get(code);
  if (modifier) {
    const display = PLATFORM_MODIFIER_DISPLAY[platform][modifier.flag][mode];
    const sideLabel =
      mode === "symbol"
        ? modifier.side === "left"
          ? "L"
          : "R"
        : modifier.side === "left"
          ? "Left"
          : "Right";
    return `${sideLabel} ${display}`;
  }

  const mapped = CODE_DISPLAY.get(code);
  if (mapped !== undefined) return mapped[mode];

  const letterMatch = /^Key([A-Z])$/.exec(code);
  if (letterMatch) return letterMatch[1];

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1];

  return code;
}

function formatParsedKeybindParts(
  parsed: Keybind,
  platform: KeybindPlatform,
  mode: DisplayMode,
): string[] {
  return [
    ...collectModifierDisplay(parsed, platform, mode),
    formatKeyCode(parsed.code, platform, mode),
  ];
}

function formatModifierPreviewParts(
  flags: Readonly<ModifierFlags>,
  platform: KeybindPlatform,
): string[] {
  return [...collectModifierDisplay(flags, platform, "symbol"), "..."];
}

function flagsFromHeldModifiers(heldModifiers: ReadonlySet<string>): ModifierFlags {
  const flags: ModifierFlags = { ctrl: false, alt: false, shift: false, meta: false };
  for (const code of heldModifiers) {
    const flag = MODIFIER_CODE_INFO.get(code)?.flag;
    if (flag) flags[flag] = true;
  }
  return flags;
}

function classifyPlatformString(value: string): KeybindPlatform | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (/\bmac/i.test(trimmed)) return "mac";
  if (/\bwin/i.test(trimmed)) return "windows";
  return "other";
}

function classifyUserAgent(userAgent: string): KeybindPlatform {
  const trimmed = userAgent.trim();
  if (trimmed.length === 0) return "other";
  if (/\bwin/i.test(trimmed)) return "windows";
  if (!/like mac os x/i.test(trimmed) && /\bmac/i.test(trimmed)) return "mac";
  return "other";
}

export function detectKeybindPlatform(
  source: PlatformSource | null = typeof navigator !== "undefined" ? navigator : null,
): KeybindPlatform {
  if (!source) return "other";

  const uaPlatform = source.userAgentData?.platform;
  if (uaPlatform !== undefined) {
    const classified = classifyPlatformString(uaPlatform);
    if (classified !== null) return classified;
  }

  if (source.platform !== undefined) {
    const classified = classifyPlatformString(source.platform);
    if (classified !== null) return classified;
  }

  if (source.userAgent !== undefined) {
    return classifyUserAgent(source.userAgent);
  }

  return "other";
}

export function isModifierCode(code: string): boolean {
  return MODIFIER_CODE_INFO.has(code);
}

export function isStandaloneModifierKeybind(keybind: Keybind): boolean {
  const normalized = normalizeKeybind(keybind);
  return (
    isModifierCode(normalized.code) &&
    !normalized.ctrl &&
    !normalized.alt &&
    !normalized.shift &&
    !normalized.meta
  );
}

export function parseKeybind(raw: string): Keybind | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const parts = trimmed.split("+").map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) return null;

  const code = parts[parts.length - 1];
  if (/\s/.test(code) || MODIFIER_TOKEN_TO_FLAG.has(code.toLowerCase())) return null;

  const flags: ModifierFlags = { ctrl: false, alt: false, shift: false, meta: false };
  for (let index = 0; index < parts.length - 1; index++) {
    const flag = MODIFIER_TOKEN_TO_FLAG.get(parts[index].toLowerCase());
    if (!flag) return null;
    flags[flag] = true;
  }

  return normalizeKeybind({ code, ...flags });
}

export function serializeKeybind(keybind: Keybind): string {
  const normalized = normalizeKeybind(keybind);
  const parts = collectModifierTokens(normalized);
  parts.push(normalized.code);
  return parts.join("+");
}

export function matchesKeybind(event: KeyEventLike, keybind: Keybind): boolean {
  if (event.code !== keybind.code) return false;

  const normalized = normalizeKeybind(keybind);
  const selfFlag = MODIFIER_CODE_INFO.get(normalized.code)?.flag;
  for (const { flag, eventKey } of MODIFIER_ORDER) {
    if (flag === selfFlag) continue;
    if (event[eventKey] !== normalized[flag]) return false;
  }

  return true;
}

export function isKeybindKey(event: KeyEventLike, keybind: Keybind): boolean {
  const normalized = normalizeKeybind(keybind);
  if (event.code === normalized.code) return true;

  const modifierFlag = MODIFIER_CODE_INFO.get(event.code)?.flag;
  return modifierFlag !== undefined && normalized[modifierFlag];
}

export function isKeybindRelease(event: KeyEventLike, keybind: Keybind): boolean {
  return isKeybindKey(event, keybind);
}

export function formatKeybindParts(raw: string, platform: KeybindPlatform = "other"): string[] {
  const parsed = parseKeybind(raw);
  if (!parsed) return raw.length > 0 ? [raw] : [];
  return formatParsedKeybindParts(parsed, platform, "symbol");
}

export function formatKeybind(raw: string, platform: KeybindPlatform = "other"): string {
  return formatKeybindParts(raw, platform).join(" ");
}

export function formatKeybindDescription(raw: string, platform: KeybindPlatform = "other"): string {
  const parsed = parseKeybind(raw);
  if (!parsed) return raw;
  return formatParsedKeybindParts(parsed, platform, "name").join(" + ");
}

export function createKeybindRecorder(platform: KeybindPlatform = "other"): KeybindRecorder {
  const heldModifiers = new Set<string>();
  let previewParts: readonly string[] = ["..."];
  let terminalResult: RecorderResult | undefined;

  const recordingResult = (): RecorderResult => ({
    status: "recording",
    preview: previewParts.join(" "),
    previewParts,
  });

  const cancel = (): RecorderResult => {
    if (terminalResult) return terminalResult;
    heldModifiers.clear();
    previewParts = ["..."];
    terminalResult = { status: "cancelled" };
    return terminalResult;
  };

  const onKeyDown = (event: KeyEventLike): RecorderResult => {
    if (terminalResult) return terminalResult;
    if (!event.code || event.code === "Unidentified") return recordingResult();
    if (event.code === "Escape") return cancel();

    if (isModifierCode(event.code)) {
      heldModifiers.add(event.code);
      const flags = flagsFromHeldModifiers(heldModifiers);
      for (const { flag, eventKey } of MODIFIER_ORDER) {
        if (event[eventKey]) flags[flag] = true;
      }
      previewParts = formatModifierPreviewParts(flags, platform);
      return recordingResult();
    }

    const keybind = serializeKeybind({
      code: event.code,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
      meta: event.metaKey,
    });
    heldModifiers.clear();
    terminalResult = { status: "committed", keybind };
    return terminalResult;
  };

  const onKeyUp = (event: KeyEventLike): RecorderResult => {
    if (terminalResult) return terminalResult;
    if (!isModifierCode(event.code) || !heldModifiers.has(event.code)) {
      return recordingResult();
    }

    heldModifiers.delete(event.code);
    if (heldModifiers.size === 0) {
      const keybind = serializeKeybind({
        code: event.code,
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
      });
      terminalResult = { status: "committed", keybind };
      return terminalResult;
    }

    previewParts = formatModifierPreviewParts(flagsFromHeldModifiers(heldModifiers), platform);
    return recordingResult();
  };

  return {
    onKeyDown,
    onKeyUp,
    cancel,
    getPreview: () => previewParts.join(" "),
    getPreviewParts: () => previewParts,
  };
}
