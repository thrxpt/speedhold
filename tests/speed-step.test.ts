import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { createPlaybackOverride, type PlaybackIndicatorState } from "../utils/playback-override";
import {
  createWheelStepper,
  getKeyStepDirection,
  LIVE_SPEED_STEP,
  MAX_SPEED,
  MIN_SPEED,
  stepSpeed,
  WHEEL_STEP_THRESHOLD,
} from "../utils/speed-step";

function createTimeRanges(ranges: Array<[number, number]>): TimeRanges {
  return {
    length: ranges.length,
    start(index: number) {
      return ranges[index][0];
    },
    end(index: number) {
      return ranges[index][1];
    },
  };
}

function createFakeVideo(options: { playbackRate?: number } = {}) {
  const state = {
    playbackRate: options.playbackRate ?? 1.0,
    paused: false,
    readyState: 4,
    seeking: false,
    currentTime: 0,
    duration: 120,
    buffered: createTimeRanges([[0, 60]]),
  };

  return {
    get playbackRate() {
      return state.playbackRate;
    },
    set playbackRate(value: number) {
      state.playbackRate = value;
    },
    get paused() {
      return state.paused;
    },
    get readyState() {
      return state.readyState;
    },
    get seeking() {
      return state.seeking;
    },
    get currentTime() {
      return state.currentTime;
    },
    get duration() {
      return state.duration;
    },
    get buffered() {
      return state.buffered;
    },
    play() {
      state.paused = false;
      return Promise.resolve();
    },
    pause() {
      state.paused = true;
    },
  } as unknown as HTMLVideoElement;
}

function createFrameDriver() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  return {
    requestFrame(cb: FrameRequestCallback) {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    cancelFrame(id: number) {
      callbacks.delete(id);
    },
    tick(now: number) {
      const pending = Array.from(callbacks.entries());
      callbacks.clear();
      for (const [, cb] of pending) {
        cb(now);
      }
    },
  };
}

const readyTimestamp = () => performance.now() + 150;

describe("stepSpeed", () => {
  test("steps up and down by LIVE_SPEED_STEP", () => {
    assert.equal(LIVE_SPEED_STEP, 0.5);
    assert.equal(stepSpeed(2.0, 1), 2.5);
    assert.equal(stepSpeed(2.5, 1), 3.0);
    assert.equal(stepSpeed(2.0, -1), 1.5);
    assert.equal(stepSpeed(1.5, -1), 1.0);
  });

  test("rounds to one decimal place to avoid float drift", () => {
    assert.equal(stepSpeed(1.1 + 0.2, 1), 1.8);
    assert.equal(stepSpeed(2.2, 1), 2.7);
    assert.equal(stepSpeed(2.2, -1), 1.7);
  });

  test("clamps within MIN_SPEED and MAX_SPEED", () => {
    assert.equal(MIN_SPEED, 1.0);
    assert.equal(MAX_SPEED, 5.0);
    assert.equal(stepSpeed(1.0, -1), 1.0);
    assert.equal(stepSpeed(1.2, -1), 1.0);
    assert.equal(stepSpeed(5.0, 1), 5.0);
    assert.equal(stepSpeed(4.8, 1), 5.0);
    assert.equal(stepSpeed(0.5, -1), 1.0);
    assert.equal(stepSpeed(6.0, 1), 5.0);
  });

  test("applies multi-step counts with clamping", () => {
    assert.equal(stepSpeed(2.0, 1, 3), 3.5);
    assert.equal(stepSpeed(2.0, 1, 20), 5.0);
    assert.equal(stepSpeed(4.5, -1, 4), 2.5);
    assert.equal(stepSpeed(2.0, -1, 10), 1.0);
    assert.equal(stepSpeed(2.2, 1, 2), 3.2);
  });
});

describe("getKeyStepDirection", () => {
  test("maps ArrowUp to 1 and ArrowDown to -1", () => {
    assert.equal(getKeyStepDirection("ArrowUp"), 1);
    assert.equal(getKeyStepDirection("ArrowDown"), -1);
  });

  test("returns 0 for unrelated and prototype-property keys", () => {
    for (const code of ["KeyS", "ArrowLeft", "ArrowRight", "Space", "toString", ""]) {
      assert.equal(getKeyStepDirection(code), 0, `expected 0 for ${code}`);
    }
  });
});

describe("createWheelStepper", () => {
  test("emits one step per pixel-mode mouse notch and discards carryover", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -100, deltaMode: 0 }), 1);
    assert.equal(stepper.consume({ deltaY: -20, deltaMode: 0 }), 0);
    stepper.reset();

    assert.equal(stepper.consume({ deltaY: 100, deltaMode: 0 }), -1);
    assert.equal(stepper.consume({ deltaY: 20, deltaMode: 0 }), 0);
    stepper.reset();

    assert.equal(stepper.consume({ deltaY: -120 }), 1);
    assert.equal(stepper.consume({ deltaY: -20 }), 0);
    stepper.reset();

    assert.equal(stepper.consume({ deltaY: 120 }), -1);
    assert.equal(stepper.consume({ deltaY: 20 }), 0);
  });

  test("normalizes line-mode notches and accumulates sub-threshold line ticks", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -3, deltaMode: 1 }), 1);
    assert.equal(stepper.consume({ deltaY: 3, deltaMode: 1 }), -1);
    assert.equal(stepper.consume({ deltaY: -2, deltaMode: 1 }), 1);
    assert.equal(stepper.consume({ deltaY: -1, deltaMode: 1 }), 0);
    assert.equal(stepper.consume({ deltaY: -1, deltaMode: 1 }), 1);
  });

  test("normalizes page-mode wheel events with no carryover", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -1, deltaMode: 2 }), 1);
    assert.equal(stepper.consume({ deltaY: -20, deltaMode: 0 }), 0);
    assert.equal(stepper.consume({ deltaY: 1, deltaMode: 2 }), -1);
    assert.equal(stepper.consume({ deltaY: 20, deltaMode: 0 }), 0);
  });

  test("emits at most one step on a large trackpad inertia burst", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -400, deltaMode: 0 }), 1);
    assert.equal(stepper.consume({ deltaY: -30, deltaMode: 0 }), 0);
  });

  test("accumulates small trackpad increments until WHEEL_STEP_THRESHOLD", () => {
    assert.equal(WHEEL_STEP_THRESHOLD, 60);
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -20 }), 0);
    assert.equal(stepper.consume({ deltaY: -20 }), 0);
    assert.equal(stepper.consume({ deltaY: -20 }), 1);
    assert.equal(stepper.consume({ deltaY: -20 }), 0);
    stepper.reset();

    assert.equal(stepper.consume({ deltaY: 25 }), 0);
    assert.equal(stepper.consume({ deltaY: 25 }), 0);
    assert.equal(stepper.consume({ deltaY: 10 }), -1);
  });

  test("resets accumulated delta immediately when scroll direction reverses", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -45 }), 0);
    assert.equal(stepper.consume({ deltaY: 30 }), 0);
    assert.equal(stepper.consume({ deltaY: 30 }), -1);

    assert.equal(stepper.consume({ deltaY: 50 }), 0);
    assert.equal(stepper.consume({ deltaY: -60 }), 1);
  });

  test("ignores zero and non-finite deltas without clearing existing accumulation", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -40 }), 0);
    assert.equal(stepper.consume({ deltaY: 0 }), 0);
    assert.equal(stepper.consume({ deltaY: -0 }), 0);
    assert.equal(stepper.consume({ deltaY: Number.NaN }), 0);
    assert.equal(stepper.consume({ deltaY: Number.POSITIVE_INFINITY }), 0);
    assert.equal(stepper.consume({ deltaY: -20 }), 1);
  });

  test("clears accumulated delta on reset", () => {
    const stepper = createWheelStepper();

    assert.equal(stepper.consume({ deltaY: -45 }), 0);
    stepper.reset();
    assert.equal(stepper.consume({ deltaY: -20 }), 0);
    assert.equal(stepper.consume({ deltaY: -40 }), 1);
  });

  test("respects a custom threshold", () => {
    const stepper = createWheelStepper(100);

    assert.equal(stepper.consume({ deltaY: -60 }), 0);
    assert.equal(stepper.consume({ deltaY: -40 }), 1);
  });
});

describe("live speed stepping with createPlaybackOverride", () => {
  let previousHTMLMediaElement: unknown;

  beforeEach(() => {
    previousHTMLMediaElement = (globalThis as { HTMLMediaElement?: unknown }).HTMLMediaElement;
    (globalThis as { HTMLMediaElement?: unknown }).HTMLMediaElement = { HAVE_FUTURE_DATA: 3 };
  });

  afterEach(() => {
    if (previousHTMLMediaElement === undefined) {
      delete (globalThis as { HTMLMediaElement?: unknown }).HTMLMediaElement;
    } else {
      (globalThis as { HTMLMediaElement?: unknown }).HTMLMediaElement = previousHTMLMediaElement;
    }
  });

  test("steps active Speed-up Gesture up and down, hides Indicator at or below baseRate, and restores saved speed for next gesture", () => {
    const savedSpeed = 2.0;
    let gestureSpeed: number | null = null;
    const getEffectiveSpeed = () => gestureSpeed ?? savedSpeed;
    const stepper = createWheelStepper();
    const video = createFakeVideo({ playbackRate: 1.5 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];

    const override = createPlaybackOverride({
      resolveVideo: () => video,
      getSpeed: getEffectiveSpeed,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const stopGesture = () => {
      gestureSpeed = null;
      stepper.reset();
      override.stop();
    };

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(video.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    const wheelUp = stepper.consume({ deltaY: -120 });
    assert.equal(wheelUp, 1);
    gestureSpeed = stepSpeed(getEffectiveSpeed(), wheelUp);
    frames.tick(startTime + 16);
    assert.equal(video.playbackRate, 2.5);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    const keyUp = getKeyStepDirection("ArrowUp");
    assert.equal(keyUp, 1);
    gestureSpeed = stepSpeed(getEffectiveSpeed(), keyUp);
    frames.tick(startTime + 32);
    assert.equal(video.playbackRate, 3.0);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    gestureSpeed = stepSpeed(getEffectiveSpeed(), -1);
    gestureSpeed = stepSpeed(getEffectiveSpeed(), -1);
    gestureSpeed = stepSpeed(getEffectiveSpeed(), -1);
    assert.equal(gestureSpeed, 1.5);
    frames.tick(startTime + 48);
    assert.equal(video.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);

    gestureSpeed = stepSpeed(getEffectiveSpeed(), 1);
    assert.equal(gestureSpeed, 2.0);
    frames.tick(startTime + 64);
    assert.equal(video.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    stopGesture();
    assert.equal(video.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);
    assert.equal(savedSpeed, 2.0);
    assert.equal(getEffectiveSpeed(), 2.0);

    const nextStartTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(nextStartTime);
    assert.equal(video.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    stopGesture();
    assert.equal(video.playbackRate, 1.5);
  });

  test("activates a pending Speed-up Gesture when stepped above baseRate and restores on stop", () => {
    const savedSpeed = 2.0;
    let gestureSpeed: number | null = null;
    const getEffectiveSpeed = () => gestureSpeed ?? savedSpeed;
    const video = createFakeVideo({ playbackRate: 2.0 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];

    const override = createPlaybackOverride({
      resolveVideo: () => video,
      getSpeed: getEffectiveSpeed,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(video.playbackRate, 2.0);
    assert.equal(indicatorCalls.at(-1), null);

    gestureSpeed = stepSpeed(getEffectiveSpeed(), 1);
    assert.equal(gestureSpeed, 2.5);
    frames.tick(startTime + 16);
    assert.equal(video.playbackRate, 2.5);
    assert.deepEqual(indicatorCalls.at(-1), { video, status: "active" });

    gestureSpeed = null;
    override.stop();
    assert.equal(video.playbackRate, 2.0);
    assert.equal(indicatorCalls.at(-1), null);
  });
});
