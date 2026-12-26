import { MAX_SPEED, MIN_SPEED } from "@/utils/speed-step";

export interface SpeedDigits {
  readonly integerDigit: number;
  readonly fractionDigit: number;
  readonly formatted: string;
  readonly label: string;
}

export function clampPopupSpeed(value: number): number {
  if (!Number.isFinite(value)) return MIN_SPEED;
  const rounded = Math.round(value * 10) / 10;
  if (rounded < MIN_SPEED) return MIN_SPEED;
  if (rounded > MAX_SPEED) return MAX_SPEED;
  return rounded;
}

export function formatSpeedDigits(speed: number): SpeedDigits {
  const clamped = clampPopupSpeed(speed);
  const tenths = Math.round(clamped * 10);
  const integerDigit = Math.floor(tenths / 10);
  const fractionDigit = tenths % 10;
  const formatted = `${integerDigit}.${fractionDigit}`;
  return {
    integerDigit,
    fractionDigit,
    formatted,
    label: `${formatted}×`,
  };
}
