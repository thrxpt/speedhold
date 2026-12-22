import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createKeybindRecorder,
  formatKeybind,
  isKeybindKey,
  isKeybindRelease,
  isModifierCode,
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

describe("formatKeybind", () => {
  test("formats letters, digits, arrows, punctuation, and named keys", () => {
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

    for (const [raw, label] of expected) {
      assert.equal(formatKeybind(raw), label, `expected ${raw} -> ${label}`);
    }
  });

  test("formats combos and falls back to raw text for unknown or invalid values", () => {
    assert.equal(formatKeybind("Shift+KeyS"), "Shift + S");
    assert.equal(formatKeybind("Ctrl+Alt+Space"), "Ctrl + Alt + Space");
    assert.equal(formatKeybind("Ctrl+Shift+Backquote"), "Ctrl + Shift + `");
    assert.equal(formatKeybind("F13"), "F13");
    assert.equal(formatKeybind("IntlBackslash"), "IntlBackslash");
    assert.equal(formatKeybind("Shift+"), "Shift+");
    assert.equal(formatKeybind(""), "");
  });
});

describe("createKeybindRecorder", () => {
  test("commits a bare single key immediately", () => {
    const recorder = createKeybindRecorder();
    assert.equal(recorder.getPreview(), "...");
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
      preview: "Shift + ...",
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
      preview: "Shift + ...",
    });
    assert.equal(recorder.getPreview(), "Shift + ...");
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
      preview: "Shift + ...",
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
      preview: "Shift + ...",
    });
    assert.deepEqual(
      recorder.onKeyDown(keyEvent("ControlLeft", { shiftKey: true, ctrlKey: true })),
      {
        status: "recording",
        preview: "Ctrl + Shift + ...",
      },
    );
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft", { ctrlKey: true })), {
      status: "recording",
      preview: "Ctrl + ...",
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

  test("ignores stray keyups, empty codes, and Unidentified keys", () => {
    const recorder = createKeybindRecorder();
    assert.deepEqual(recorder.onKeyDown(keyEvent("")), {
      status: "recording",
      preview: "...",
    });
    assert.deepEqual(recorder.onKeyDown(keyEvent("Unidentified")), {
      status: "recording",
      preview: "...",
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("KeyS")), {
      status: "recording",
      preview: "...",
    });
    assert.deepEqual(recorder.onKeyUp(keyEvent("ShiftLeft")), {
      status: "recording",
      preview: "...",
    });
    assert.deepEqual(recorder.cancel(), { status: "cancelled" });
    assert.deepEqual(recorder.cancel(), { status: "cancelled" });
  });
});
