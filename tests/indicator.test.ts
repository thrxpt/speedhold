import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createIndicator,
  formatSpeedValue,
  INDICATOR_CSS,
  type IndicatorLifecycleContext,
} from "../entrypoints/content/indicator";

interface FakeStyle {
  transform: string;
  top: string;
  left: string;
  right: string;
  readonly transformWrites: number;
  setProperty(name: string, value: string): void;
  getPropertyValue(name: string): string;
}

class FakeTextNode {
  parentNode: FakeElement | FakeShadowRoot | null = null;

  constructor(public textContent: string) {}

  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    if (index >= 0) parent.childNodes.splice(index, 1);
    this.parentNode = null;
  }
}

type FakeNode = FakeElement | FakeTextNode;

class FakeElement {
  readonly tagName: string;
  readonly namespaceURI: string;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly childNodes: FakeNode[] = [];
  parentNode: FakeElement | FakeShadowRoot | null = null;
  shadowRoot: FakeShadowRoot | null = null;
  ownerDocument: FakeDocument;
  part = "";
  offsetWidth = 0;
  offsetHeight = 0;
  offsetTop = 0;
  offsetLeft = 0;
  offsetParent: FakeElement | null = null;

  private _className = "";
  private _textContent = "";
  private readonly _customProperties = new Map<string, string>();

  showPopover?: () => void;
  hidePopover?: () => void;
  showPopoverCalls = 0;
  hidePopoverCalls = 0;

  readonly style: FakeStyle;
  readonly classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };

  constructor(
    tagName: string,
    namespaceURI: string,
    readonly options: FakeDocumentOptions,
    ownerDocument: FakeDocument,
  ) {
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.ownerDocument = ownerDocument;

    let transform = "";
    let transformWrites = 0;
    const customProps = this._customProperties;
    this.style = {
      top: "",
      left: "",
      right: "",
      get transform() {
        return transform;
      },
      set transform(value: string) {
        transform = value;
        transformWrites += 1;
      },
      get transformWrites() {
        return transformWrites;
      },
      setProperty(name: string, value: string) {
        customProps.set(name, value);
      },
      getPropertyValue(name: string) {
        return customProps.get(name) ?? "";
      },
    };

    this.classList = {
      add: (...tokens: string[]) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        for (const token of tokens) {
          if (token) set.add(token);
        }
        this._className = Array.from(set).join(" ");
      },
      remove: (...tokens: string[]) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        for (const token of tokens) {
          set.delete(token);
        }
        this._className = Array.from(set).join(" ");
      },
      contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
    };

    if (options.supportsPopover !== false && namespaceURI === "http://www.w3.org/1999/xhtml") {
      this.showPopover = () => {
        this.showPopoverCalls += 1;
        if (options.throwOnShowPopover) {
          throw new Error("InvalidStateError: showPopover failed");
        }
      };
      this.hidePopover = () => {
        this.hidePopoverCalls += 1;
        if (options.throwOnHidePopover) {
          throw new Error("InvalidStateError: hidePopover failed");
        }
      };
    }
  }

  get className(): string {
    return this._className;
  }

  set className(value: string) {
    this._className = value;
    this.attributes.set("class", value);
  }

  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }

  get textContent(): string {
    if (this.childNodes.length === 0) return this._textContent;
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes.length = 0;
    this._textContent = value;
  }

  get isConnected(): boolean {
    if (this === this.options.rootElement) return true;
    let current = this.parentNode;
    while (current) {
      if (current instanceof FakeShadowRoot) {
        current = current.host;
        continue;
      }
      if (current === this.options.rootElement) return true;
      current = current.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") this._className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "class") this._className = "";
  }

  appendChild<T extends FakeNode>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  prepend(...nodes: FakeNode[]): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      node.remove();
      node.parentNode = this;
      this.childNodes.unshift(node);
    }
  }

  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.childNodes.indexOf(this);
    if (index >= 0) parent.childNodes.splice(index, 1);
    this.parentNode = null;
  }

  attachShadow(init: ShadowRootInit): FakeShadowRoot {
    if (this.options.throwOnAttachShadow) {
      throw new Error("NotSupportedError");
    }
    const root = new FakeShadowRoot(this, init.mode, this.options);
    this.shadowRoot = root;
    return root;
  }

  getBoundingClientRect() {
    return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
  }

  findByClass(className: string): FakeElement | null {
    if (this.classList.contains(className)) return this;
    for (const child of this.children) {
      const found = child.findByClass(className);
      if (found) return found;
    }
    return null;
  }

  findAllByClass(className: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(className)) out.push(this);
    for (const child of this.children) {
      child.findAllByClass(className, out);
    }
    return out;
  }

  findByTag(tagName: string): FakeElement | null {
    if (this.tagName === tagName) return this;
    for (const child of this.children) {
      const found = child.findByTag(tagName);
      if (found) return found;
    }
    return null;
  }

  findByPart(partName: string): FakeElement | null {
    if (this.part.split(/\s+/).includes(partName)) return this;
    for (const child of this.children) {
      const found = child.findByPart(partName);
      if (found) return found;
    }
    return null;
  }

  findAllByPart(partName: string, out: FakeElement[] = []): FakeElement[] {
    if (this.part.split(/\s+/).includes(partName)) out.push(this);
    for (const child of this.children) {
      child.findAllByPart(partName, out);
    }
    return out;
  }
}

class FakeShadowRoot {
  readonly childNodes: FakeNode[] = [];
  private _adoptedStyleSheets: FakeCSSStyleSheet[] = [];

  constructor(
    readonly host: FakeElement,
    readonly mode: ShadowRootMode,
    readonly options: FakeDocumentOptions,
  ) {}

  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }

  get adoptedStyleSheets(): FakeCSSStyleSheet[] | undefined {
    if (this.options.supportsAdoptedStyleSheets === false) return undefined;
    return this._adoptedStyleSheets;
  }

  set adoptedStyleSheets(sheets: FakeCSSStyleSheet[]) {
    if (this.options.throwOnAdoptedStyleSheets) {
      throw new Error("DOMException: adoptedStyleSheets not allowed");
    }
    this._adoptedStyleSheets = sheets;
  }

  appendChild<T extends FakeNode>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  getAnimations(): Animation[] {
    return [];
  }

  findByClass(className: string): FakeElement | null {
    for (const child of this.children) {
      const found = child.findByClass(className);
      if (found) return found;
    }
    return null;
  }

  findAllByClass(className: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      child.findAllByClass(className, out);
    }
    return out;
  }

  findByTag(tagName: string): FakeElement | null {
    for (const child of this.children) {
      const found = child.findByTag(tagName);
      if (found) return found;
    }
    return null;
  }

  findByPart(partName: string): FakeElement | null {
    for (const child of this.children) {
      const found = child.findByPart(partName);
      if (found) return found;
    }
    return null;
  }

  findAllByPart(partName: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      child.findAllByPart(partName, out);
    }
    return out;
  }
}

class FakeCSSStyleSheet {
  cssText = "";
  replaceSyncCalls = 0;

  replaceSync(text: string): void {
    this.cssText = text;
    this.replaceSyncCalls += 1;
  }
}

interface FakeDocumentOptions {
  supportsPopover?: boolean;
  supportsAdoptedStyleSheets?: boolean;
  supportsConstructableStyleSheet?: boolean;
  throwOnAdoptedStyleSheets?: boolean;
  throwOnShowPopover?: boolean;
  throwOnHidePopover?: boolean;
  throwOnAttachShadow?: boolean;
  rootElement?: FakeElement;
}

interface FakeDocument {
  documentElement: FakeElement;
  body: null;
  visibilityState: DocumentVisibilityState;
  defaultView: { CSSStyleSheet: typeof FakeCSSStyleSheet | undefined };
  createElement(tagName: string): FakeElement;
  createElementNS(ns: string, tagName: string): FakeElement;
  createTextNode(text: string): FakeTextNode;
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
  dispatch(type: string): void;
  listenerCount(type: string): number;
  createdSheets: FakeCSSStyleSheet[];
}

function createFakeDocument(options: FakeDocumentOptions = {}): FakeDocument {
  const listeners = new Map<string, Set<EventListener>>();
  const createdSheets: FakeCSSStyleSheet[] = [];

  class TrackedCSSStyleSheet extends FakeCSSStyleSheet {
    constructor() {
      super();
      createdSheets.push(this);
    }
  }

  const doc: FakeDocument = {
    documentElement: null as unknown as FakeElement,
    body: null,
    visibilityState: "visible",
    defaultView: {
      CSSStyleSheet:
        options.supportsConstructableStyleSheet === false ? undefined : TrackedCSSStyleSheet,
    },
    createElement(tagName: string) {
      return new FakeElement(tagName, "http://www.w3.org/1999/xhtml", options, doc);
    },
    createElementNS(ns: string, tagName: string) {
      return new FakeElement(tagName, ns, options, doc);
    },
    createTextNode(text: string) {
      return new FakeTextNode(text);
    },
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      const current = listeners.get(type);
      if (!current) return;
      for (const listener of Array.from(current)) {
        listener({ type } as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    createdSheets,
  };

  const root = new FakeElement("html", "http://www.w3.org/1999/xhtml", options, doc);
  options.rootElement = root;
  doc.documentElement = root;

  return doc;
}

function withFakeDocument<T>(options: FakeDocumentOptions, fn: (doc: FakeDocument) => T): T {
  const doc = createFakeDocument(options);
  const g = globalThis as { document?: Document; HTMLElement?: typeof HTMLElement };
  const previousDocument = g.document;
  const previousHTMLElement = g.HTMLElement;
  g.document = doc as unknown as Document;
  g.HTMLElement = FakeElement as unknown as typeof HTMLElement;
  try {
    return fn(doc);
  } finally {
    if (previousDocument === undefined) {
      delete g.document;
    } else {
      g.document = previousDocument;
    }
    if (previousHTMLElement === undefined) {
      delete g.HTMLElement;
    } else {
      g.HTMLElement = previousHTMLElement;
    }
  }
}

function createFakeCtx() {
  const callbacks: Array<() => void> = [];
  const ctx: IndicatorLifecycleContext & { isInvalid: boolean; invalidate(): void } = {
    isInvalid: false,
    onInvalidated(cb) {
      callbacks.push(cb);
    },
    invalidate() {
      ctx.isInvalid = true;
      for (const cb of callbacks) cb();
    },
  };
  return ctx;
}

function getNumberFlowDigits(speedNumberEl: FakeElement): string[] {
  const flowShadow = speedNumberEl.shadowRoot;
  assert.ok(flowShadow, "NumberFlowLite should attach an open ShadowRoot");
  return flowShadow
    .findAllByPart("digit")
    .map((digitEl) => digitEl.style.getPropertyValue("--current"));
}

function getNumberFlowAriaLabel(speedNumberEl: FakeElement): string | null {
  const internals = (speedNumberEl as unknown as { _internals?: { ariaLabel: string | null } })
    ._internals;
  return internals?.ariaLabel ?? null;
}

describe("formatSpeedValue", () => {
  test("formats speeds identically to SPEED_NUMBER_FORMAT (1 decimal place, en-US)", () => {
    assert.equal(formatSpeedValue(2), "2.0");
    assert.equal(formatSpeedValue(2.5), "2.5");
    assert.equal(formatSpeedValue(1.75), "1.8");
    assert.equal(formatSpeedValue(10), "10.0");
    assert.equal(formatSpeedValue(0), "0.0");
    assert.equal(formatSpeedValue(-0), "0.0");
    assert.equal(formatSpeedValue(Number.NaN), "0.0");
    assert.equal(formatSpeedValue(Number.POSITIVE_INFINITY), "0.0");
  });
});

describe("createIndicator", () => {
  test("lazily mounts nothing on creation, hide, or setSpeed while idle", () => {
    withFakeDocument({}, (doc) => {
      const ctx = createFakeCtx();
      const indicator = createIndicator(ctx, doc as unknown as Document);

      assert.equal(indicator.isVisible(), false);
      assert.equal(doc.documentElement.children.length, 0);
      assert.equal(doc.createdSheets.length, 0);
      assert.equal(doc.listenerCount("fullscreenchange"), 0);

      indicator.setSpeed(3.0);
      indicator.hide();

      assert.equal(doc.documentElement.children.length, 0);
      assert.equal(doc.createdSheets.length, 0);
      assert.equal(doc.listenerCount("fullscreenchange"), 0);
    });
  });

  test("mounts Shadow DOM pill with NumberFlowLite host, transform positioning, popover, and FastForward SVG", () => {
    withFakeDocument({}, (doc) => {
      const ctx = createFakeCtx();
      const indicator = createIndicator(ctx, doc as unknown as Document);

      indicator.show({ speed: 2, position: { x: 640, y: 252 }, status: "active" });

      assert.equal(indicator.isVisible(), true);
      assert.equal(doc.documentElement.children.length, 1);

      const host = doc.documentElement.children[0];
      assert.equal(host.tagName, "speedhold-ui");
      assert.ok(host.shadowRoot);
      assert.equal(host.shadowRoot.mode, "open");
      assert.equal(doc.createdSheets.length, 1);
      assert.equal(host.shadowRoot.adoptedStyleSheets?.length, 1);
      assert.equal(host.shadowRoot.adoptedStyleSheets?.[0].cssText, INDICATOR_CSS);

      const wrapper = host.shadowRoot.findByClass("wrapper");
      assert.ok(wrapper);
      assert.equal(wrapper.getAttribute("popover"), "manual");
      assert.equal(wrapper.getAttribute("aria-hidden"), "true");
      assert.equal(wrapper.style.transform, "translate3d(640px, 252px, 0) translateX(-50%)");
      assert.equal(wrapper.showPopoverCalls, 1);
      assert.equal(wrapper.hidePopoverCalls, 0);

      const box = host.shadowRoot.findByClass("box");
      assert.ok(box);
      assert.equal(box.dataset.status, "active");

      const speedNumber = host.shadowRoot.findByClass("speed-number");
      assert.ok(speedNumber);
      assert.equal(speedNumber.getAttribute("data-will-change"), "");
      assert.equal(getNumberFlowAriaLabel(speedNumber), "2.0×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["2", "0"]);
      assert.equal(speedNumber.shadowRoot?.findByPart("suffix")?.textContent, "×");

      const svg = host.shadowRoot.findByTag("svg");
      assert.ok(svg);
      assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
      assert.equal(svg.getAttribute("width"), "16");
      assert.equal(svg.getAttribute("height"), "16");
      assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
      assert.equal(svg.children.length, 2);
      assert.equal(svg.children[0].tagName, "path");
      assert.equal(svg.children[1].tagName, "path");
    });
  });

  test("steps digits smoothly via NumberFlowLite including multi-digit transitions", () => {
    withFakeDocument({}, (doc) => {
      const indicator = createIndicator(undefined, doc as unknown as Document);

      indicator.show({ speed: 2.0, position: { x: 100, y: 50 }, status: "active" });
      const speedNumber = doc.documentElement.children[0].shadowRoot!.findByClass("speed-number")!;

      assert.equal(getNumberFlowAriaLabel(speedNumber), "2.0×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["2", "0"]);

      indicator.setSpeed(2.5);
      assert.equal(getNumberFlowAriaLabel(speedNumber), "2.5×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["2", "5"]);

      indicator.setSpeed(3.0);
      assert.equal(getNumberFlowAriaLabel(speedNumber), "3.0×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["3", "0"]);

      indicator.setSpeed(10.0);
      assert.equal(getNumberFlowAriaLabel(speedNumber), "10.0×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["1", "0", "0"]);

      indicator.setSpeed(9.5);
      assert.equal(getNumberFlowAriaLabel(speedNumber), "9.5×");
      assert.deepEqual(getNumberFlowDigits(speedNumber), ["9", "5"]);
    });
  });

  test("skips redundant DOM writes on steady-state show updates and updates buffering status", () => {
    withFakeDocument({}, (doc) => {
      const indicator = createIndicator(undefined, doc as unknown as Document);

      indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "active" });
      const shadow = doc.documentElement.children[0].shadowRoot!;
      const wrapper = shadow.findByClass("wrapper")!;
      const box = shadow.findByClass("box")!;
      const speedNumber = shadow.findByClass("speed-number")!;
      const initialDataRef = (speedNumber as unknown as { _data?: unknown })._data;

      assert.equal(wrapper.style.transformWrites, 1);

      // Identical state -> zero additional transform or NumberFlow data writes.
      indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "active" });
      assert.equal(wrapper.style.transformWrites, 1);
      assert.equal((speedNumber as unknown as { _data?: unknown })._data, initialDataRef);

      // Status change to buffering without position change.
      indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "buffering" });
      assert.equal(box.dataset.status, "buffering");
      assert.equal(wrapper.style.transformWrites, 1);

      // Position change updates transform.
      indicator.show({ speed: 2.0, position: { x: 320, y: 140 }, status: "buffering" });
      assert.equal(wrapper.style.transform, "translate3d(320px, 140px, 0) translateX(-50%)");
      assert.equal(wrapper.style.transformWrites, 2);
    });
  });

  test("re-promotes popover on fullscreenchange only while visible and cleans up completely on hide", () => {
    withFakeDocument({}, (doc) => {
      const indicator = createIndicator(undefined, doc as unknown as Document);

      indicator.show({ speed: 2.0, position: { x: 500, y: 200 }, status: "active" });
      const wrapper = doc.documentElement.children[0].shadowRoot!.findByClass("wrapper")!;

      assert.equal(doc.listenerCount("fullscreenchange"), 1);
      assert.equal(wrapper.showPopoverCalls, 1);
      assert.equal(wrapper.hidePopoverCalls, 0);

      doc.dispatch("fullscreenchange");
      assert.equal(wrapper.hidePopoverCalls, 1);
      assert.equal(wrapper.showPopoverCalls, 2);

      indicator.hide();
      assert.equal(indicator.isVisible(), false);
      assert.equal(doc.documentElement.children.length, 0);
      assert.equal(doc.listenerCount("fullscreenchange"), 0);
      assert.equal(wrapper.hidePopoverCalls, 2);

      // Fullscreen change after hide does nothing.
      doc.dispatch("fullscreenchange");
      assert.equal(wrapper.showPopoverCalls, 2);

      // Re-showing reuses cached CSSStyleSheet and mounts fresh host.
      indicator.show({ speed: 3.5, position: { x: 400, y: 100 }, status: "active" });
      assert.equal(doc.documentElement.children.length, 1);
      assert.equal(doc.createdSheets.length, 1);
      assert.equal(doc.listenerCount("fullscreenchange"), 1);
    });
  });

  test("handles missing popover API and throwing popover calls gracefully", () => {
    withFakeDocument({ supportsPopover: false }, (noPopoverDoc) => {
      const noPopoverIndicator = createIndicator(undefined, noPopoverDoc as unknown as Document);

      noPopoverIndicator.show({ speed: 2.0, position: { x: 200, y: 100 }, status: "active" });
      const wrapper = noPopoverDoc.documentElement.children[0].shadowRoot!.findByClass("wrapper")!;
      assert.equal(wrapper.getAttribute("popover"), null);
      assert.equal(noPopoverDoc.listenerCount("fullscreenchange"), 0);
      assert.equal(wrapper.style.transform, "translate3d(200px, 100px, 0) translateX(-50%)");
      noPopoverIndicator.hide();
      assert.equal(noPopoverDoc.documentElement.children.length, 0);
    });

    withFakeDocument({ throwOnShowPopover: true, throwOnHidePopover: true }, (throwingDoc) => {
      const throwingIndicator = createIndicator(undefined, throwingDoc as unknown as Document);

      assert.doesNotThrow(() => {
        throwingIndicator.show({ speed: 2.0, position: { x: 200, y: 100 }, status: "active" });
        throwingDoc.dispatch("fullscreenchange");
        throwingIndicator.hide();
      });
      assert.equal(throwingDoc.documentElement.children.length, 0);
    });
  });

  test("falls back to ShadowRoot <style> when adoptedStyleSheets is unsupported or throws", () => {
    withFakeDocument({ supportsConstructableStyleSheet: false }, (noSheetDoc) => {
      const indicator1 = createIndicator(undefined, noSheetDoc as unknown as Document);
      indicator1.show({ speed: 2.0, position: { x: 100, y: 100 }, status: "active" });
      const style1 = noSheetDoc.documentElement.children[0].shadowRoot!.findByTag("style");
      assert.ok(style1);
      assert.equal(style1.textContent, INDICATOR_CSS);
    });

    withFakeDocument({ throwOnAdoptedStyleSheets: true }, (throwingAdoptedDoc) => {
      const indicator2 = createIndicator(undefined, throwingAdoptedDoc as unknown as Document);
      indicator2.show({ speed: 2.0, position: { x: 100, y: 100 }, status: "active" });
      const style2 = throwingAdoptedDoc.documentElement.children[0].shadowRoot!.findByTag("style");
      assert.ok(style2);
      assert.equal(style2.textContent, INDICATOR_CSS);
    });
  });

  test("re-attaches host if host page detaches it while active", () => {
    withFakeDocument({}, (doc) => {
      const indicator = createIndicator(undefined, doc as unknown as Document);

      indicator.show({ speed: 2.0, position: { x: 100, y: 100 }, status: "active" });
      const host = doc.documentElement.children[0];
      const wrapper = host.shadowRoot!.findByClass("wrapper")!;

      host.remove();
      assert.equal(doc.documentElement.children.length, 0);

      indicator.show({ speed: 2.5, position: { x: 110, y: 100 }, status: "active" });
      assert.equal(doc.documentElement.children.length, 1);
      assert.equal(doc.documentElement.children[0], host);
      assert.equal(wrapper.showPopoverCalls, 2);
    });
  });

  test("cleans up on context invalidation and prevents mounting after invalidation", () => {
    withFakeDocument({}, (doc) => {
      const ctx = createFakeCtx();
      const indicator = createIndicator(ctx, doc as unknown as Document);

      indicator.show({ speed: 2.0, position: { x: 250, y: 120 }, status: "active" });
      assert.equal(doc.documentElement.children.length, 1);
      assert.equal(doc.listenerCount("fullscreenchange"), 1);

      ctx.invalidate();
      assert.equal(indicator.isVisible(), false);
      assert.equal(doc.documentElement.children.length, 0);
      assert.equal(doc.listenerCount("fullscreenchange"), 0);

      // Subsequent show/setSpeed after invalidation are no-ops.
      indicator.show({ speed: 3.0, position: { x: 250, y: 120 }, status: "active" });
      indicator.setSpeed(4.0);
      assert.equal(indicator.isVisible(), false);
      assert.equal(doc.documentElement.children.length, 0);
    });
  });

  test("CSS respects prefers-reduced-motion, isolates host styles, and styles NumberFlow suffix", () => {
    assert.ok(INDICATOR_CSS.includes("all: initial !important;"));
    assert.ok(INDICATOR_CSS.includes(".speed-number::part(suffix)"));
    assert.ok(INDICATOR_CSS.includes("@media (prefers-reduced-motion: no-preference)"));
    assert.ok(INDICATOR_CSS.includes("@media (prefers-reduced-motion: reduce)"));
  });
});
