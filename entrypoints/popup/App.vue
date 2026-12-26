<script lang="ts" setup>
import { ChevronDown, Minus, Plus, RotateCcw, X } from "@lucide/vue";
import NumberFlow from "@number-flow/vue";

import {
  createKeybindRecorder,
  detectKeybindPlatform,
  formatKeybindDescription,
  formatKeybindParts,
  type KeybindRecorder,
  type RecorderResult,
} from "@/utils/keybind";
import {
  POPUP_SPEED_TIMING,
  SPEED_NUMBER_FORMAT,
  SPEED_NUMBER_LOCALE,
  SPEED_OPACITY_TIMING,
} from "@/utils/speed-number";
import type { PartialSettings } from "@/utils/storage";

const platform = detectKeybindPlatform();
const speed = ref(DEFAULT_CONFIG.playbackSpeed);
const keybind = ref(DEFAULT_CONFIG.keybind);
const showIndicator = ref(DEFAULT_CONFIG.showIndicator);
const disabledHosts = ref<string[]>([...DEFAULT_CONFIG.disabledHosts]);
const showDisabledSites = ref(false);
const currentHost = ref<string | null>(null);
const isRecording = ref(false);
const recordingPreviewParts = ref<readonly string[]>(["..."]);
let recorder: KeybindRecorder | null = null;
const isHydrating = ref(true);
let unwatchSettings: (() => void) | undefined;

const persistSettings = (partial: PartialSettings): Promise<void> =>
  writeSettings(partial).catch((error: unknown) => {
    console.warn("SpeedHold could not save settings.", error);
  });

const speedWriter = createDebouncedWriter<number>((value) =>
  persistSettings({ playbackSpeed: value }),
);

const handlePageHide = () => {
  speedWriter.flush();
};

const formattedKeybindParts = computed(() => formatKeybindParts(keybind.value, platform));
const keybindParts = computed(() =>
  isRecording.value ? recordingPreviewParts.value : formattedKeybindParts.value,
);
const keybindTitle = computed(() =>
  isRecording.value
    ? "Press a keybind, or Esc to cancel"
    : formatKeybindDescription(keybind.value, platform),
);

const disabledHostSet = computed(() => createDisabledHostSet(disabledHosts.value));
const isEnabledOnSite = computed(
  () => currentHost.value !== null && !isHostDisabled(disabledHostSet.value, currentHost.value),
);

onMounted(async () => {
  unwatchSettings = watchSettings({
    disabledHosts(hosts) {
      disabledHosts.value = hosts;
    },
  });
  window.addEventListener("pagehide", handlePageHide);

  try {
    const [storedSettings, tabs] = await Promise.all([
      readSettings(),
      browser.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    ]);
    speed.value = storedSettings.playbackSpeed;
    keybind.value = storedSettings.keybind;
    showIndicator.value = storedSettings.showIndicator;
    disabledHosts.value = storedSettings.disabledHosts;
    currentHost.value = extractHostFromUrl(tabs[0]?.url);
  } finally {
    await nextTick();
    isHydrating.value = false;
  }
});

onUnmounted(() => {
  window.removeEventListener("pagehide", handlePageHide);
  speedWriter.flush();
  stopRecording();
  unwatchSettings?.();
});

watch(
  () => disabledHosts.value.length,
  (count) => {
    if (count === 0) showDisabledSites.value = false;
  },
);

const handleSpeedInput = (event: Event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  const nextSpeed = Number(event.target.value);
  if (!Number.isFinite(nextSpeed)) return;
  speed.value = nextSpeed;
  if (!isHydrating.value) speedWriter.schedule(nextSpeed);
};

const handleSpeedChange = () => {
  if (!isHydrating.value) speedWriter.flush();
};

const handleOverlayToggle = (event: Event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  const visible = event.target.checked;
  showIndicator.value = visible;
  if (!isHydrating.value) void persistSettings({ showIndicator: visible });
};

const handleSiteToggle = async (event: Event) => {
  const host = currentHost.value;
  if (!host || !(event.target instanceof HTMLInputElement)) return;
  const checkbox = event.target;
  const nextHosts = setHostDisabled(disabledHosts.value, host, !checkbox.checked);
  const saved = await commitOptimisticSetting({
    nextValue: nextHosts,
    getCurrent: () => disabledHosts.value,
    setCurrent: (hosts) => {
      disabledHosts.value = hosts;
    },
    persist: (hosts) => writeSettings({ disabledHosts: hosts }),
    onError: (error) => {
      console.warn("SpeedHold could not save disabled hosts.", error);
    },
  });
  if (!saved) {
    checkbox.checked = !isHostDisabled(disabledHostSet.value, host);
  }
};

const reenableHost = async (host: string) => {
  const nextHosts = setHostDisabled(disabledHosts.value, host, false);
  await commitOptimisticSetting({
    nextValue: nextHosts,
    getCurrent: () => disabledHosts.value,
    setCurrent: (hosts) => {
      disabledHosts.value = hosts;
    },
    persist: (hosts) => writeSettings({ disabledHosts: hosts }),
    onError: (error) => {
      console.warn("SpeedHold could not save disabled hosts.", error);
    },
  });
};

const stopRecording = () => {
  recorder?.cancel();
  recorder = null;
  isRecording.value = false;
  recordingPreviewParts.value = ["..."];
  window.removeEventListener("keydown", handleKeydown);
  window.removeEventListener("keyup", handleKeyup);
  window.removeEventListener("blur", handleBlur);
};

const applyRecorderResult = (result: RecorderResult) => {
  if (result.status === "recording") {
    recordingPreviewParts.value = result.previewParts;
    return;
  }
  if (result.status === "committed") {
    keybind.value = result.keybind;
    if (!isHydrating.value) void persistSettings({ keybind: result.keybind });
  }
  stopRecording();
};

const handleKeydown = (event: KeyboardEvent) => {
  if (!recorder || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  applyRecorderResult(recorder.onKeyDown(event));
};

const handleKeyup = (event: KeyboardEvent) => {
  if (!recorder) return;
  event.preventDefault();
  event.stopPropagation();
  applyRecorderResult(recorder.onKeyUp(event));
};

const handleBlur = () => {
  stopRecording();
};

const startRecording = (event: MouseEvent) => {
  if (isRecording.value) {
    stopRecording();
    return;
  }
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.blur();
  }
  recorder = createKeybindRecorder(platform);
  isRecording.value = true;
  recordingPreviewParts.value = recorder.getPreviewParts();
  window.addEventListener("keydown", handleKeydown);
  window.addEventListener("keyup", handleKeyup);
  window.addEventListener("blur", handleBlur);
};

const adjustSpeed = (delta: number) => {
  const newSpeed = Math.round((speed.value + delta) * 10) / 10;
  if (newSpeed >= 1 && newSpeed <= 5) {
    speed.value = newSpeed;
    if (!isHydrating.value) speedWriter.schedule(newSpeed);
  }
};

const resetToDefaults = () => {
  stopRecording();
  speedWriter.cancel();
  speed.value = DEFAULT_CONFIG.playbackSpeed;
  keybind.value = DEFAULT_CONFIG.keybind;
  showIndicator.value = DEFAULT_CONFIG.showIndicator;
  if (!isHydrating.value) {
    void persistSettings({
      playbackSpeed: DEFAULT_CONFIG.playbackSpeed,
      keybind: DEFAULT_CONFIG.keybind,
      showIndicator: DEFAULT_CONFIG.showIndicator,
    });
  }
};

const setPreset = (val: number) => {
  speed.value = val;
  if (!isHydrating.value) speedWriter.flush(val);
};
</script>

<template>
  <div class="app-wrapper">
    <header class="header">
      <h1>
        <img :src="browser.runtime.getURL('/icons/32.png')" alt="logo" />
        SpeedHold
      </h1>
      <button @click="resetToDefaults" class="reset-btn" title="Reset">
        <RotateCcw :size="14" />
      </button>
    </header>

    <main class="content">
      <div class="speed-section">
        <div class="speed-display">
          <NumberFlow
            class="speed-number"
            :value="speed"
            suffix="×"
            :locales="SPEED_NUMBER_LOCALE"
            :format="SPEED_NUMBER_FORMAT"
            :animated="!isHydrating"
            :transform-timing="POPUP_SPEED_TIMING"
            :spin-timing="POPUP_SPEED_TIMING"
            :opacity-timing="SPEED_OPACITY_TIMING"
            will-change
          />
        </div>

        <div class="slider-wrapper">
          <button
            @click="adjustSpeed(-0.1)"
            class="adjust-btn"
            :disabled="speed <= 1"
            title="Decrease"
          >
            <Minus :size="14" />
          </button>
          <div class="slider-container">
            <input
              type="range"
              :value="speed"
              min="1"
              max="5"
              step="0.1"
              class="slider"
              @input="handleSpeedInput"
              @change="handleSpeedChange"
            />
          </div>
          <button
            @click="adjustSpeed(0.1)"
            class="adjust-btn"
            :disabled="speed >= 5"
            title="Increase"
          >
            <Plus :size="14" />
          </button>
        </div>

        <div class="presets">
          <button
            v-for="val in [1.5, 2.0, 3.0]"
            :key="val"
            @click="setPreset(val)"
            :class="['preset-btn', { active: speed === val }]"
          >
            {{ val }}x
          </button>
        </div>
      </div>

      <div class="divider"></div>

      <div class="settings-grid">
        <div class="setting-row">
          <span class="label">Keybind</span>
          <button
            @click="startRecording"
            :class="['keybind', { recording: isRecording }]"
            :title="keybindTitle"
            :aria-label="keybindTitle"
          >
            <kbd
              v-for="(part, index) in keybindParts"
              :key="`${index}-${part}`"
              :class="['keycap', { pending: isRecording && index === keybindParts.length - 1 }]"
            >
              {{ part }}
            </kbd>
          </button>
        </div>

        <div class="setting-row">
          <span class="label">Overlay</span>
          <label class="switch">
            <input type="checkbox" :checked="showIndicator" @change="handleOverlayToggle" />
            <span class="switch-slider"></span>
          </label>
        </div>

        <div v-if="currentHost" class="setting-row site-row">
          <div class="site-label">
            <span class="label">Enable on site</span>
            <span class="site-host" :title="currentHost">{{ currentHost }}</span>
          </div>
          <label class="switch">
            <input
              type="checkbox"
              :checked="isEnabledOnSite"
              :aria-label="`Enable SpeedHold on ${currentHost}`"
              @change="handleSiteToggle"
            />
            <span class="switch-slider"></span>
          </label>
        </div>

        <div v-if="disabledHosts.length > 0" class="disabled-sites">
          <button
            type="button"
            class="disabled-sites-toggle"
            :aria-expanded="showDisabledSites"
            aria-controls="disabled-sites-list"
            @click="showDisabledSites = !showDisabledSites"
          >
            <span class="label">
              Disabled sites
              <span class="disabled-sites-count">({{ disabledHosts.length }})</span>
            </span>
            <ChevronDown
              :size="14"
              :class="['disabled-sites-chevron', { expanded: showDisabledSites }]"
              aria-hidden="true"
            />
          </button>

          <ul v-if="showDisabledSites" id="disabled-sites-list" class="disabled-sites-list">
            <li v-for="host in disabledHosts" :key="host" class="disabled-site-item">
              <span class="disabled-site-host" :title="host">{{ host }}</span>
              <button
                type="button"
                class="remove-site-btn"
                :title="`Enable on ${host}`"
                :aria-label="`Enable SpeedHold on ${host}`"
                @click="reenableHost(host)"
              >
                <X :size="12" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </div>
      </div>

      <p class="speed-step-hint">Hold + ↑/↓ or scroll to adjust speed</p>
    </main>
  </div>
</template>

<style>
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: "Outfit Variable", sans-serif;
  width: 280px;
}

.app-wrapper {
  padding: 24px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 32px;
}

h1 {
  font-size: 18px;
  font-weight: 600;
  margin: 0;
  color: var(--text-dim);
  display: flex;
  align-items: center;
  gap: 4px;
}

.reset-btn {
  background: none;
  border: none;
  color: var(--text-dim);
  cursor: pointer;
  padding: 4px;
}

.reset-btn:hover {
  color: var(--text);
}

.speed-section {
  text-align: center;
  margin-bottom: 24px;
}

.speed-display {
  display: flex;
  justify-content: center;
  margin-bottom: 16px;
}

.speed-number {
  font-size: 48px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  --number-flow-mask-height: 0.2em;
  --number-flow-mask-width: 0.2em;
  margin-block: -4px;
}

.speed-number::part(suffix) {
  font-size: 40px;
  font-weight: 800;
  color: var(--text-dim);
  margin-left: 2px;
}

.slider-wrapper {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}

.slider-container {
  flex: 1;
  display: flex;
  align-items: center;
}

.adjust-btn {
  background: none;
  border: none;
  color: var(--text-dim);
  cursor: pointer;
  padding: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 0.2s;
}

.adjust-btn:hover:not(:disabled) {
  color: var(--text);
}

.adjust-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.slider {
  width: 100%;
  height: 2px;
  background: var(--border);
  outline: none;
  border-radius: 2px;
}

.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 12px;
  height: 12px;
  background: var(--accent);
  border-radius: 50%;
  cursor: pointer;
  transition: transform 0.1s;
}

.slider::-webkit-slider-thumb:hover {
  transform: scale(1.2);
}

.presets {
  display: flex;
  justify-content: center;
  gap: 12px;
}

.preset-btn {
  background: none;
  border: 1px solid var(--border);
  color: var(--text-dim);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
  font-family: "Outfit Variable", sans-serif;
}

.preset-btn:hover {
  border-color: var(--text-dim);
  color: var(--text);
}

.preset-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--bg);
}

.divider {
  height: 1px;
  background: var(--border);
  margin: 24px 0;
}

.settings-grid {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.setting-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.label {
  font-size: 12px;
  color: var(--text-dim);
  font-weight: 500;
  flex-shrink: 0;
}

.keybind {
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  max-width: 170px;
  cursor: pointer;
}

.keybind:focus-visible {
  outline: none;
}

.keybind:focus-visible .keycap {
  box-shadow: 0 0 0 1px var(--accent);
}

.keycap {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 4px;
  background: #242424;
  border: 1px solid transparent;
  border-radius: 5px;
  color: #d4d4d4;
  font-family:
    "Outfit Variable",
    system-ui,
    -apple-system,
    sans-serif;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition:
    background-color 0.15s,
    border-color 0.15s,
    color 0.15s;
}

.keybind:hover .keycap {
  background: #2e2e2e;
  color: var(--text);
}

.keybind.recording .keycap {
  border-color: var(--border);
  color: var(--text);
}

.keybind.recording .keycap.pending {
  border-color: var(--accent);
  color: var(--accent);
  animation: blink 1s infinite;
}

@keyframes blink {
  50% {
    opacity: 0.5;
  }
}

.site-row {
  gap: 12px;
}

.site-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.site-host {
  font-size: 11px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.switch {
  position: relative;
  display: inline-block;
  flex-shrink: 0;
  width: 32px;
  height: 18px;
}

.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.switch-slider {
  position: absolute;
  cursor: pointer;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: var(--border);
  transition: 0.2s;
  border-radius: 18px;
}

.switch-slider:before {
  position: absolute;
  content: "";
  height: 12px;
  width: 12px;
  left: 3px;
  bottom: 3px;
  background-color: var(--bg);
  transition: 0.2s;
  border-radius: 50%;
}

input:checked + .switch-slider {
  background-color: var(--accent);
}

input:checked + .switch-slider:before {
  transform: translateX(14px);
}

.disabled-sites {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.disabled-sites-toggle {
  width: 100%;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  color: var(--text-dim);
  font-family: "Outfit Variable", sans-serif;
  cursor: pointer;
  border-radius: 4px;
  transition: color 0.15s;
}

.disabled-sites-toggle:hover,
.disabled-sites-toggle:hover .label {
  color: var(--text);
}

.disabled-sites-toggle:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 4px;
}

.disabled-sites-count {
  font-variant-numeric: tabular-nums;
}

.disabled-sites-chevron {
  flex-shrink: 0;
  transition: transform 0.15s ease;
}

.disabled-sites-chevron.expanded {
  transform: rotate(180deg);
}

@media (prefers-reduced-motion: reduce) {
  .disabled-sites-chevron {
    transition: none;
  }
}

.disabled-sites-list {
  list-style: none;
  margin: 0;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 8px;
  max-height: 132px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.disabled-site-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 4px 4px 8px;
  border-radius: 5px;
  min-width: 0;
  transition: background-color 0.15s;
}

.disabled-site-item:hover {
  background: var(--hover);
}

.disabled-site-host {
  font-size: 11px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.remove-site-btn {
  background: none;
  border: none;
  color: var(--text-dim);
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition:
    color 0.15s,
    background-color 0.15s;
}

.remove-site-btn:hover {
  color: var(--text);
  background: var(--border);
}

.remove-site-btn:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: -1px;
  color: var(--text);
}

.speed-step-hint {
  margin: 20px 0 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-dim);
  opacity: 0.8;
  text-align: center;
}
</style>
