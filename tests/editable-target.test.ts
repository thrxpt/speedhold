import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { type EditableNodeLike, isEditableTarget } from "../utils/editable-target";

interface FakeNode extends EditableNodeLike {
  readonly parent?: FakeNode;
  readonly shadowHost?: FakeNode;
}

function matchesSimpleSelector(node: EditableNodeLike, selector: string): boolean {
  const parts = selector.split(",").map((part) => part.trim());
  return parts.some((part) => {
    if (part === '[role="textbox"]') {
      return node.getAttribute?.("role")?.trim().toLowerCase() === "textbox";
    }
    return node.tagName?.toLowerCase() === part.toLowerCase();
  });
}

function createNode(options: {
  tagName: string;
  role?: string;
  isContentEditable?: boolean;
  parent?: FakeNode;
  shadowHost?: FakeNode;
}): FakeNode {
  const node: FakeNode = {
    tagName: options.tagName,
    isContentEditable: options.isContentEditable,
    parent: options.parent,
    shadowHost: options.shadowHost,
    getAttribute(name: string) {
      if (name.toLowerCase() === "role") return options.role ?? null;
      return null;
    },
    matches(selector: string) {
      return matchesSimpleSelector(node, selector);
    },
    closest(selector: string) {
      let current: FakeNode | undefined = node;
      while (current) {
        if (current.matches?.(selector)) return current;
        current = current.parent;
      }
      return null;
    },
  };
  return node;
}

function composedPathFrom(target: FakeNode): FakeNode[] {
  const path: FakeNode[] = [];
  let current: FakeNode | undefined = target;
  while (current) {
    path.push(current);
    current = current.parent ?? current.shadowHost;
  }
  return path;
}

describe("isEditableTarget", () => {
  test("detects input, textarea, select, and nested option elements", () => {
    const input = createNode({ tagName: "INPUT" });
    const textarea = createNode({ tagName: "TEXTAREA" });
    const select = createNode({ tagName: "SELECT" });
    const option = createNode({ tagName: "OPTION", parent: select });

    for (const target of [input, textarea, select, option]) {
      assert.equal(
        isEditableTarget({ target, composedPath: () => composedPathFrom(target) }),
        true,
      );
    }
  });

  test("detects contenteditable targets and respects contenteditable=false islands", () => {
    const editableRoot = createNode({ tagName: "DIV", isContentEditable: true });
    const editableChild = createNode({
      tagName: "SPAN",
      isContentEditable: true,
      parent: editableRoot,
    });
    const svgChild = createNode({ tagName: "SVG", parent: editableRoot });
    const readonlyIsland = createNode({
      tagName: "SPAN",
      isContentEditable: false,
      parent: editableRoot,
    });

    assert.equal(
      isEditableTarget({
        target: editableRoot,
        composedPath: () => composedPathFrom(editableRoot),
      }),
      true,
    );
    assert.equal(
      isEditableTarget({
        target: editableChild,
        composedPath: () => composedPathFrom(editableChild),
      }),
      true,
    );
    assert.equal(
      isEditableTarget({ target: svgChild, composedPath: () => composedPathFrom(svgChild) }),
      true,
    );
    assert.equal(
      isEditableTarget({
        target: readonlyIsland,
        composedPath: () => composedPathFrom(readonlyIsland),
      }),
      false,
    );
  });

  test("detects role=textbox directly, case-insensitively, on ancestors, and across shadow roots", () => {
    const direct = createNode({ tagName: "DIV", role: "textbox" });
    const uppercase = createNode({ tagName: "DIV", role: "TEXTBOX" });
    const child = createNode({ tagName: "SPAN", parent: direct });
    const shadowInner = createNode({ tagName: "SPAN", shadowHost: direct });

    assert.equal(
      isEditableTarget({ target: direct, composedPath: () => composedPathFrom(direct) }),
      true,
    );
    assert.equal(
      isEditableTarget({ target: uppercase, composedPath: () => composedPathFrom(uppercase) }),
      true,
    );
    assert.equal(
      isEditableTarget({ target: child, composedPath: () => composedPathFrom(child) }),
      true,
    );
    assert.equal(
      isEditableTarget({ target: shadowInner, composedPath: () => composedPathFrom(shadowInner) }),
      true,
    );
  });

  test("falls back to event.target when composedPath is empty or omitted", () => {
    const textbox = createNode({ tagName: "DIV", role: "textbox" });
    const plain = createNode({ tagName: "DIV" });

    assert.equal(isEditableTarget({ target: textbox }), true);
    assert.equal(isEditableTarget({ target: textbox, composedPath: () => [] }), true);
    assert.equal(isEditableTarget({ target: plain, composedPath: () => [] }), false);
  });

  test("ignores non-editable elements, null targets, and non-element event targets", () => {
    const div = createNode({ tagName: "DIV" });
    const video = createNode({ tagName: "VIDEO" });
    const button = createNode({ tagName: "BUTTON" });
    const roleButton = createNode({ tagName: "DIV", role: "button" });
    const hostObject = {} as EventTarget;

    for (const target of [div, video, button, roleButton]) {
      assert.equal(
        isEditableTarget({ target, composedPath: () => composedPathFrom(target) }),
        false,
      );
    }

    assert.equal(isEditableTarget({ target: null, composedPath: () => [] }), false);
    assert.equal(isEditableTarget({ target: hostObject, composedPath: () => [hostObject] }), false);
  });

  test("walks deep DOM composedPath in O(D) with zero closest() or matches() calls", () => {
    let matchesCalls = 0;
    let closestCalls = 0;

    function createInstrumentedNode(
      tagName: string,
      parent?: FakeNode,
      options?: { role?: string; isContentEditable?: boolean; shadowHost?: FakeNode },
    ): FakeNode {
      const node: FakeNode = {
        tagName,
        isContentEditable: options?.isContentEditable ?? false,
        parent,
        shadowHost: options?.shadowHost,
        getAttribute(name: string) {
          if (name.toLowerCase() === "role") return options?.role ?? null;
          return null;
        },
        matches(selector: string) {
          matchesCalls++;
          return matchesSimpleSelector(node, selector);
        },
        closest(selector: string) {
          closestCalls++;
          let current: FakeNode | undefined = node;
          while (current) {
            if (current.matches?.(selector)) return current;
            current = current.parent;
          }
          return null;
        },
      };
      return node;
    }

    let current = createInstrumentedNode("HTML");
    for (let i = 0; i < 60; i++) {
      current = createInstrumentedNode(i % 2 === 0 ? "DIV" : "SPAN", current);
    }

    assert.equal(
      isEditableTarget({ target: current, composedPath: () => composedPathFrom(current) }),
      false,
    );
    assert.equal(matchesCalls, 0);
    assert.equal(closestCalls, 0);

    // Shadow DOM leaf inside a deep shadow host with role="textbox"
    const shadowTextbox = createInstrumentedNode("DIV", undefined, { role: "  TextBox  " });
    let shadowLeaf = createInstrumentedNode("SPAN", undefined, { shadowHost: shadowTextbox });
    for (let i = 0; i < 20; i++) {
      shadowLeaf = createInstrumentedNode("SPAN", shadowLeaf);
    }

    assert.equal(
      isEditableTarget({ target: shadowLeaf, composedPath: () => composedPathFrom(shadowLeaf) }),
      true,
    );
    assert.equal(matchesCalls, 0);
    assert.equal(closestCalls, 0);
  });

  test("short-circuits on isContentEditable before attribute or selector checks", () => {
    let getAttributeCalls = 0;
    let matchesCalls = 0;
    let closestCalls = 0;

    const editableLeaf: EditableNodeLike = {
      tagName: "DIV",
      isContentEditable: true,
      getAttribute() {
        getAttributeCalls++;
        return null;
      },
      matches() {
        matchesCalls++;
        return false;
      },
      closest() {
        closestCalls++;
        return null;
      },
    };

    assert.equal(
      isEditableTarget({ target: editableLeaf, composedPath: () => [editableLeaf] }),
      true,
    );
    assert.equal(getAttributeCalls, 0);
    assert.equal(matchesCalls, 0);
    assert.equal(closestCalls, 0);
  });

  test("detects role=textbox ancestor even across a contenteditable=false child", () => {
    const textbox = createNode({ tagName: "DIV", role: "textbox", isContentEditable: false });
    const inner = createNode({ tagName: "SPAN", isContentEditable: false, parent: textbox });

    assert.equal(
      isEditableTarget({ target: inner, composedPath: () => composedPathFrom(inner) }),
      true,
    );
  });

  test("preserves closest() fallback once when composedPath is absent or empty", () => {
    let closestCalls = 0;
    const select = createNode({ tagName: "SELECT" });
    const option: FakeNode = {
      ...createNode({ tagName: "OPTION", parent: select }),
      closest(selector: string) {
        closestCalls++;
        return matchesSimpleSelector(select, selector) ? select : null;
      },
    };

    assert.equal(isEditableTarget({ target: option }), true);
    assert.equal(closestCalls, 1);

    closestCalls = 0;
    const plain: FakeNode = {
      ...createNode({ tagName: "DIV" }),
      closest() {
        closestCalls++;
        return null;
      },
    };

    assert.equal(isEditableTarget({ target: plain, composedPath: () => [] }), false);
    assert.equal(closestCalls, 1);
  });

  test("preserves matches() fallback for minimal mock nodes without tagName or getAttribute", () => {
    let matchesCalls = 0;
    const matchesOnlyNode: EditableNodeLike = {
      matches(selector: string) {
        matchesCalls++;
        return selector.includes("input");
      },
    };

    assert.equal(
      isEditableTarget({ target: matchesOnlyNode, composedPath: () => [matchesOnlyNode] }),
      true,
    );
    assert.equal(matchesCalls, 1);
  });
});
