<script lang="ts" setup>
import NumberFlowLite, { type Format, formatToData, type Trend } from "number-flow/lite";

import {
  attachNumberFlowHost,
  DEFAULT_SPEED_NUMBER_FORMATTER,
  INDICATOR_SPEED_TIMING,
  SPEED_NUMBER_FORMAT,
  SPEED_NUMBER_LOCALE,
  SPEED_OPACITY_TIMING,
} from "@/utils/speed-number";

const props = withDefaults(
  defineProps<{
    value: number;
    locales?: Intl.LocalesArgument;
    format?: Format;
    suffix?: string;
    animated?: boolean;
    respectMotionPreference?: boolean;
    transformTiming?: EffectTiming;
    spinTiming?: EffectTiming;
    opacityTiming?: EffectTiming;
    trend?: Trend;
    willChange?: boolean;
  }>(),
  {
    locales: SPEED_NUMBER_LOCALE,
    format: () => SPEED_NUMBER_FORMAT,
    animated: true,
    respectMotionPreference: true,
    transformTiming: () => INDICATOR_SPEED_TIMING,
    spinTiming: () => INDICATOR_SPEED_TIMING,
    opacityTiming: () => SPEED_OPACITY_TIMING,
    trend: () => NumberFlowLite.defaultProps.trend,
    willChange: false,
  },
);

const host = useTemplateRef<HTMLSpanElement>("host");
const formatter = computed(() =>
  props.locales === SPEED_NUMBER_LOCALE && props.format === SPEED_NUMBER_FORMAT
    ? DEFAULT_SPEED_NUMBER_FORMATTER
    : new Intl.NumberFormat(props.locales, props.format),
);
const data = computed(() => formatToData(props.value, formatter.value, undefined, props.suffix));

let flow: NumberFlowLite | undefined;

watch(
  [
    host,
    data,
    () => props.transformTiming,
    () => props.spinTiming,
    () => props.opacityTiming,
    () => props.respectMotionPreference,
    () => props.trend,
    () => props.animated,
  ],
  ([
    el,
    nextData,
    transformTiming,
    spinTiming,
    opacityTiming,
    respectMotionPreference,
    trend,
    animated,
  ]) => {
    if (!el) {
      flow = undefined;
      return;
    }

    if (!flow || (flow as unknown as HTMLElement) !== el) {
      flow = attachNumberFlowHost(el);
    }

    flow.transformTiming = transformTiming;
    flow.spinTiming = spinTiming;
    flow.opacityTiming = opacityTiming;
    flow.respectMotionPreference = respectMotionPreference;
    flow.trend = trend;
    flow.animated = animated;
    flow.data = nextData;
  },
  { flush: "post", immediate: true },
);
</script>

<template>
  <span ref="host" :data-will-change="willChange ? '' : undefined" />
</template>
