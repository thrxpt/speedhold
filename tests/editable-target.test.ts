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
});
