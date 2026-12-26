export const MIN_SPEED = 1.0;
export const MAX_SPEED = 5.0;
export const LIVE_SPEED_STEP = 0.5;
export const WHEEL_STEP_THRESHOLD = 60;

export type SpeedStepDirection = 1 | -1;

export interface WheelDeltaEventLike {
  readonly deltaY: number;
  readonly deltaMode?: number;
}

export interface WheelStepper {
  consume(event: WheelDeltaEventLike): SpeedStepDirection | 0;
  reset(): void;
}

const KEY_STEP_DIRECTIONS = new Map<string, SpeedStepDirection>([
  ["ArrowUp", 1],
  ["ArrowDown", -1],
]);

const WHEEL_DELTA_MODE_SCALE = new Map<number, number>([
  [0, 1],
  [1, 40],
  [2, 800],
]);

export function getKeyStepDirection(code: string): SpeedStepDirection | 0 {
  return KEY_STEP_DIRECTIONS.get(code) ?? 0;
}

export function stepSpeed(current: number, direction: SpeedStepDirection, steps = 1): number {
  const count = Number.isInteger(steps) && steps > 0 ? steps : 1;
  const stepped = Math.round((current + direction * LIVE_SPEED_STEP * count) * 10) / 10;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, stepped));
}

export function createWheelStepper(threshold = WHEEL_STEP_THRESHOLD): WheelStepper {
  let accumulated = 0;

  return {
    consume(event: WheelDeltaEventLike): SpeedStepDirection | 0 {
      const scale = WHEEL_DELTA_MODE_SCALE.get(event.deltaMode ?? 0) ?? 1;
      const delta = event.deltaY * scale;
      if (!Number.isFinite(delta) || delta === 0) return 0;

      if (accumulated !== 0 && Math.sign(delta) !== Math.sign(accumulated)) {
        accumulated = 0;
      }

      accumulated += delta;
      if (Math.abs(accumulated) < threshold) return 0;

      const direction: SpeedStepDirection = accumulated < 0 ? 1 : -1;
      accumulated = 0;
      return direction;
    },
    reset() {
      accumulated = 0;
    },
  };
}
