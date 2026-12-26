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
  readonly transformWrites: number;
}

class FakeElement {
  readonly tagName: string;
  readonly namespaceURI: string;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | FakeShadowRoot | null = null;
  shadowRoot: FakeShadowRoot | null = null;
  className = "";

  private _textContent = "";

  showPopover?: () => void;
  hidePopover?: () => void;
  showPopoverCalls = 0;
  hidePopoverCalls = 0;

  readonly style: FakeStyle;

  constructor(
    tagName: string,
    namespaceURI: string,
    readonly options: FakeDocumentOptions,
  ) {
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;

    let transform = "";
    let transformWrites = 0;
    this.style = {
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

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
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
    if (name === "class") this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild<T extends FakeElement>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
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

  findByClass(className: string): FakeElement | null {
    if (this.className === className) return this;
    for (const child of this.children) {
      const found = child.findByClass(className);
      if (found) return found;
    }
    return null;
  }

  findAllByClass(className: string, out: FakeElement[] = []): FakeElement[] {
    if (this.className === className) out.push(this);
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
}

class FakeShadowRoot {
  readonly children: FakeElement[] = [];
  private _adoptedStyleSheets: FakeCSSStyleSheet[] = [];

  constructor(
    readonly host: FakeElement,
    readonly mode: ShadowRootMode,
    readonly options: FakeDocumentOptions,
  ) {}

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

  appendChild<T extends FakeElement>(child: T): T {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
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

function createFakeDocument(options: FakeDocumentOptions = {}) {
  const listeners = new Map<string, Set<EventListener>>();
  const createdSheets: FakeCSSStyleSheet[] = [];

  class TrackedCSSStyleSheet extends FakeCSSStyleSheet {
    constructor() {
      super();
      createdSheets.push(this);
    }
  }

  const root = new FakeElement("html", "http://www.w3.org/1999/xhtml", options);
  options.rootElement = root;

  const doc = {
    documentElement: root,
    body: null,
    defaultView: {
      CSSStyleSheet:
        options.supportsConstructableStyleSheet === false ? undefined : TrackedCSSStyleSheet,
    },
    createElement(tagName: string) {
      return new FakeElement(tagName, "http://www.w3.org/1999/xhtml", options);
    },
    createElementNS(ns: string, tagName: string) {
      return new FakeElement(tagName, ns, options);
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

  return doc;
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
    const doc = createFakeDocument();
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

  test("mounts Shadow DOM pill with exact structure, transform positioning, popover, and FastForward SVG", () => {
    const doc = createFakeDocument();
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

    const suffix = host.shadowRoot.findByClass("suffix");
    assert.equal(suffix?.textContent, "×");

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

  test("steps digits smoothly by updating reel transforms and reuses slots for same pattern", () => {
    const doc = createFakeDocument();
    const indicator = createIndicator(undefined, doc as unknown as Document);

    indicator.show({ speed: 2.0, position: { x: 100, y: 50 }, status: "active" });
    const shadow = doc.documentElement.children[0].shadowRoot!;

    const initialReels = shadow.findAllByClass("digit-reel");
    assert.equal(initialReels.length, 2);
    assert.equal(initialReels[0].style.transform, "translate3d(0, -20%, 0)");
    assert.equal(initialReels[1].style.transform, "translate3d(0, -0%, 0)");

    // Step 2.0 -> 2.5: only tenths reel updates, no DOM node recreation.
    indicator.setSpeed(2.5);
    const afterStepReels = shadow.findAllByClass("digit-reel");
    assert.equal(afterStepReels[0], initialReels[0]);
    assert.equal(afterStepReels[1], initialReels[1]);
    assert.equal(afterStepReels[0].style.transformWrites, 1);
    assert.equal(afterStepReels[1].style.transform, "translate3d(0, -50%, 0)");
    assert.equal(afterStepReels[1].style.transformWrites, 2);

    // Step 2.5 -> 3.0: both reels update cleanly.
    indicator.setSpeed(3.0);
    assert.equal(afterStepReels[0].style.transform, "translate3d(0, -30%, 0)");
    assert.equal(afterStepReels[1].style.transform, "translate3d(0, -0%, 0)");

    // Pattern change 3.0 -> 10.0 -> 9.5 rebuilds cleanly.
    indicator.setSpeed(10.0);
    const wideReels = shadow.findAllByClass("digit-reel");
    assert.equal(wideReels.length, 3);
    assert.equal(wideReels[0].style.transform, "translate3d(0, -10%, 0)");
    assert.equal(wideReels[1].style.transform, "translate3d(0, -0%, 0)");
    assert.equal(wideReels[2].style.transform, "translate3d(0, -0%, 0)");

    indicator.setSpeed(9.5);
    const narrowReels = shadow.findAllByClass("digit-reel");
    assert.equal(narrowReels.length, 2);
    assert.equal(narrowReels[0].style.transform, "translate3d(0, -90%, 0)");
    assert.equal(narrowReels[1].style.transform, "translate3d(0, -50%, 0)");
  });

  test("skips redundant DOM writes on steady-state show updates and updates buffering status", () => {
    const doc = createFakeDocument();
    const indicator = createIndicator(undefined, doc as unknown as Document);

    indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "active" });
    const shadow = doc.documentElement.children[0].shadowRoot!;
    const wrapper = shadow.findByClass("wrapper")!;
    const box = shadow.findByClass("box")!;
    const reels = shadow.findAllByClass("digit-reel");

    assert.equal(wrapper.style.transformWrites, 1);

    // Identical state -> zero additional transform writes.
    indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "active" });
    assert.equal(wrapper.style.transformWrites, 1);
    assert.equal(reels[0].style.transformWrites, 1);

    // Status change to buffering without position change.
    indicator.show({ speed: 2.0, position: { x: 300, y: 120 }, status: "buffering" });
    assert.equal(box.dataset.status, "buffering");
    assert.equal(wrapper.style.transformWrites, 1);

    // Position change updates transform.
    indicator.show({ speed: 2.0, position: { x: 320, y: 140 }, status: "buffering" });
    assert.equal(wrapper.style.transform, "translate3d(320px, 140px, 0) translateX(-50%)");
    assert.equal(wrapper.style.transformWrites, 2);
  });

  test("re-promotes popover on fullscreenchange only while visible and cleans up completely on hide", () => {
    const doc = createFakeDocument();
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

  test("handles missing popover API and throwing popover calls gracefully", () => {
    const noPopoverDoc = createFakeDocument({ supportsPopover: false });
    const noPopoverIndicator = createIndicator(undefined, noPopoverDoc as unknown as Document);

    noPopoverIndicator.show({ speed: 2.0, position: { x: 200, y: 100 }, status: "active" });
    const wrapper = noPopoverDoc.documentElement.children[0].shadowRoot!.findByClass("wrapper")!;
    assert.equal(wrapper.getAttribute("popover"), null);
    assert.equal(noPopoverDoc.listenerCount("fullscreenchange"), 0);
    assert.equal(wrapper.style.transform, "translate3d(200px, 100px, 0) translateX(-50%)");
    noPopoverIndicator.hide();
    assert.equal(noPopoverDoc.documentElement.children.length, 0);

    const throwingDoc = createFakeDocument({
      throwOnShowPopover: true,
      throwOnHidePopover: true,
    });
    const throwingIndicator = createIndicator(undefined, throwingDoc as unknown as Document);

    assert.doesNotThrow(() => {
      throwingIndicator.show({ speed: 2.0, position: { x: 200, y: 100 }, status: "active" });
      throwingDoc.dispatch("fullscreenchange");
      throwingIndicator.hide();
    });
    assert.equal(throwingDoc.documentElement.children.length, 0);
  });

  test("falls back to ShadowRoot <style> when adoptedStyleSheets is unsupported or throws", () => {
    const noSheetDoc = createFakeDocument({ supportsConstructableStyleSheet: false });
    const indicator1 = createIndicator(undefined, noSheetDoc as unknown as Document);
    indicator1.show({ speed: 2.0, position: { x: 100, y: 100 }, status: "active" });
    const style1 = noSheetDoc.documentElement.children[0].shadowRoot!.findByTag("style");
    assert.ok(style1);
    assert.equal(style1.textContent, INDICATOR_CSS);

    const throwingAdoptedDoc = createFakeDocument({ throwOnAdoptedStyleSheets: true });
    const indicator2 = createIndicator(undefined, throwingAdoptedDoc as unknown as Document);
    indicator2.show({ speed: 2.0, position: { x: 100, y: 100 }, status: "active" });
    const style2 = throwingAdoptedDoc.documentElement.children[0].shadowRoot!.findByTag("style");
    assert.ok(style2);
    assert.equal(style2.textContent, INDICATOR_CSS);
  });

  test("re-attaches host if host page detaches it while active", () => {
    const doc = createFakeDocument();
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

  test("cleans up on context invalidation and prevents mounting after invalidation", () => {
    const doc = createFakeDocument();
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

  test("CSS respects prefers-reduced-motion, isolates host styles, and avoids @property pollution", () => {
    assert.ok(INDICATOR_CSS.includes("all: initial !important;"));
    assert.ok(INDICATOR_CSS.includes("@media (prefers-reduced-motion: no-preference)"));
    assert.ok(INDICATOR_CSS.includes("@media (prefers-reduced-motion: reduce)"));
    assert.ok(!INDICATOR_CSS.includes("@property"));
  });
});
