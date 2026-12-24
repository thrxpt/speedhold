import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import { createPlaybackOverride, type PlaybackIndicatorState } from "../utils/playback-override";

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

interface FakeVideoOptions {
  playbackRate?: number;
  paused?: boolean;
  readyState?: number;
  seeking?: boolean;
  currentTime?: number;
  duration?: number;
  buffered?: Array<[number, number]>;
}

function createFakeVideo(options: FakeVideoOptions = {}) {
  const state = {
    playbackRate: options.playbackRate ?? 1,
    paused: options.paused ?? false,
    readyState: options.readyState ?? 4,
    seeking: options.seeking ?? false,
    currentTime: options.currentTime ?? 0,
    duration: options.duration ?? 120,
    buffered: createTimeRanges(options.buffered ?? [[0, 60]]),
  };

  let playCalls = 0;
  let pauseCalls = 0;

  const element = {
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
    set readyState(value: number) {
      state.readyState = value;
    },
    get seeking() {
      return state.seeking;
    },
    set seeking(value: boolean) {
      state.seeking = value;
    },
    get currentTime() {
      return state.currentTime;
    },
    set currentTime(value: number) {
      state.currentTime = value;
    },
    get duration() {
      return state.duration;
    },
    set duration(value: number) {
      state.duration = value;
    },
    get buffered() {
      return state.buffered;
    },
    play() {
      playCalls += 1;
      state.paused = false;
      return Promise.resolve();
    },
    pause() {
      pauseCalls += 1;
      state.paused = true;
    },
  } as unknown as HTMLVideoElement;

  return {
    element,
    get playCalls() {
      return playCalls;
    },
    get pauseCalls() {
      return pauseCalls;
    },
    setBuffered(ranges: Array<[number, number]>) {
      state.buffered = createTimeRanges(ranges);
    },
  };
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

describe("createPlaybackOverride", () => {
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

  test("boosts from 1.0x to 2.0x, shows the Indicator, and restores 1.0x on stop", () => {
    const video = createFakeVideo({ playbackRate: 1.0 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());

    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();

    assert.equal(video.element.playbackRate, 1.0);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("boosts from 1.5x to 2.0x, shows the Indicator, and restores 1.5x on stop", () => {
    const video = createFakeVideo({ playbackRate: 1.5 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());

    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();

    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("keeps 2.0x and hides the Indicator when baseRate equals speed", () => {
    const video = createFakeVideo({ playbackRate: 2.0 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());

    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(
      indicatorCalls.every((call) => call === null),
      true,
    );
    assert.equal(indicatorCalls.at(-1), null);

    override.stop();

    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(
      indicatorCalls.every((call) => call === null),
      true,
    );
  });

  test("keeps 2.0x and hides the Indicator when baseRate exceeds speed", () => {
    const video = createFakeVideo({ playbackRate: 2.0 });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 1.5,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());

    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(
      indicatorCalls.every((call) => call === null),
      true,
    );
    assert.equal(indicatorCalls.at(-1), null);

    override.stop();

    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(
      indicatorCalls.every((call) => call === null),
      true,
    );
  });

  test("boosts sub-1x playback from 0.5x to 1.0x without extra forward buffer and restores 0.5x on stop", () => {
    const video = createFakeVideo({
      playbackRate: 0.5,
      readyState: 0,
      buffered: [],
    });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 1.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());

    assert.equal(video.element.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();

    assert.equal(video.element.playbackRate, 0.5);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("drops back to baseRate on buffer exhaustion, shows buffering Indicator, and resumes after buffer recovers", () => {
    const video = createFakeVideo({
      playbackRate: 1.5,
      buffered: [[0, 5]],
    });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    video.setBuffered([[0, 2.5]]);
    frames.tick(startTime + 16);
    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    video.setBuffered([[0, 1.5]]);
    frames.tick(startTime + 32);
    assert.equal(video.element.playbackRate, 1.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    video.setBuffered([[0, 3.0]]);
    frames.tick(startTime + 48);
    assert.equal(video.element.playbackRate, 1.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    video.setBuffered([[0, 4.5]]);
    frames.tick(startTime + 64);
    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("starts in buffering Indicator state when initial buffer is low and recovers to active", () => {
    const video = createFakeVideo({
      playbackRate: 1.0,
      buffered: [[0, 1.0]],
    });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 3.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(0);
    assert.equal(indicatorCalls.length, 0);
    assert.equal(video.element.playbackRate, 1.0);

    const startTime = readyTimestamp();
    frames.tick(startTime);
    assert.equal(video.element.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    video.setBuffered([[0, 5.0]]);
    frames.tick(startTime + 16);
    assert.equal(video.element.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    video.setBuffered([[0, 6.5]]);
    frames.tick(startTime + 32);
    assert.equal(video.element.playbackRate, 3.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.element.playbackRate, 1.0);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("clears buffering Indicator on stop and when live target speed drops to or below baseRate", () => {
    const video = createFakeVideo({
      playbackRate: 1.5,
      buffered: [[0, 1.0]],
    });
    let speed = 3.0;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => speed,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(video.element.playbackRate, 1.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    override.stop();
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);

    const nextStartTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(nextStartTime);
    assert.equal(video.element.playbackRate, 1.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "buffering" });

    speed = 1.5;
    frames.tick(nextStartTime + 16);
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);

    override.stop();
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("hides the Indicator with low buffer when baseRate equals or exceeds speed", () => {
    for (const [baseRate, speed] of [
      [2.0, 2.0],
      [2.5, 2.0],
    ] as const) {
      const video = createFakeVideo({
        playbackRate: baseRate,
        readyState: 2,
        buffered: [],
      });
      const frames = createFrameDriver();
      const indicatorCalls: Array<PlaybackIndicatorState> = [];
      const override = createPlaybackOverride({
        resolveVideo: () => video.element,
        getSpeed: () => speed,
        onVideo: (state) => indicatorCalls.push(state),
        requestFrame: frames.requestFrame,
        cancelFrame: frames.cancelFrame,
      });

      assert.equal(override.start(), true);
      frames.tick(readyTimestamp());
      assert.equal(video.element.playbackRate, baseRate);
      assert.equal(
        indicatorCalls.every((call) => call === null),
        true,
      );
      assert.equal(indicatorCalls.at(-1), null);

      override.stop();
      assert.equal(video.element.playbackRate, baseRate);
      assert.equal(
        indicatorCalls.every((call) => call === null),
        true,
      );
    }
  });

  test("restores the previous video rate and evaluates the new video on SPA swap", () => {
    const videoA = createFakeVideo({ playbackRate: 1.0 });
    const videoB = createFakeVideo({ playbackRate: 2.0 });
    const videoC = createFakeVideo({ playbackRate: 1.25 });
    let current = videoA.element;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => current,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(videoA.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: videoA.element, status: "active" });

    current = videoB.element;
    frames.tick(startTime + 16);
    assert.equal(videoA.element.playbackRate, 1.0);
    assert.equal(videoB.element.playbackRate, 2.0);
    assert.equal(indicatorCalls.at(-1), null);

    current = videoC.element;
    frames.tick(startTime + 32);
    assert.equal(videoB.element.playbackRate, 2.0);
    assert.equal(videoC.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: videoC.element, status: "active" });

    override.stop();
    assert.equal(videoC.element.playbackRate, 1.25);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("leaves a paused video paused when no speedup applies and plays once target speed exceeds baseRate", () => {
    const video = createFakeVideo({ playbackRate: 2.0, paused: true });
    let speed = 1.5;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => speed,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start(), true);
    frames.tick(readyTimestamp());
    assert.equal(video.playCalls, 0);
    assert.equal(video.element.paused, true);
    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(indicatorCalls.at(-1), null);

    override.stop();
    assert.equal(video.pauseCalls, 0);
    assert.equal(video.element.paused, true);
    assert.equal(video.element.playbackRate, 2.0);

    const nextStartTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(nextStartTime);
    assert.equal(video.playCalls, 0);
    assert.equal(video.element.paused, true);
    assert.equal(indicatorCalls.at(-1), null);

    speed = 2.5;
    frames.tick(nextStartTime + 16);
    assert.equal(video.playCalls, 1);
    assert.equal(video.element.paused, false);
    assert.equal(video.element.playbackRate, 2.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.element.playbackRate, 2.0);
    assert.equal(video.pauseCalls, 1);
    assert.equal(video.element.paused, true);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("drops boost and hides the Indicator when live target speed falls to or below baseRate", () => {
    const video = createFakeVideo({ playbackRate: 1.5 });
    let speed = 2.0;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => speed,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    speed = 1.2;
    frames.tick(startTime + 16);
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);

    speed = 2.5;
    frames.tick(startTime + 32);
    assert.equal(video.element.playbackRate, 2.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.element.playbackRate, 1.5);
    assert.equal(indicatorCalls.at(-1), null);
  });
});
