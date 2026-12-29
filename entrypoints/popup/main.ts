import "@/assets/style.css";
import "./popup.css";
import { browser } from "wxt/browser";

import { detectKeybindPlatform } from "@/utils/keybind";
import { type ActivationMode } from "@/utils/settings-schema";
import {
  createSpeedNumberFlow,
  formatSpeedNumberData,
  POPUP_SPEED_TIMING,
  SPEED_NUMBER_SUFFIX,
} from "@/utils/speed-number";
import { MAX_SPEED, MIN_SPEED } from "@/utils/speed-step";
import { readSettings, watchSettings, writeSettings } from "@/utils/storage";

import {
  createPopupController,
  type PopupSettings,
  type PopupState,
  type PopupStoragePort,
  type StorageChangedListener,
} from "./popup-controller";
import { computeVirtualWindow } from "./virtual-list";

const SVG_NS = "http://www.w3.org/2000/svg";

const byId = <T extends Element>(id: string): T => document.getElementById(id) as unknown as T;

function buildRemoveIconTemplate(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of [
    ["width", "12"],
    ["height", "12"],
    ["viewBox", "0 0 24 24"],
    ["fill", "none"],
    ["stroke", "currentColor"],
    ["stroke-width", "2"],
    ["stroke-linecap", "round"],
    ["stroke-linejoin", "round"],
    ["aria-hidden", "true"],
  ]) {
    svg.setAttribute(k, v);
  }
  for (const d of ["M18 6 6 18", "m6 6 12 12"]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

interface DisabledSiteRow {
  readonly li: HTMLLIElement;
  readonly hostSpan: HTMLSpanElement;
  readonly removeBtn: HTMLButtonElement;
}

function createSpacer(): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "disabled-sites-spacer";
  li.setAttribute("aria-hidden", "true");
  return li;
}

function createBrowserPopupStoragePort(): PopupStoragePort {
  const unwatchers = new Map<StorageChangedListener, () => void>();
  return {
    getSync: async () => {
      const settings = await readSettings();
      return { ...settings };
    },
    setSync: (items: Partial<PopupSettings>) => writeSettings(items),
    addChangedListener: (listener: StorageChangedListener) => {
      const unwatch = watchSettings({
        disabledHosts(hosts) {
          listener({ disabledHosts: { newValue: hosts } }, "sync");
        },
      });
      unwatchers.set(listener, unwatch);
    },
    removeChangedListener: (listener: StorageChangedListener) => {
      const unwatch = unwatchers.get(listener);
      if (unwatch) {
        unwatchers.delete(listener);
        unwatch();
      }
    },
    queryActiveTabUrl: async () =>
      (await browser.tabs.query({ active: true, currentWindow: true }))[0]?.url ?? null,
  };
}

function initPopup(): void {
  const resetBtn = byId<HTMLButtonElement>("reset-btn");
  const speedNumberEl = byId<HTMLSpanElement>("speed-number");
  const speedFlow = createSpeedNumberFlow(speedNumberEl, {
    timing: POPUP_SPEED_TIMING,
    animated: false,
  });
  const decreaseBtn = byId<HTMLButtonElement>("decrease-btn");
  const increaseBtn = byId<HTMLButtonElement>("increase-btn");
  const speedSlider = byId<HTMLInputElement>("speed-slider");
  const presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(".preset-btn")).map(
    (btn) => ({ btn, value: Number(btn.dataset.preset) }),
  );

  const keybindBtn = byId<HTMLButtonElement>("keybind-btn");
  const modeInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="activation-mode"]'),
  );
  const overlayToggle = byId<HTMLInputElement>("overlay-toggle");
  const siteRow = byId<HTMLDivElement>("site-row");
  const siteHostEl = byId<HTMLSpanElement>("site-host");
  const siteToggle = byId<HTMLInputElement>("site-toggle");
  const speedStepHintEl = byId<HTMLParagraphElement>("speed-step-hint");

  const disabledSitesEl = byId<HTMLDivElement>("disabled-sites");
  const disabledSitesToggle = byId<HTMLButtonElement>("disabled-sites-toggle");
  const disabledSitesCountEl = byId<HTMLSpanElement>("disabled-sites-count");
  const disabledSitesChevron = byId<SVGElement>("disabled-sites-chevron");
  const disabledSitesListEl = byId<HTMLUListElement>("disabled-sites-list");

  const removeIconTemplate = buildRemoveIconTemplate();
  const topSpacer = createSpacer();
  const bottomSpacer = createSpacer();
  const rowPool: DisabledSiteRow[] = [];

  const createRow = (): DisabledSiteRow => {
    const li = document.createElement("li");
    li.className = "disabled-site-item";
    const hostSpan = document.createElement("span");
    hostSpan.className = "disabled-site-host";
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-site-btn";
    removeBtn.append(removeIconTemplate.cloneNode(true));
    li.append(hostSpan, removeBtn);
    return { li, hostSpan, removeBtn };
  };

  let lastRenderedHosts: readonly string[] | null = null;
  let lastWindowStart = -1;
  let lastWindowEnd = -1;
  let lastShapeKey = "";

  let lastRenderedSpeed = Number.NaN;
  let lastRenderedHydrating = true;
  let lastRenderedKeybindKey = "";
  let lastRenderedActivationMode: ActivationMode | "" = "";
  let lastRenderedHost: string | null | undefined;
  let recordingListenersAttached = false;

  const renderVirtualList = (hosts: readonly string[], force: boolean): void => {
    const totalCount = hosts.length;
    if (totalCount === 0) {
      disabledSitesListEl.replaceChildren();
      lastRenderedHosts = hosts;
      lastWindowStart = 0;
      lastWindowEnd = 0;
      lastShapeKey = "";
      return;
    }

    const win = computeVirtualWindow({
      totalCount,
      scrollTop: disabledSitesListEl.scrollTop,
    });

    if (
      !force &&
      lastRenderedHosts === hosts &&
      lastWindowStart === win.startIndex &&
      lastWindowEnd === win.endIndex
    ) {
      return;
    }

    lastRenderedHosts = hosts;
    lastWindowStart = win.startIndex;
    lastWindowEnd = win.endIndex;

    const hasTop = win.topSpacerHeight > 0;
    const hasBottom = win.bottomSpacerHeight > 0;
    const visibleCount = win.endIndex - win.startIndex;
    while (rowPool.length < visibleCount) {
      rowPool.push(createRow());
    }

    if (hasTop) topSpacer.style.height = `${win.topSpacerHeight}px`;
    if (hasBottom) bottomSpacer.style.height = `${win.bottomSpacerHeight}px`;

    for (let i = 0; i < visibleCount; i++) {
      const host = hosts[win.startIndex + i];
      const row = rowPool[i];
      if (row.hostSpan.textContent !== host) {
        row.hostSpan.textContent = host;
        row.hostSpan.title = host;
        row.removeBtn.dataset.host = host;
        row.removeBtn.title = `Enable on ${host}`;
        row.removeBtn.setAttribute("aria-label", `Enable SpeedHold on ${host}`);
      }
    }

    const shapeKey = `${hasTop ? 1 : 0}:${visibleCount}:${hasBottom ? 1 : 0}`;
    if (shapeKey !== lastShapeKey) {
      lastShapeKey = shapeKey;
      const frag = document.createDocumentFragment();
      if (hasTop) frag.append(topSpacer);
      for (let i = 0; i < visibleCount; i++) {
        frag.append(rowPool[i].li);
      }
      if (hasBottom) frag.append(bottomSpacer);
      disabledSitesListEl.replaceChildren(frag);
    }
  };

  const syncRecordingListeners = (isRecording: boolean): void => {
    if (isRecording === recordingListenersAttached) return;
    if (isRecording) {
      window.addEventListener("keydown", onWindowKeydown);
      window.addEventListener("keyup", onWindowKeyup);
      window.addEventListener("blur", onWindowBlur);
    } else {
      window.removeEventListener("keydown", onWindowKeydown);
      window.removeEventListener("keyup", onWindowKeyup);
      window.removeEventListener("blur", onWindowBlur);
    }
    recordingListenersAttached = isRecording;
  };

  const render = (state: Readonly<PopupState>): void => {
    if (state.playbackSpeed !== lastRenderedSpeed) {
      lastRenderedSpeed = state.playbackSpeed;
      const speedData = formatSpeedNumberData(state.playbackSpeed, SPEED_NUMBER_SUFFIX);
      speedFlow.data = speedData;
      speedNumberEl.setAttribute("aria-label", speedData.valueAsString);

      const sliderValue = String(state.playbackSpeed);
      if (speedSlider.value !== sliderValue) speedSlider.value = sliderValue;
      decreaseBtn.disabled = state.playbackSpeed <= MIN_SPEED;
      increaseBtn.disabled = state.playbackSpeed >= MAX_SPEED;

      for (const { btn, value } of presetBtns) {
        btn.classList.toggle("active", state.playbackSpeed === value);
      }
    }

    if (state.isHydrating !== lastRenderedHydrating) {
      lastRenderedHydrating = state.isHydrating;
      speedFlow.animated = !state.isHydrating;
    }

    syncRecordingListeners(state.isRecording);
    const parts = controller.getKeybindParts();
    const title = controller.getKeybindTitle();
    const keybindKey = `${state.isRecording ? 1 : 0}|${parts.join("\0")}|${title}`;
    if (keybindKey !== lastRenderedKeybindKey) {
      lastRenderedKeybindKey = keybindKey;
      keybindBtn.classList.toggle("recording", state.isRecording);
      keybindBtn.title = title;
      keybindBtn.setAttribute("aria-label", title);

      const frag = document.createDocumentFragment();
      for (let i = 0; i < parts.length; i++) {
        const kbd = document.createElement("kbd");
        kbd.className = state.isRecording && i === parts.length - 1 ? "keycap pending" : "keycap";
        kbd.textContent = parts[i];
        frag.append(kbd);
      }
      keybindBtn.replaceChildren(frag);
    }

    if (state.activationMode !== lastRenderedActivationMode) {
      lastRenderedActivationMode = state.activationMode;
      for (const input of modeInputs) {
        input.checked = input.value === state.activationMode;
      }
      speedStepHintEl.textContent = controller.getSpeedStepHint();
    }

    if (overlayToggle.checked !== state.showIndicator) {
      overlayToggle.checked = state.showIndicator;
    }

    if (state.currentHost !== lastRenderedHost) {
      lastRenderedHost = state.currentHost;
      siteRow.hidden = !state.currentHost;
      if (state.currentHost) {
        siteHostEl.textContent = state.currentHost;
        siteHostEl.title = state.currentHost;
        siteToggle.setAttribute("aria-label", `Enable SpeedHold on ${state.currentHost}`);
      }
    }
    if (state.currentHost) {
      const enabledOnSite = controller.isEnabledOnSite();
      if (siteToggle.checked !== enabledOnSite) siteToggle.checked = enabledOnSite;
    }

    const disabledCount = state.disabledHosts.length;
    disabledSitesEl.hidden = disabledCount === 0;
    if (disabledCount > 0) {
      const countText = `(${disabledCount})`;
      if (disabledSitesCountEl.textContent !== countText) {
        disabledSitesCountEl.textContent = countText;
      }
      disabledSitesToggle.setAttribute("aria-expanded", String(state.showDisabledSites));
      disabledSitesChevron.classList.toggle("expanded", state.showDisabledSites);

      const wasHidden = disabledSitesListEl.hidden;
      disabledSitesListEl.hidden = !state.showDisabledSites;
      if (state.showDisabledSites) {
        renderVirtualList(
          state.disabledHosts,
          wasHidden || lastRenderedHosts !== state.disabledHosts,
        );
      }
    } else {
      disabledSitesListEl.hidden = true;
      disabledSitesListEl.replaceChildren();
      lastRenderedHosts = null;
      lastWindowStart = -1;
      lastWindowEnd = -1;
      lastShapeKey = "";
    }
  };

  const controller = createPopupController({
    platform: detectKeybindPlatform(),
    storage: createBrowserPopupStoragePort(),
    onStateChange: render,
  });

  const onWindowKeydown = (event: KeyboardEvent): void => {
    if (!controller.state.isRecording || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    controller.handleKeydown(event);
  };

  const onWindowKeyup = (event: KeyboardEvent): void => {
    if (!controller.state.isRecording) return;
    event.preventDefault();
    event.stopPropagation();
    controller.handleKeyup(event);
  };

  const onWindowBlur = (): void => {
    controller.handleBlur();
  };

  resetBtn.addEventListener("click", () => void controller.resetToDefaults());
  decreaseBtn.addEventListener("click", () => void controller.adjustSpeed(-0.1));
  increaseBtn.addEventListener("click", () => void controller.adjustSpeed(0.1));
  speedSlider.addEventListener("input", () => {
    controller.setSpeedFromSlider(Number(speedSlider.value));
  });
  speedSlider.addEventListener("change", () => void controller.flushPendingSpeedWrite());

  for (const { btn, value } of presetBtns) {
    btn.addEventListener("click", () => void controller.setSpeedImmediate(value));
  }

  keybindBtn.addEventListener("click", () => {
    if (controller.toggleRecording()) keybindBtn.blur();
  });

  for (const input of modeInputs) {
    input.addEventListener("change", () => {
      if (input.checked && (input.value === "hold" || input.value === "toggle")) {
        void controller.setActivationMode(input.value);
      }
    });
  }

  overlayToggle.addEventListener("change", () => {
    void controller.setShowIndicator(overlayToggle.checked);
  });

  siteToggle.addEventListener("change", () => {
    void controller.toggleCurrentSite(siteToggle.checked);
  });

  disabledSitesToggle.addEventListener("click", () => controller.toggleDisabledSitesList());

  disabledSitesListEl.addEventListener(
    "scroll",
    () => {
      if (controller.state.showDisabledSites) {
        renderVirtualList(controller.state.disabledHosts, false);
      }
    },
    { passive: true },
  );

  disabledSitesListEl.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const host = target?.closest<HTMLButtonElement>(".remove-site-btn")?.dataset.host;
    if (host) void controller.reenableHost(host);
  });

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      void controller.flushPendingSpeedWrite();
    }
  };

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    syncRecordingListeners(false);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    controller.destroy();
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", cleanup, { once: true });
  window.addEventListener("unload", cleanup, { once: true });

  render(controller.state);
  void controller.hydrate();
}

initPopup();
