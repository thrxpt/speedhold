export type ModifierFlag = "ctrl" | "alt" | "shift" | "meta";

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
  | { readonly status: "recording"; readonly preview: string }
  | { readonly status: "committed"; readonly keybind: string }
  | { readonly status: "cancelled" };

export interface KeybindRecorder {
  onKeyDown(event: KeyEventLike): RecorderResult;
  onKeyUp(event: KeyEventLike): RecorderResult;
  cancel(): RecorderResult;
  getPreview(): string;
}

const MODIFIER_ORDER = [
  { flag: "ctrl", label: "Ctrl", eventKey: "ctrlKey" },
  { flag: "alt", label: "Alt", eventKey: "altKey" },
  { flag: "shift", label: "Shift", eventKey: "shiftKey" },
  { flag: "meta", label: "Meta", eventKey: "metaKey" },
] as const;

const MODIFIER_CODE_TO_FLAG = new Map<string, ModifierFlag>([
  ["ControlLeft", "ctrl"],
  ["ControlRight", "ctrl"],
  ["AltLeft", "alt"],
  ["AltRight", "alt"],
  ["ShiftLeft", "shift"],
  ["ShiftRight", "shift"],
  ["MetaLeft", "meta"],
  ["MetaRight", "meta"],
]);

const MODIFIER_TOKEN_TO_FLAG = new Map<string, ModifierFlag>([
  ["ctrl", "ctrl"],
  ["alt", "alt"],
  ["shift", "shift"],
  ["meta", "meta"],
]);

const CODE_LABELS = new Map<string, string>([
  ["ArrowUp", "↑"],
  ["ArrowDown", "↓"],
  ["ArrowLeft", "←"],
  ["ArrowRight", "→"],
  ["Backquote", "`"],
  ["Minus", "-"],
  ["Equal", "="],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Comma", ","],
  ["Period", "."],
  ["Slash", "/"],
  ["Space", "Space"],
  ["Tab", "Tab"],
  ["Enter", "Enter"],
  ["Backspace", "Backspace"],
  ["ShiftLeft", "L Shift"],
  ["ShiftRight", "R Shift"],
  ["ControlLeft", "L Ctrl"],
  ["ControlRight", "R Ctrl"],
  ["AltLeft", "L Alt"],
  ["AltRight", "R Alt"],
  ["MetaLeft", "L Meta"],
  ["MetaRight", "R Meta"],
]);

interface ModifierFlags {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

function normalizeKeybind(keybind: Keybind): Keybind {
  const selfFlag = MODIFIER_CODE_TO_FLAG.get(keybind.code);
  if (!selfFlag || !keybind[selfFlag]) return keybind;
  return { ...keybind, [selfFlag]: false };
}

function collectModifierLabels(flags: Readonly<ModifierFlags>): string[] {
  const labels: string[] = [];
  for (const { flag, label } of MODIFIER_ORDER) {
    if (flags[flag]) labels.push(label);
  }
  return labels;
}

function formatKeyCode(code: string): string {
  const mapped = CODE_LABELS.get(code);
  if (mapped !== undefined) return mapped;

  const letterMatch = /^Key([A-Z])$/.exec(code);
  if (letterMatch) return letterMatch[1];

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1];

  return code;
}

function formatModifierPreview(flags: Readonly<ModifierFlags>): string {
  const labels = collectModifierLabels(flags);
  labels.push("...");
  return labels.join(" + ");
}

function flagsFromHeldModifiers(heldModifiers: ReadonlySet<string>): ModifierFlags {
  const flags: ModifierFlags = { ctrl: false, alt: false, shift: false, meta: false };
  for (const code of heldModifiers) {
    const flag = MODIFIER_CODE_TO_FLAG.get(code);
    if (flag) flags[flag] = true;
  }
  return flags;
}

export function isModifierCode(code: string): boolean {
  return MODIFIER_CODE_TO_FLAG.has(code);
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
  const parts = collectModifierLabels(normalized);
  parts.push(normalized.code);
  return parts.join("+");
}

export function matchesKeybind(event: KeyEventLike, keybind: Keybind): boolean {
  if (event.code !== keybind.code) return false;

  const normalized = normalizeKeybind(keybind);
  const selfFlag = MODIFIER_CODE_TO_FLAG.get(normalized.code);
  for (const { flag, eventKey } of MODIFIER_ORDER) {
    if (flag === selfFlag) continue;
    if (event[eventKey] !== normalized[flag]) return false;
  }

  return true;
}

export function isKeybindKey(event: KeyEventLike, keybind: Keybind): boolean {
  const normalized = normalizeKeybind(keybind);
  if (event.code === normalized.code) return true;

  const modifierFlag = MODIFIER_CODE_TO_FLAG.get(event.code);
  return modifierFlag !== undefined && normalized[modifierFlag];
}

export function isKeybindRelease(event: KeyEventLike, keybind: Keybind): boolean {
  return isKeybindKey(event, keybind);
}

export function formatKeybind(raw: string): string {
  const parsed = parseKeybind(raw);
  if (!parsed) return raw;

  const parts = collectModifierLabels(parsed);
  parts.push(formatKeyCode(parsed.code));
  return parts.join(" + ");
}

export function createKeybindRecorder(): KeybindRecorder {
  const heldModifiers = new Set<string>();
  let preview = "...";
  let terminalResult: RecorderResult | undefined;

  const cancel = (): RecorderResult => {
    if (terminalResult) return terminalResult;
    heldModifiers.clear();
    preview = "...";
    terminalResult = { status: "cancelled" };
    return terminalResult;
  };

  const onKeyDown = (event: KeyEventLike): RecorderResult => {
    if (terminalResult) return terminalResult;
    if (!event.code || event.code === "Unidentified") return { status: "recording", preview };
    if (event.code === "Escape") return cancel();

    if (isModifierCode(event.code)) {
      heldModifiers.add(event.code);
      const flags = flagsFromHeldModifiers(heldModifiers);
      for (const { flag, eventKey } of MODIFIER_ORDER) {
        if (event[eventKey]) flags[flag] = true;
      }
      preview = formatModifierPreview(flags);
      return { status: "recording", preview };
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
      return { status: "recording", preview };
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

    preview = formatModifierPreview(flagsFromHeldModifiers(heldModifiers));
    return { status: "recording", preview };
  };

  return {
    onKeyDown,
    onKeyUp,
    cancel,
    getPreview: () => preview,
  };
}
