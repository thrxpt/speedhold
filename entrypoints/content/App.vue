<script lang="ts" setup>
import { FastForward } from "@lucide/vue";

import type { PlaybackIndicatorStatus } from "@/utils/playback-override";

import SpeedNumber from "./SpeedNumber.vue";

const props = defineProps<{
  speed: number;
  position: { x: number; y: number } | null;
  status: PlaybackIndicatorStatus;
}>();

const wrapper = useTemplateRef<HTMLDivElement>("wrapper");
const hasPopover = typeof HTMLElement.prototype.showPopover === "function";
const popover = hasPopover ? "manual" : undefined;
const lastPosition = shallowRef(props.position ?? { x: 0, y: 0 });

watch(
  () => props.position,
  (next) => {
    if (next && (next.x !== lastPosition.value.x || next.y !== lastPosition.value.y)) {
      lastPosition.value = next;
    }
  },
  { flush: "sync" },
);

const syncPopoverVisibility = (visible: boolean) => {
  const element = wrapper.value;
  if (!popover || !element) return;

  if (visible) {
    if (!element.matches(":popover-open")) element.showPopover();
  } else if (element.matches(":popover-open")) {
    element.hidePopover();
  }
};

const promotePopover = () => {
  const element = wrapper.value;
  if (!popover || !element || !props.position) return;

  // Fullscreen may have entered the top layer above the open indicator.
  if (element.matches(":popover-open")) element.hidePopover();
  element.showPopover();
};

watch([wrapper, () => props.position !== null], ([, visible]) => syncPopoverVisibility(visible), {
  flush: "post",
  immediate: true,
});
onMounted(() => document.addEventListener("fullscreenchange", promotePopover));
onUnmounted(() => document.removeEventListener("fullscreenchange", promotePopover));
</script>

<template>
  <div
    v-show="hasPopover || Boolean(position)"
    ref="wrapper"
    class="wrapper"
    :popover="popover"
    :style="{
      transform: `translate3d(${lastPosition.x}px, ${lastPosition.y}px, 0) translateX(-50%)`,
    }"
    aria-hidden="true"
  >
    <div class="box" :data-status="status">
      <div class="speed">
        <SpeedNumber class="speed-number" :value="speed" suffix="×" will-change />
      </div>
      <FastForward :size="16" fill="var(--text)" strokeWidth="0" />
    </div>
  </div>
</template>

<style>
:host {
  /* WXT resets the shadow host with `all: initial !important`. */
  position: fixed !important;
  inset: 0 auto auto 0 !important;
  width: 0 !important;
  height: 0 !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
}
</style>

<style scoped>
.wrapper {
  position: fixed;
  left: 0;
  top: 0;
  inset: 0 auto auto 0;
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
}

@media (prefers-reduced-motion: no-preference) {
  .box {
    animation: appear 0.15s ease-out;
    transition: opacity 0.18s ease-out;
  }
}

@keyframes appear {
  from {
    opacity: 0;
    transform: scale(0.98);
  }
}

.box {
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 18px;
  border-radius: calc(infinity * 1px);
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
  font-family:
    "Outfit Variable",
    system-ui,
    -apple-system,
    "Segoe UI",
    sans-serif;
  font-variant-numeric: tabular-nums;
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
</style>
