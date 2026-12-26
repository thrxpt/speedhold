import type { IndicatorPosition } from "@/utils/indicator-position";
import type { PlaybackIndicatorStatus } from "@/utils/playback-override";

const HOST_TAG = "speedhold-ui";
const SVG_NS = "http://www.w3.org/2000/svg";
const SPEED_SUFFIX = "×";
const DIGIT_COUNT = 10;
const FAST_FORWARD_PATHS = [
  "M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z",
  "M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z",
] as const;

export const INDICATOR_CSS = `:host {
  all: initial !important;
  position: fixed !important;
  inset: 0 auto auto 0 !important;
  width: 0 !important;
  height: 0 !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
  --text: #eeeeee;
  --text-dim: #a0a0a0;
}

.wrapper {
  position: fixed;
  inset: 0 auto auto 0;
  width: max-content;
  height: auto;
  margin: 0;
  border: 0;
  padding: 0;
  background: transparent;
  overflow: visible;
  pointer-events: none;
  will-change: transform;
}

.wrapper::backdrop {
  pointer-events: none;
  background: transparent;
}

.box {
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 18px;
  border-radius: 9999px;
}

.box[data-status="buffering"] {
  opacity: 0.55;
}

.speed {
  display: inline-flex;
  align-items: center;
  color: var(--text);
  font-size: 20px;
  font-weight: 800;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-variant-numeric: tabular-nums;
  line-height: 24px;
  user-select: none;
}

.digits {
  display: inline-flex;
  align-items: center;
}

.digit-slot {
  display: inline-block;
  height: 24px;
  line-height: 24px;
  overflow: hidden;
  mask-image: linear-gradient(to bottom, transparent 0%, #000 14%, #000 86%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 14%, #000 86%, transparent 100%);
}

.digit-reel {
  display: flex;
  flex-direction: column;
  align-items: center;
  will-change: transform;
}

.digit-reel > span {
  display: block;
  height: 24px;
  line-height: 24px;
}

.literal {
  display: inline-block;
  height: 24px;
  line-height: 24px;
}

.suffix {
  font-size: 18px;
  color: var(--text-dim);
  margin-left: 1px;
  line-height: 24px;
}

.icon {
  display: block;
  flex-shrink: 0;
}

@keyframes appear {
  from {
    opacity: 0;
    transform: scale(0.98);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .box {
    animation: appear 0.15s ease-out;
    transition: opacity 0.18s ease-out;
  }

  .digit-reel {
    transition: transform 220ms cubic-bezier(0.23, 1, 0.32, 1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .box {
    animation: none;
    transition: none;
  }

  .digit-reel {
    transition: none;
  }
}`;

export interface IndicatorRenderState {
  readonly speed: number;
  readonly position: IndicatorPosition;
  readonly status: PlaybackIndicatorStatus;
}

export interface IndicatorLifecycleContext {
  readonly isInvalid?: boolean;
  onInvalidated(callback: () => void): void;
}

export interface IndicatorController {
  show(state: IndicatorRenderState): void;
  setSpeed(speed: number): void;
  hide(): void;
  destroy(): void;
  isVisible(): boolean;
}

interface DigitSlotRef {
  readonly reel: HTMLSpanElement;
  digit: number;
}

interface MountedNodes {
  readonly host: HTMLElement;
  readonly wrapper: HTMLDivElement;
  readonly box: HTMLDivElement;
  readonly digitsContainer: HTMLSpanElement;
  readonly supportsPopover: boolean;
  pattern: string;
  digitSlots: DigitSlotRef[];
}

let speedFormatter: Intl.NumberFormat | undefined;

export function formatSpeedValue(speed: number): string {
  const safe = Number.isFinite(speed) ? (Object.is(speed, -0) ? 0 : speed) : 0;
  speedFormatter ??= new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return speedFormatter.format(safe);
}

function isAsciiDigit(char: string): boolean {
  const code = char.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function getDigitTransform(digit: number): string {
  return `translate3d(0, -${digit * 10}%, 0)`;
}

function getPositionTransform(position: IndicatorPosition): string {
  return `translate3d(${position.x}px, ${position.y}px, 0) translateX(-50%)`;
}

function hasPopoverApi(element: HTMLElement): boolean {
  return typeof element.showPopover === "function" && typeof element.hidePopover === "function";
}

function createFastForwardIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "var(--text)");
  svg.setAttribute("stroke", "none");
  svg.setAttribute("aria-hidden", "true");

  for (const d of FAST_FORWARD_PATHS) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }

  return svg;
}

function createDigitSlot(
  doc: Document,
  digit: number,
): { slot: HTMLSpanElement; ref: DigitSlotRef } {
  const slot = doc.createElement("span");
  slot.className = "digit-slot";

  const reel = doc.createElement("span");
  reel.className = "digit-reel";
  reel.style.transform = getDigitTransform(digit);

  for (let i = 0; i < DIGIT_COUNT; i++) {
    const cell = doc.createElement("span");
    cell.textContent = String(i);
    reel.appendChild(cell);
  }

  slot.appendChild(reel);
  return { slot, ref: { reel, digit } };
}

function computePattern(formatted: string): string {
  let pattern = "";
  for (let i = 0; i < formatted.length; i++) {
    const char = formatted[i];
    pattern += isAsciiDigit(char) ? "d" : char;
  }
  return pattern;
}

function renderFormattedSpeed(nodes: MountedNodes, doc: Document, formatted: string): void {
  const nextPattern = computePattern(formatted);

  if (nodes.pattern === nextPattern) {
    let slotIndex = 0;
    for (let i = 0; i < formatted.length; i++) {
      const char = formatted[i];
      if (!isAsciiDigit(char)) continue;

      const digit = char.charCodeAt(0) - 48;
      const slotRef = nodes.digitSlots[slotIndex++];
      if (slotRef && slotRef.digit !== digit) {
        slotRef.digit = digit;
        slotRef.reel.style.transform = getDigitTransform(digit);
      }
    }
    return;
  }

  nodes.digitsContainer.textContent = "";
  const nextSlots: DigitSlotRef[] = [];

  for (let i = 0; i < formatted.length; i++) {
    const char = formatted[i];
    if (isAsciiDigit(char)) {
      const digit = char.charCodeAt(0) - 48;
      const { slot, ref } = createDigitSlot(doc, digit);
      nextSlots.push(ref);
      nodes.digitsContainer.appendChild(slot);
    } else {
      const literal = doc.createElement("span");
      literal.className = "literal";
      literal.textContent = char;
      nodes.digitsContainer.appendChild(literal);
    }
  }

  nodes.pattern = nextPattern;
  nodes.digitSlots = nextSlots;
}

export function createIndicator(
  ctx?: IndicatorLifecycleContext,
  doc: Document = document,
): IndicatorController {
  let destroyed = false;
  let nodes: MountedNodes | null = null;
  let cachedSheet: CSSStyleSheet | null | undefined;
  let listeningFullscreen = false;

  let lastX = Number.NaN;
  let lastY = Number.NaN;
  let lastSpeedText = "";
  let lastStatus: PlaybackIndicatorStatus | "" = "";

  const getStyleSheet = (): CSSStyleSheet | null => {
    if (cachedSheet !== undefined) return cachedSheet;

    try {
      const Ctor = doc.defaultView?.CSSStyleSheet ?? globalThis.CSSStyleSheet;
      if (typeof Ctor === "function") {
        const sheet = new Ctor();
        if (typeof sheet.replaceSync === "function") {
          sheet.replaceSync(INDICATOR_CSS);
          cachedSheet = sheet;
          return sheet;
        }
      }
    } catch {
      // Fall back to <style> inside ShadowRoot.
    }

    cachedSheet = null;
    return null;
  };

  const attachStyles = (shadowRoot: ShadowRoot): void => {
    const sheet = getStyleSheet();
    if (sheet && Array.isArray(shadowRoot.adoptedStyleSheets)) {
      try {
        shadowRoot.adoptedStyleSheets = [sheet];
        return;
      } catch {
        // Fall back to <style> inside ShadowRoot.
      }
    }

    const style = doc.createElement("style");
    style.textContent = INDICATOR_CSS;
    shadowRoot.appendChild(style);
  };

  const promotePopover = (): void => {
    if (!nodes || !nodes.supportsPopover || !nodes.wrapper.isConnected) return;

    // Fullscreen may have entered the top layer above the open indicator.
    try {
      nodes.wrapper.hidePopover();
    } catch {
      // Ignore if popover was not open.
    }

    try {
      nodes.wrapper.showPopover();
    } catch {
      // Ignore if top-layer promotion is unavailable in current DOM state.
    }
  };

  const attachFullscreenListener = (): void => {
    if (listeningFullscreen || !nodes?.supportsPopover) return;
    doc.addEventListener("fullscreenchange", promotePopover);
    listeningFullscreen = true;
  };

  const detachFullscreenListener = (): void => {
    if (!listeningFullscreen) return;
    doc.removeEventListener("fullscreenchange", promotePopover);
    listeningFullscreen = false;
  };

  const mount = (state: IndicatorRenderState): MountedNodes | null => {
    const mountTarget = doc.documentElement ?? doc.body;
    if (!mountTarget) return null;

    const host = doc.createElement(HOST_TAG);
    if (typeof host.attachShadow !== "function") return null;

    let shadowRoot: ShadowRoot;
    try {
      shadowRoot = host.attachShadow({ mode: "open" });
    } catch {
      return null;
    }

    attachStyles(shadowRoot);

    const wrapper = doc.createElement("div");
    wrapper.className = "wrapper";
    wrapper.setAttribute("aria-hidden", "true");
    const supportsPopover = hasPopoverApi(wrapper);
    if (supportsPopover) {
      wrapper.setAttribute("popover", "manual");
    }

    const box = doc.createElement("div");
    box.className = "box";
    box.dataset.status = state.status;

    const speedEl = doc.createElement("div");
    speedEl.className = "speed";

    const digitsContainer = doc.createElement("span");
    digitsContainer.className = "digits";

    const suffix = doc.createElement("span");
    suffix.className = "suffix";
    suffix.textContent = SPEED_SUFFIX;

    speedEl.appendChild(digitsContainer);
    speedEl.appendChild(suffix);
    box.appendChild(speedEl);
    box.appendChild(createFastForwardIcon(doc));
    wrapper.appendChild(box);
    shadowRoot.appendChild(wrapper);

    const mounted: MountedNodes = {
      host,
      wrapper,
      box,
      digitsContainer,
      supportsPopover,
      pattern: "",
      digitSlots: [],
    };

    const formatted = formatSpeedValue(state.speed);
    renderFormattedSpeed(mounted, doc, formatted);
    wrapper.style.transform = getPositionTransform(state.position);

    mountTarget.appendChild(host);

    nodes = mounted;
    lastX = state.position.x;
    lastY = state.position.y;
    lastSpeedText = formatted;
    lastStatus = state.status;

    if (supportsPopover) {
      try {
        wrapper.showPopover();
      } catch {
        // Ignore if popover cannot be opened in current state.
      }
      attachFullscreenListener();
    }

    return mounted;
  };

  const hide = (): void => {
    if (!nodes) return;

    detachFullscreenListener();
    if (nodes.supportsPopover) {
      try {
        nodes.wrapper.hidePopover();
      } catch {
        // Ignore if already closed or disconnected.
      }
    }

    nodes.host.remove();
    nodes = null;
    lastX = Number.NaN;
    lastY = Number.NaN;
    lastSpeedText = "";
    lastStatus = "";
  };

  const show = (state: IndicatorRenderState): void => {
    if (destroyed || ctx?.isInvalid) return;

    if (!nodes) {
      mount(state);
      return;
    }

    if (!nodes.host.isConnected) {
      const mountTarget = doc.documentElement ?? doc.body;
      if (mountTarget) {
        mountTarget.appendChild(nodes.host);
        promotePopover();
      }
    }

    if (state.position.x !== lastX || state.position.y !== lastY) {
      lastX = state.position.x;
      lastY = state.position.y;
      nodes.wrapper.style.transform = getPositionTransform(state.position);
    }

    if (state.status !== lastStatus) {
      lastStatus = state.status;
      nodes.box.dataset.status = state.status;
    }

    const formatted = formatSpeedValue(state.speed);
    if (formatted !== lastSpeedText) {
      lastSpeedText = formatted;
      renderFormattedSpeed(nodes, doc, formatted);
    }
  };

  const setSpeed = (speed: number): void => {
    if (!nodes || destroyed || ctx?.isInvalid) return;

    const formatted = formatSpeedValue(speed);
    if (formatted === lastSpeedText) return;

    lastSpeedText = formatted;
    renderFormattedSpeed(nodes, doc, formatted);
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    hide();
    cachedSheet = undefined;
  };

  ctx?.onInvalidated(destroy);

  return {
    show,
    setSpeed,
    hide,
    destroy,
    isVisible: () => nodes !== null,
  };
}
