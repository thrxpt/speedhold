<script lang="ts" setup>
import { Minus, Plus, RotateCcw } from "@lucide/vue";

import {
  createKeybindRecorder,
  detectKeybindPlatform,
  formatKeybind,
  formatKeybindDescription,
  type KeybindRecorder,
  type RecorderResult,
} from "@/utils/keybind";

const platform = detectKeybindPlatform();
const speed = ref(DEFAULT_CONFIG.playbackSpeed);
const keybind = ref(DEFAULT_CONFIG.keybind);
const showIndicator = ref(DEFAULT_CONFIG.showIndicator);
const disabledHosts = ref<string[]>([...DEFAULT_CONFIG.disabledHosts]);
const currentHost = ref<string | null>(null);
const isRecording = ref(false);
const recordingPreview = ref("...");
let recorder: KeybindRecorder | null = null;
let isHydrating = true;
let unwatchDisabledHosts: (() => void) | undefined;

const formattedKeybind = computed(() => formatKeybind(keybind.value, platform));
const keybindLabel = computed(() =>
  isRecording.value ? recordingPreview.value : formattedKeybind.value,
);
const keybindTitle = computed(() =>
  isRecording.value
    ? "Press a keybind, or Esc to cancel"
    : formatKeybindDescription(keybind.value, platform),
);

const isEnabledOnSite = computed(
  () => currentHost.value !== null && !isHostDisabled(disabledHosts.value, currentHost.value),
);

onMounted(async () => {
  unwatchDisabledHosts = disabledHostsStorage.watch((hosts) => {
    disabledHosts.value = normalizeDisabledHosts(hosts);
  });

  try {
    await ensureSettingsMigrated();
    const [storedSpeed, storedKeybind, storedShowIndicator, storedDisabledHosts, tabs] =
      await Promise.all([
        playbackSpeedStorage.getValue(),
        keybindStorage.getValue(),
        showIndicatorStorage.getValue(),
        disabledHostsStorage.getValue(),
        browser.tabs.query({ active: true, currentWindow: true }).catch(() => []),
      ]);
    speed.value = storedSpeed;
    keybind.value = storedKeybind;
    showIndicator.value = storedShowIndicator;
    disabledHosts.value = normalizeDisabledHosts(storedDisabledHosts);
    currentHost.value = extractHostFromUrl(tabs[0]?.url);
  } finally {
    await nextTick();
    isHydrating = false;
  }
});

onUnmounted(() => {
  stopRecording();
  unwatchDisabledHosts?.();
});

watch(speed, (newVal) => {
  if (!isHydrating) playbackSpeedStorage.setValue(newVal);
});

watch(keybind, (newVal) => {
  if (!isHydrating) keybindStorage.setValue(newVal);
});

watch(showIndicator, (newVal) => {
  if (!isHydrating) showIndicatorStorage.setValue(newVal);
});

const handleSiteToggle = async (event: Event) => {
  const host = currentHost.value;
  if (!host || !(event.target instanceof HTMLInputElement)) return;
  const nextHosts = setHostDisabled(disabledHosts.value, host, !event.target.checked);
  disabledHosts.value = nextHosts;
  await disabledHostsStorage.setValue(nextHosts);
};

const stopRecording = () => {
  recorder?.cancel();
  recorder = null;
  isRecording.value = false;
  recordingPreview.value = "...";
  window.removeEventListener("keydown", handleKeydown);
  window.removeEventListener("keyup", handleKeyup);
  window.removeEventListener("blur", handleBlur);
};

const applyRecorderResult = (result: RecorderResult) => {
  if (result.status === "recording") {
    recordingPreview.value = result.preview;
    return;
  }
  if (result.status === "committed") {
    keybind.value = result.keybind;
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
  recordingPreview.value = recorder.getPreview();
  window.addEventListener("keydown", handleKeydown);
  window.addEventListener("keyup", handleKeyup);
  window.addEventListener("blur", handleBlur);
};

const adjustSpeed = (delta: number) => {
  const newSpeed = Math.round((speed.value + delta) * 10) / 10;
  if (newSpeed >= 1 && newSpeed <= 5) {
    speed.value = newSpeed;
  }
};

const resetToDefaults = () => {
  stopRecording();
  speed.value = DEFAULT_CONFIG.playbackSpeed;
  keybind.value = DEFAULT_CONFIG.keybind;
  showIndicator.value = DEFAULT_CONFIG.showIndicator;
};

const setPreset = (val: number) => {
  speed.value = val;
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
          <span class="speed-number">{{ speed.toFixed(1) }}</span>
          <span class="speed-unit">×</span>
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
            <input type="range" v-model.number="speed" min="1" max="5" step="0.1" class="slider" />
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
            {{ keybindLabel }}
          </button>
        </div>

        <div class="setting-row">
          <span class="label">Overlay</span>
          <label class="switch">
            <input type="checkbox" v-model="showIndicator" />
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
      </div>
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
  margin-bottom: 16px;
}

.speed-number {
  font-size: 48px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.speed-unit {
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
  background: var(--hover);
  border: 1px solid var(--border);
  color: var(--text);
  padding: 4px 12px;
  border-radius: 6px;
  font-family:
    "Outfit Variable",
    system-ui,
    -apple-system,
    sans-serif;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  min-width: 40px;
  max-width: 170px;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.keybind.recording {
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
</style>
