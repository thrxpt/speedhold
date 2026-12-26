import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { formatToData } from "number-flow/lite";

import {
  attachNumberFlowHost,
  DEFAULT_SPEED_NUMBER_FORMATTER,
  SPEED_NUMBER_FORMAT,
  SPEED_NUMBER_LOCALE,
} from "../utils/speed-number";

class FakeClassList {
  private readonly items = new Set<string>();
  add(...tokens: string[]) {
    for (const token of tokens) this.items.add(token);
  }
  remove(...tokens: string[]) {
    for (const token of tokens) this.items.delete(token);
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  top = "";
  left = "";
  right = "";
  setProperty(name: string, value: string) {
    this.props.set(name, value);
  }
}

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly classList = new FakeClassList();
  readonly style = new FakeStyle();
  className = "";
  part = "";
  textContent = "";
  nonce = "";
  offsetWidth = 0;
  offsetHeight = 0;
  offsetLeft = 0;
  offsetTop = 0;
  offsetParent: FakeNode | null = null;
  parent: FakeNode | null = null;

  constructor(readonly tagName: string) {}

  appendChild(child: FakeNode) {
    child.remove();
    child.parent = this;
    this.children.push(child);
    return child;
  }

  append(child: FakeNode) {
    this.appendChild(child);
  }

  prepend(child: FakeNode) {
    child.remove();
    child.parent = this;
    this.children.unshift(child);
  }

  remove() {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  getBoundingClientRect() {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }

  animate() {
    return { finished: Promise.resolve(), finish() {} };
  }

  getAnimations() {
    return [];
  }

  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

class FakeSpanElement extends FakeNode {
  shadowRoot: FakeNode | null = null;
  ownerDocument = { visibilityState: "visible" };
  nativeAttachInternalsCalls = 0;

  constructor() {
    super("SPAN");
  }

  attachShadow() {
    this.shadowRoot = new FakeNode("#shadow-root");
    return this.shadowRoot;
  }

  attachInternals() {
    this.nativeAttachInternalsCalls++;
    throw new DOMException(
      "Unable to attach ElementInternals to non-custom elements.",
      "NotSupportedError",
    );
  }
}

const originalDocument = globalThis.document;

function installFakeDocument() {
  (globalThis as unknown as { document: unknown }).document = {
    createElement(tag: string) {
      return new FakeNode(tag.toUpperCase());
    },
    createTextNode(text: string) {
      const node = new FakeNode("#text");
      node.textContent = text;
      return node;
    },
  };
}

afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
});

describe("attachNumberFlowHost", () => {
  test("stubs ElementInternals so mounting and stepping speed never trigger NotSupportedError or TypeError", () => {
    installFakeDocument();

    const span = new FakeSpanElement();
    const flow = attachNumberFlowHost(span as unknown as HTMLElement);
    const internalsHost = flow as unknown as {
      _internals: { role: string | null; ariaLabel: string | null };
      attachInternals: () => { role: string | null; ariaLabel: string | null };
    };

    flow.data = formatToData(2.0, DEFAULT_SPEED_NUMBER_FORMATTER, undefined, "×");
    assert.equal(span.nativeAttachInternalsCalls, 0);
    assert.equal(internalsHost._internals.role, "img");
    assert.equal(internalsHost._internals.ariaLabel, "2.0×");
    assert.ok(span.shadowRoot);

    flow.data = formatToData(2.1, DEFAULT_SPEED_NUMBER_FORMATTER, undefined, "×");
    flow.data = formatToData(2.5, DEFAULT_SPEED_NUMBER_FORMATTER, undefined, "×");
    assert.equal(span.nativeAttachInternalsCalls, 0);
    assert.equal(internalsHost._internals.ariaLabel, "2.5×");
    assert.strictEqual(internalsHost.attachInternals(), internalsHost._internals);
  });

  test("returns the existing host without re-initializing when called more than once", () => {
    installFakeDocument();

    const span = new FakeSpanElement();
    const first = attachNumberFlowHost(span as unknown as HTMLElement);
    first.data = formatToData(1.5, DEFAULT_SPEED_NUMBER_FORMATTER, undefined, "×");

    const second = attachNumberFlowHost(span as unknown as HTMLElement);
    assert.strictEqual(second, first);
    assert.equal((second as unknown as { created: boolean }).created, true);
    assert.equal(span.nativeAttachInternalsCalls, 0);
  });
});

describe("DEFAULT_SPEED_NUMBER_FORMATTER", () => {
  test("matches the default speed locale and format", () => {
    const fresh = new Intl.NumberFormat(SPEED_NUMBER_LOCALE, SPEED_NUMBER_FORMAT);
    for (const value of [1, 1.5, 2, 2.75, 5]) {
      assert.equal(DEFAULT_SPEED_NUMBER_FORMATTER.format(value), fresh.format(value));
    }
  });
});
