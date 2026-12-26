import type NumberFlowLite from "number-flow/lite";

import type { IndicatorPosition } from "@/utils/indicator-position";
import type { PlaybackIndicatorStatus } from "@/utils/playback-override";
import {
  createSpeedNumberFlow,
  DEFAULT_SPEED_NUMBER_FORMATTER,
  formatSpeedNumberData,
  INDICATOR_SPEED_TIMING,
  SPEED_NUMBER_SUFFIX,
} from "@/utils/speed-number";

const HOST_TAG = "speedhold-ui";
const SVG_NS = "http://www.w3.org/2000/svg";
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
  user-select: none;
}

.speed-number {
  --number-flow-mask-height: 0.2em;
  --number-flow-mask-width: 0.2em;
  margin-block: -2px;
}

.speed-number::part(suffix) {
  font-size: 18px;
  color: var(--text-dim);
  margin-left: 1px;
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
}

@media (prefers-reduced-motion: reduce) {
  .box {
    animation: none;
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

interface MountedNodes {
  readonly host: HTMLElement;
  readonly wrapper: HTMLDivElement;
  readonly box: HTMLDivElement;
  readonly speedFlow: NumberFlowLite;
  readonly supportsPopover: boolean;
}

export function formatSpeedValue(speed: number): string {
  const safe = Number.isFinite(speed) ? (Object.is(speed, -0) ? 0 : speed) : 0;
  return DEFAULT_SPEED_NUMBER_FORMATTER.format(safe);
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

    const speedNumberEl = doc.createElement("span");
    speedNumberEl.className = "speed-number";
    speedNumberEl.setAttribute("data-will-change", "");

    speedEl.appendChild(speedNumberEl);
    box.appendChild(speedEl);
    box.appendChild(createFastForwardIcon(doc));
    wrapper.appendChild(box);
    shadowRoot.appendChild(wrapper);

    const speedFlow = createSpeedNumberFlow(speedNumberEl, {
      timing: INDICATOR_SPEED_TIMING,
      animated: true,
    });
    const speedData = formatSpeedNumberData(state.speed, SPEED_NUMBER_SUFFIX);
    speedFlow.data = speedData;

    wrapper.style.transform = getPositionTransform(state.position);

    mountTarget.appendChild(host);

    const mounted: MountedNodes = {
      host,
      wrapper,
      box,
      speedFlow,
      supportsPopover,
    };

    nodes = mounted;
    lastX = state.position.x;
    lastY = state.position.y;
    lastSpeedText = speedData.valueAsString;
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

    const speedData = formatSpeedNumberData(state.speed, SPEED_NUMBER_SUFFIX);
    if (speedData.valueAsString !== lastSpeedText) {
      lastSpeedText = speedData.valueAsString;
      nodes.speedFlow.data = speedData;
    }
  };

  const setSpeed = (speed: number): void => {
    if (!nodes || destroyed || ctx?.isInvalid) return;

    const speedData = formatSpeedNumberData(speed, SPEED_NUMBER_SUFFIX);
    if (speedData.valueAsString === lastSpeedText) return;

    lastSpeedText = speedData.valueAsString;
    nodes.speedFlow.data = speedData;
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
