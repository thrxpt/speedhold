import NumberFlowLite, { type Data, type Format, formatToData } from "number-flow/lite";

export const SPEED_NUMBER_LOCALE = "en-US";
export const SPEED_NUMBER_SUFFIX = "×";
export const SPEED_NUMBER_FORMAT: Format = {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
};
export const DEFAULT_SPEED_NUMBER_FORMATTER = new Intl.NumberFormat(
  SPEED_NUMBER_LOCALE,
  SPEED_NUMBER_FORMAT,
);

export const SPEED_EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
export const POPUP_SPEED_TIMING: EffectTiming = {
  duration: 260,
  easing: SPEED_EASE_OUT,
};
export const INDICATOR_SPEED_TIMING: EffectTiming = {
  duration: 220,
  easing: SPEED_EASE_OUT,
};
export const SPEED_OPACITY_TIMING: EffectTiming = {
  duration: 180,
  easing: "ease-out",
};

interface NumberFlowInternalsStub {
  role: string | null;
  ariaLabel: string | null;
}

interface NumberFlowHostState {
  created: boolean;
  batched: boolean;
  _preUpdated: boolean;
  _animated: boolean;
  computedAnimated: boolean;
  _internals: NumberFlowInternalsStub;
  attachInternals: () => NumberFlowInternalsStub;
  transformTiming: EffectTiming;
  spinTiming: EffectTiming | undefined;
  opacityTiming: EffectTiming;
  respectMotionPreference: boolean;
  trend: NumberFlowLite["trend"];
  plugins?: NumberFlowLite["plugins"];
  digits: NumberFlowLite["digits"];
}

export interface ConfigureNumberFlowOptions {
  readonly timing: EffectTiming;
  readonly opacityTiming?: EffectTiming;
  readonly animated?: boolean;
  readonly respectMotionPreference?: boolean;
}

export function formatSpeedNumberData(
  value: number,
  suffix = SPEED_NUMBER_SUFFIX,
  formatter: Intl.NumberFormat = DEFAULT_SPEED_NUMBER_FORMATTER,
): Data {
  const safe = Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : 0;
  return formatToData(safe, formatter, undefined, suffix);
}

export function attachNumberFlowHost(element: HTMLElement): NumberFlowLite {
  if ("created" in element) {
    return element as unknown as NumberFlowLite;
  }

  const prototype = NumberFlowLite.prototype;
  for (const key of Reflect.ownKeys(prototype)) {
    if (key === "constructor") continue;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
    if (descriptor) {
      Object.defineProperty(element, key, descriptor);
    }
  }

  const { animated, ...rest } = NumberFlowLite.defaultProps;
  const internals: NumberFlowInternalsStub = { role: null, ariaLabel: null };
  const host = element as unknown as NumberFlowHostState;
  host.created = false;
  host.batched = false;
  host._preUpdated = false;
  host._animated = animated;
  host.computedAnimated = animated;
  host._internals = internals;
  host.attachInternals = () => internals;
  Object.assign(host, rest);

  return element as unknown as NumberFlowLite;
}

export function createSpeedNumberFlow(
  element: HTMLElement,
  options: ConfigureNumberFlowOptions,
): NumberFlowLite {
  const flow = attachNumberFlowHost(element);
  flow.transformTiming = options.timing;
  flow.spinTiming = options.timing;
  flow.opacityTiming = options.opacityTiming ?? SPEED_OPACITY_TIMING;
  flow.respectMotionPreference = options.respectMotionPreference ?? true;
  flow.trend = NumberFlowLite.defaultProps.trend;
  flow.animated = options.animated ?? true;
  return flow;
}
