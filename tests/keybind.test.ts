import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createKeybindRecorder,
  detectKeybindPlatform,
  formatKeybind,
  formatKeybindDescription,
  formatKeybindParts,
  isKeybindKey,
  isKeybindRelease,
  isModifierCode,
  isStandaloneModifierKeybind,
  type Keybind,
  type KeyEventLike,
  matchesKeybind,
  parseKeybind,
  serializeKeybind,
} from "../utils/keybind";

function keyEvent(
  code: string,
  modifiers: Partial<Pick<KeyEventLike, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">> = {},
): KeyEventLike {
  return {
    code,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    metaKey: modifiers.metaKey ?? false,
  };
}

function bind(
  code: string,
  modifiers: Partial<Pick<Keybind, "ctrl" | "alt" | "shift" | "meta">> = {},
): Keybind {
  return {
    code,
    ctrl: modifiers.ctrl ?? false,
    alt: modifiers.alt ?? false,
    shift: modifiers.shift ?? false,
    meta: modifiers.meta ?? false,
  };
}

describe("isModifierCode", () => {
  test("recognizes left and right modifier codes", () => {
    const modifiers = [
      "ControlLeft",
      "ControlRight",
      "AltLeft",
      "AltRight",
      "ShiftLeft",
      "ShiftRight",
      "MetaLeft",
      "MetaRight",
    ];
    for (const code of modifiers) {
      assert.equal(isModifierCode(code), true, `expected ${code} to be a modifier code`);
    }
  });

  test("rejects non-modifier codes and edge strings", () => {
    for (const code of ["KeyS", "Space", "Shift", "Control", "", "toString"]) {
      assert.equal(isModifierCode(code), false, `expected ${code} not to be a modifier code`);
    }
  });
});

describe("isStandaloneModifierKeybind", () => {
  test("returns true for standalone modifiers including redundant self-modifier flag", () => {
    assert.equal(isStandaloneModifierKeybind(parseKeybind("ShiftLeft")!), true);
    assert.equal(isStandaloneModifierKeybind(parseKeybind("ControlRight")!), true);
    assert.equal(isStandaloneModifierKeybind(parseKeybind("Shift+ShiftLeft")!), true);
    assert.equal(isStandaloneModifierKeybind(bind("ShiftLeft", { shift: true })), true);
  });

  test("returns false for modifier combos and non-modifier keys", () => {
    assert.equal(isStandaloneModifierKeybind(parseKeybind("Ctrl+ShiftLeft")!), false);
    assert.equal(isStandaloneModifierKeybind(parseKeybind("Ctrl+KeyS")!), false);
    assert.equal(isStandaloneModifierKeybind(parseKeybind("KeyS")!), false);
  });
});

describe("parseKeybind and serializeKeybind", () => {
  test("round-trips legacy single keys and bare modifiers", () => {
    for (const raw of [
      "KeyS",
      "Space",
      "Backquote",
      "ShiftLeft",
      "ControlRight",
      "AltLeft",
      "MetaRight",
    ]) {
      const parsed = parseKeybind(raw);
      assert.deepEqual(parsed, bind(raw));
      assert.equal(serializeKeybind(parsed), raw);
    }
  });

  test("parses and canonicalizes single- and multi-modifier combos", () => {
    assert.deepEqual(parseKeybind("Shift+KeyS"), bind("KeyS", { shift: true }));
    assert.deepEqual(parseKeybind("Ctrl+Alt+Space"), bind("Space", { ctrl: true, alt: true }));
    assert.deepEqual(
      parseKeybind("meta + shift + alt + ctrl + KeyK"),
      bind("KeyK", { ctrl: true, alt: true, shift: true, meta: true }),
    );
    assert.equal(
      serializeKeybind(bind("KeyK", { ctrl: true, alt: true, shift: true, meta: true })),
      "Ctrl+Alt+Shift+Meta+KeyK",
    );
    assert.equal(serializeKeybind(parseKeybind("Shift+Ctrl+KeyS")!), "Ctrl+Shift+KeyS");
  });

  test("clears self-modifier flag for bare modifier keybinds", () => {
    assert.deepEqual(parseKeybind("Shift+ShiftLeft"), bind("ShiftLeft"));
    assert.equal(serializeKeybind(bind("ShiftLeft", { shift: true })), "ShiftLeft");
    assert.equal(serializeKeybind(bind("ControlRight", { ctrl: true })), "ControlRight");
    assert.deepEqual(parseKeybind("Ctrl+Shift+ShiftLeft"), bind("ShiftLeft", { ctrl: true }));
  });

  test("returns null for malformed keybind strings", () => {
    const invalid = [
      "",
      "   ",
      "Shift+",
      "+KeyS",
      "Shift++KeyS",
      "Bogus+KeyS",
      "Ctrl",
      "Ctrl+Alt",
      "KeyA KeyB",
    ];
    for (const raw of invalid) {
      assert.equal(parseKeybind(raw), null, `expected null for ${JSON.stringify(raw)}`);
    }
  });
});

describe("matchesKeybind", () => {
  test("matches single keys only when no modifiers are held", () => {
    const keybind = bind("KeyS");
    assert.equal(matchesKeybind(keyEvent("KeyS"), keybind), true);
    assert.equal(matchesKeybind(keyEvent("KeyS", { shiftKey: true }), keybind), false);
    assert.equal(matchesKeybind(keyEvent("KeyS", { ctrlKey: true }), keybind), false);
    assert.equal(matchesKeybind(keyEvent("KeyA"), keybind), false);
  });

  test("matches combos only when modifier flags match exactly", () => {
    const keybind = bind("KeyS", { ctrl: true, shift: true });
    assert.equal(
      matchesKeybind(keyEvent("KeyS", { ctrlKey: true, shiftKey: true }), keybind),
      true,
    );
    assert.equal(matchesKeybind(keyEvent("KeyS", { shiftKey: true }), keybind), false);
    assert.equal(
      matchesKeybind(keyEvent("KeyS", { ctrlKey: true, shiftKey: true, altKey: true }), keybind),
      false,
    );
    assert.equal(
      matchesKeybind(keyEvent("KeyK", { ctrlKey: true, shiftKey: true }), keybind),
      false,
    );
  });

  test("matches bare modifiers with no other modifiers held", () => {
    const keybind = bind("ShiftLeft");
    assert.equal(matchesKeybind(keyEvent("ShiftLeft", { shiftKey: true }), keybind), true);
    assert.equal(matchesKeybind(keyEvent("ShiftLeft"), keybind), true);
    assert.equal(
      matchesKeybind(keyEvent("ShiftLeft", { shiftKey: true, ctrlKey: true }), keybind),
      false,
    );
    assert.equal(matchesKeybind(keyEvent("ShiftRight", { shiftKey: true }), keybind), false);
  });
});

describe("isKeybindKey and isKeybindRelease", () => {
  test("matches primary key and either side of a required modifier", () => {
    const combo = bind("KeyS", { shift: true, ctrl: true });
    for (const code of ["KeyS", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight"]) {
      assert.equal(isKeybindKey(keyEvent(code), combo), true);
      assert.equal(isKeybindRelease(keyEvent(code), combo), true);
    }
    for (const code of ["KeyA", "AltLeft", "MetaRight"]) {
      assert.equal(isKeybindKey(keyEvent(code), combo), false);
      assert.equal(isKeybindRelease(keyEvent(code), combo), false);
    }
  });

  test("releases bare modifiers only on the exact side code", () => {
    const bare = bind("ShiftLeft");
    assert.equal(isKeybindRelease(keyEvent("ShiftLeft"), bare), true);
    assert.equal(isKeybindRelease(keyEvent("ShiftRight"), bare), false);
    assert.equal(isKeybindRelease(keyEvent("KeyS"), bare), false);
  });
});

describe("detectKeybindPlatform", () => {
  test("prefers userAgentData.platform when non-empty", () => {
    assert.equal(detectKeybindPlatform({ userAgentData: { platform: "macOS" } }), "mac");
    assert.equal(detectKeybindPlatform({ userAgentData: { platform: "Windows" } }), "windows");
    assert.equal(detectKeybindPlatform({ userAgentData: { platform: "Linux" } }), "other");
    assert.equal(detectKeybindPlatform({ userAgentData: { platform: "Chrome OS" } }), "other");
    assert.equal(
      detectKeybindPlatform({
        userAgentData: { platform: "Linux" },
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      }),
      "other",
    );
  });

  test("falls back from empty userAgentData.platform to platform", () => {
    assert.equal(
      detectKeybindPlatform({ userAgentData: { platform: "" }, platform: "MacIntel" }),
      "mac",
    );
    assert.equal(
      detectKeybindPlatform({ userAgentData: { platform: "   " }, platform: "Win32" }),
      "windows",
    );
    assert.equal(
      detectKeybindPlatform({ userAgentData: { platform: "" }, platform: "Linux x86_64" }),
      "other",
    );
  });

  test("falls back to userAgent when userAgentData and platform are absent", () => {
    assert.equal(
      detectKeybindPlatform({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      }),
      "mac",
    );
    assert.equal(
      detectKeybindPlatform({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      }),
      "windows",
    );
    assert.equal(
      detectKeybindPlatform({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      }),
      "other",
    );
    assert.equal(
      detectKeybindPlatform({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      }),
      "other",
    );
  });

  test("uses word boundaries and returns other for missing sources", () => {
    assert.equal(detectKeybindPlatform({ platform: "Darwin" }), "other");
    assert.equal(detectKeybindPlatform(null), "other");
    assert.equal(detectKeybindPlatform({}), "other");
  });
});

describe("formatKeybindParts", () => {
  test("returns a single keycap for single keys and bare side-specific modifiers", () => {
    assert.deepEqual(formatKeybindParts("KeyS"), ["S"]);
    assert.deepEqual(formatKeybindParts("AltLeft", "mac"), ["L ⌥"]);
    assert.deepEqual(formatKeybindParts("MetaLeft", "windows"), ["L ⊞"]);
  });

  test("splits multi-key combos into individual platform keycaps", () => {
    assert.deepEqual(formatKeybindParts("Meta+KeyK", "mac"), ["⌘", "K"]);
    assert.deepEqual(formatKeybindParts("Ctrl+Alt+Space", "mac"), ["⌃", "⌥", "␣"]);
    assert.deepEqual(formatKeybindParts("Ctrl+Alt+Shift+Meta+Space", "windows"), [
      "Ctrl",
      "Alt",
      "⇧",
      "⊞",
      "␣",
    ]);
    assert.deepEqual(formatKeybindParts("Ctrl+Alt+Space"), ["Ctrl", "Alt", "␣"]);
  });

  test("handles invalid, empty, and whitespace-only values", () => {
    assert.deepEqual(formatKeybindParts("Shift+"), ["Shift+"]);
    assert.deepEqual(formatKeybindParts(""), []);
    assert.deepEqual(formatKeybindParts("  "), ["  "]);
  });
});

describe("formatKeybind", () => {
  test("formats universal key symbols for letters, digits, arrows, punctuation, and named keys", () => {
    const expected = new Map<string, string>([
      ["KeyA", "A"],
      ["KeyZ", "Z"],
      ["Digit0", "0"],
      ["Digit9", "9"],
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
      ["Space", "␣"],
      ["Tab", "⇥"],
      ["Enter", "⏎"],
      ["Backspace", "⌫"],
      ["Delete", "⌦"],
      ["CapsLock", "⇪"],
      ["Escape", "⎋"],
    ]);

    for (const [raw, label] of expected) {
      assert.equal(formatKeybind(raw), label, `expected ${raw} -> ${label}`);
    }
  });

  test("formats mac platform modifier symbols and combos", () => {
    assert.equal(formatKeybind("ShiftLeft", "mac"), "L ⇧");
    assert.equal(formatKeybind("ShiftRight", "mac"), "R ⇧");
    assert.equal(formatKeybind("ControlLeft", "mac"), "L ⌃");
    assert.equal(formatKeybind("ControlRight", "mac"), "R ⌃");
    assert.equal(formatKeybind("AltLeft", "mac"), "L ⌥");
    assert.equal(formatKeybind("AltRight", "mac"), "R ⌥");
    assert.equal(formatKeybind("MetaLeft", "mac"), "L ⌘");
    assert.equal(formatKeybind("MetaRight", "mac"), "R ⌘");
    assert.equal(formatKeybind("Shift+KeyS", "mac"), "⇧ S");
    assert.equal(formatKeybind("Alt+KeyS", "mac"), "⌥ S");
    assert.equal(formatKeybind("Ctrl+Alt+Space", "mac"), "⌃ ⌥ ␣");
    assert.equal(formatKeybind("Ctrl+Alt+Shift+Meta+KeyK", "mac"), "⌃ ⌥ ⇧ ⌘ K");
    assert.equal(formatKeybind("Ctrl+ShiftLeft", "mac"), "⌃ L ⇧");
  });

  test("formats windows platform modifier symbols and combos", () => {
    assert.equal(formatKeybind("AltLeft", "windows"), "L Alt");
    assert.equal(formatKeybind("MetaLeft", "windows"), "L ⊞");
    assert.equal(formatKeybind("MetaRight", "windows"), "R ⊞");
    assert.equal(formatKeybind("ShiftLeft", "windows"), "L ⇧");
    assert.equal(formatKeybind("ControlLeft", "windows"), "L Ctrl");
    assert.equal(formatKeybind("Ctrl+Alt+Shift+Meta+KeyK", "windows"), "Ctrl Alt ⇧ ⊞ K");
    assert.equal(formatKeybind("Ctrl+Alt+Space", "windows"), "Ctrl Alt ␣");
  });

  test("formats default other platform modifier symbols and combos", () => {
    assert.equal(formatKeybind("MetaLeft"), "L Meta");
    assert.equal(formatKeybind("ShiftLeft"), "L ⇧");
    assert.equal(formatKeybind("AltLeft"), "L Alt");
    assert.equal(formatKeybind("ControlLeft"), "L Ctrl");
    assert.equal(formatKeybind("Shift+KeyS"), "⇧ S");
    assert.equal(formatKeybind("Ctrl+Alt+Space"), "Ctrl Alt ␣");
    assert.equal(formatKeybind("Ctrl+Alt+Shift+Meta+KeyK"), "Ctrl Alt ⇧ Meta K");
  });

  test("falls back to raw text for unknown or invalid values", () => {
    assert.equal(formatKeybind("F13"), "F13");
    assert.equal(formatKeybind("IntlBackslash"), "IntlBackslash");
    assert.equal(formatKeybind("Shift+"), "Shift+");
    assert.equal(formatKeybind(""), "");
  });
});

describe("formatKeybindDescription", () => {
  test("formats descriptive names for mac, windows, and other platforms", () => {
    assert.equal(formatKeybindDescription("AltLeft", "mac"), "Left Option");
    assert.equal(formatKeybindDescription("MetaRight", "mac"), "Right Command");
    assert.equal(
      formatKeybindDescription("Ctrl+Alt+Shift+Meta+Space", "mac"),
      "Control + Option + Shift + Command + Space",
    );
    assert.equal(formatKeybindDescription("ArrowUp", "mac"), "Up Arrow");
    assert.equal(formatKeybindDescription("Delete", "mac"), "Delete");
    assert.equal(formatKeybindDescription("CapsLock", "mac"), "Caps Lock");

    assert.equal(formatKeybindDescription("MetaLeft", "windows"), "Left Win");
    assert.equal(formatKeybindDescription("Ctrl+Alt+Space", "windows"), "Ctrl + Alt + Space");

    assert.equal(formatKeybindDescription("MetaLeft"), "Left Meta");
    assert.equal(formatKeybindDescription("ShiftLeft"), "Left Shift");
  });

  test("falls back to raw text for invalid values", () => {
    assert.equal(formatKeybindDescription("Shift+"), "Shift+");
    assert.equal(formatKeybindDescription(""), "");
  });
});

describe("createKeybindRecorder", () => {
  test("commits a bare single key immediately", () => {
    const recorder = createKeybindRecorder();
    assert.equal(recorder.getPreview(), "...");
    assert.deepEqual(recorder.getPreviewParts(), ["..."]);
    assert.deepEqual(recorder.onKeyDown(keyEvent("KeyS")), {
      status: "committed",
      keybind: "KeyS",
    });
  });

  test("cancels on Escape when idle or mid-modifier and ignores subsequent events", () => {
    const idleRecorder = createKeybindRecorder();
    assert.deepEqual(idleRecorder.onKeyDown(keyEvent("Escape")), { status: "cancelled" });
    assert.deepEqual(idleRecorder.onKeyDown(keyEvent("KeyS")), { status: "cancelled" });

    const comboRecorder = createKeybindRecorder();
    assert.deepEqual(comboRecorder.onKeyDown(keyEvent("ShiftLeft", { shiftKey: true })), {
      status: "recording",
      preview: "⇧ ...",
      previewParts: ["⇧", "..."],
    });
    assert.deepEqual(comboRecorder.onKeyDown(keyEvent("Escape", { shiftKey: true })), {
      status: "cancelled",
    });
    assert.deepEqual(comboRecorder.onKeyUp(keyEvent("ShiftLeft")), { status: "cancelled" });
  });

  test("previews modifiers and commits a combo when a non-modifier key is pressed", () => {
    const recorder = createKeybindRecorder();
    assert.deepEqual(recorder.onKeyDown(keyEvent("ShiftLeft", { shiftKey: true })), {
      status: "recording",
      preview: "⇧ ...",
      previewParts: ["⇧", "..."],
    });
    assert.equal(recorder.getPreview(), "⇧ ...");
    assert.deepEqual(recorder.getPreviewParts(), ["⇧", "..."]);
    assert.deepEqual(recorder.onKeyDown(keyEvent("KeyS", { shiftKey: true })), {
      status: "committed",
      keybind: "Shift+KeyS",
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft")), {
      status: "committed",
      keybind: "Shift+KeyS",
    });
  });

  test("commits a bare modifier when tapped and released", () => {
    const recorder = createKeybindRecorder();
    assert.deepEqual(recorder.onKeyDown(keyEvent("ShiftLeft", { shiftKey: true })), {
      status: "recording",
      preview: "⇧ ...",
      previewParts: ["⇧", "..."],
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft")), {
      status: "committed",
      keybind: "ShiftLeft",
    });
  });

  test("orders multi-modifier previews canonically and updates preview on partial release", () => {
    const recorder = createKeybindRecorder();
    assert.deepEqual(recorder.onKeyDown(keyEvent("ShiftLeft", { shiftKey: true })), {
      status: "recording",
      preview: "⇧ ...",
      previewParts: ["⇧", "..."],
    });
    assert.deepEqual(
      recorder.onKeyDown(keyEvent("ControlLeft", { shiftKey: true, ctrlKey: true })),
      {
        status: "recording",
        preview: "Ctrl ⇧ ...",
        previewParts: ["Ctrl", "⇧", "..."],
      },
    );
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft", { ctrlKey: true })), {
      status: "recording",
      preview: "Ctrl ...",
      previewParts: ["Ctrl", "..."],
    });
    assert.deepEqual(recorder.onKeyDown(keyEvent("KeyS", { ctrlKey: true })), {
      status: "committed",
      keybind: "Ctrl+KeyS",
    });
  });

  test("commits multi-modifier combos in canonical order", () => {
    const recorder = createKeybindRecorder();
    recorder.onKeyDown(keyEvent("ShiftLeft", { shiftKey: true }));
    recorder.onKeyDown(keyEvent("ControlLeft", { shiftKey: true, ctrlKey: true }));
    assert.deepEqual(recorder.onKeyDown(keyEvent("KeyS", { shiftKey: true, ctrlKey: true })), {
      status: "committed",
      keybind: "Ctrl+Shift+KeyS",
    });
  });

  test("previews mac symbols while committing canonical ASCII keybinds", () => {
    const comboRecorder = createKeybindRecorder("mac");
    assert.deepEqual(comboRecorder.onKeyDown(keyEvent("AltLeft", { altKey: true })), {
      status: "recording",
      preview: "⌥ ...",
      previewParts: ["⌥", "..."],
    });
    assert.deepEqual(comboRecorder.getPreviewParts(), ["⌥", "..."]);
    assert.deepEqual(
      comboRecorder.onKeyDown(keyEvent("ControlLeft", { altKey: true, ctrlKey: true })),
      {
        status: "recording",
        preview: "⌃ ⌥ ...",
        previewParts: ["⌃", "⌥", "..."],
      },
    );
    assert.deepEqual(
      comboRecorder.onKeyDown(keyEvent("MetaLeft", { altKey: true, ctrlKey: true, metaKey: true })),
      {
        status: "recording",
        preview: "⌃ ⌥ ⌘ ...",
        previewParts: ["⌃", "⌥", "⌘", "..."],
      },
    );
    assert.deepEqual(comboRecorder.getPreviewParts(), ["⌃", "⌥", "⌘", "..."]);
    assert.deepEqual(comboRecorder.onKeyUp(keyEvent("AltLeft", { ctrlKey: true, metaKey: true })), {
      status: "recording",
      preview: "⌃ ⌘ ...",
      previewParts: ["⌃", "⌘", "..."],
    });
    assert.deepEqual(comboRecorder.onKeyDown(keyEvent("KeyS", { ctrlKey: true, metaKey: true })), {
      status: "committed",
      keybind: "Ctrl+Meta+KeyS",
    });

    const tapRecorder = createKeybindRecorder("mac");
    assert.deepEqual(tapRecorder.onKeyDown(keyEvent("AltLeft", { altKey: true })), {
      status: "recording",
      preview: "⌥ ...",
      previewParts: ["⌥", "..."],
    });
    assert.deepEqual(tapRecorder.onKeyUp(keyEvent("AltLeft")), {
      status: "committed",
      keybind: "AltLeft",
    });
  });

  test("previews windows symbols while committing canonical ASCII keybinds", () => {
    const recorder = createKeybindRecorder("windows");
    assert.deepEqual(recorder.onKeyDown(keyEvent("MetaLeft", { metaKey: true })), {
      status: "recording",
      preview: "⊞ ...",
      previewParts: ["⊞", "..."],
    });
    assert.deepEqual(recorder.getPreviewParts(), ["⊞", "..."]);
    assert.deepEqual(recorder.onKeyDown(keyEvent("KeyS", { metaKey: true })), {
      status: "committed",
      keybind: "Meta+KeyS",
    });
  });

  test("ignores stray keyups, empty codes, and Unidentified keys", () => {
    const recorder = createKeybindRecorder();
    assert.deepEqual(recorder.onKeyDown(keyEvent("")), {
      status: "recording",
      preview: "...",
      previewParts: ["..."],
    });
    assert.deepEqual(recorder.onKeyDown(keyEvent("Unidentified")), {
      status: "recording",
      preview: "...",
      previewParts: ["..."],
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("KeyS")), {
      status: "recording",
      preview: "...",
      previewParts: ["..."],
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft")), {
      status: "recording",
      preview: "...",
      previewParts: ["..."],
    });
    assert.deepEqual(recorder.cancel(), { status: "cancelled" });
    assert.deepEqual(recorder.cancel(), { status: "cancelled" });
  });
});
