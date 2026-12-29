import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";

import {
  createPlaybackOverride,
  hasBufferedPlayback,
  type PlaybackIndicatorState,
} from "../utils/playback-override";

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
    setReadyState(value: number) {
      state.readyState = value;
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

  test("hasBufferedPlayback uses O(log B) binary search on fragmented TimeRanges and bridges 5ms MSE micro-gaps", () => {
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < 4096; i++) {
      ranges.push([i * 2, i * 2 + 1.5]);
    }
    ranges.push([8192.005, 8250]); // 5ms MSE/HLS segment boundary micro-gap at currentTime = 8192

    let reads = 0;
    const fragmented = {
      seeking: false,
      readyState: 4,
      currentTime: 8192,
      duration: 10000,
      buffered: {
        length: ranges.length,
        start(index: number) {
          reads += 1;
          return ranges[index][0];
        },
        end(index: number) {
          reads += 1;
          return ranges[index][1];
        },
      },
    } as unknown as HTMLVideoElement;

    assert.equal(hasBufferedPlayback(fragmented, 4), true);
    // Binary search on 4,097 ranges should need far fewer than 40 reads (vs ~8,194 for linear scan).
    assert.equal(reads < 40, true);

    // Bridges a 5ms micro-gap between consecutive buffered segments ahead of currentTime.
    const bridged = createFakeVideo({
      currentTime: 0,
      buffered: [
        [0, 1.5],
        [1.505, 10],
      ],
    });
    assert.equal(hasBufferedPlayback(bridged.element, 4), true);

    // Does NOT bridge a real 0.5s gap or a far-future range.
    const realHole = createFakeVideo({
      currentTime: 0,
      buffered: [
        [0, 1.5],
        [2.0, 10],
      ],
    });
    assert.equal(hasBufferedPlayback(realHole.element, 4), false);

    const futureOnly = createFakeVideo({
      currentTime: 0,
      buffered: [[1.0, 20]],
    });
    assert.equal(hasBufferedPlayback(futureOnly.element, 4), false);
  });

  test("enforces playbackRate immediately on ratechange with 0-frame lag and removes listeners on stop", () => {
    const listeners = new Map<string, Set<() => void>>();
    const base = createFakeVideo({ playbackRate: 1.0 });
    const domVideo = Object.assign(base.element, {
      isConnected: true,
      ended: false,
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    }) as unknown as HTMLVideoElement;
    const emit = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    const frames = createFrameDriver();
    const override = createPlaybackOverride({
      resolveVideo: () => domVideo,
      getSpeed: () => 2.5,
      onVideo: () => {},
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(domVideo.playbackRate, 2.5);

    // Site resets playbackRate without waiting for the next frame tick.
    domVideo.playbackRate = 1.0;
    emit("ratechange");
    assert.equal(domVideo.playbackRate, 2.5);

    override.stop();
    assert.equal(domVideo.playbackRate, 1.0);
    for (const set of listeners.values()) {
      assert.equal(set.size, 0);
    }
  });

  test("keeps locked primary video during dropped-connection stall without hijacking ad video or re-resolving", () => {
    const listeners = new Map<string, Set<() => void>>();
    const primaryBase = createFakeVideo({ playbackRate: 1.0, readyState: 4, buffered: [[0, 60]] });
    let primaryConnected = true;
    const primary = Object.assign(primaryBase.element, {
      ended: false,
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    }) as unknown as HTMLVideoElement;
    Object.defineProperty(primary, "isConnected", {
      get: () => primaryConnected,
      configurable: true,
    });
    const emitPrimary = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    const adBase = createFakeVideo({ playbackRate: 1.0, readyState: 4, buffered: [[0, 60]] });
    const ad = Object.assign(adBase.element, {
      isConnected: true,
      ended: false,
    }) as unknown as HTMLVideoElement;

    let resolveCalls = 0;
    let resolvedTarget: HTMLVideoElement = primary;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => {
        resolveCalls += 1;
        return resolvedTarget;
      },
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    const startTime = readyTimestamp();
    assert.equal(override.start(), true);
    frames.tick(startTime);
    assert.equal(primary.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: primary, status: "active" });

    // Network drops: primary readyState falls to 1 and resolveVideo() would return the playing sidebar ad.
    resolvedTarget = ad;
    const callsBeforeStall = resolveCalls;
    primaryBase.setReadyState(1);
    primaryBase.setBuffered([]);
    emitPrimary("waiting");
    emitPrimary("stalled");

    // Even across 5 seconds of ticks, primary stays locked in buffering and ad is never hijacked.
    for (let i = 1; i <= 50; i++) {
      frames.tick(startTime + i * 100);
    }
    assert.equal(resolveCalls, callsBeforeStall);
    assert.equal(primary.playbackRate, 1.0);
    assert.equal(ad.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: primary, status: "buffering" });

    // Connection recovers on primary: boost resumes immediately on canplay.
    primaryBase.setReadyState(4);
    primaryBase.setBuffered([[0, 60]]);
    emitPrimary("canplay");
    assert.equal(primary.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: primary, status: "active" });

    // SPA disconnect immediately triggers re-resolution and hands off cleanly.
    primaryConnected = false;
    frames.tick(startTime + 5200);
    assert.equal(resolveCalls, callsBeforeStall + 1);
    assert.equal(primary.playbackRate, 1.0);
    assert.equal(ad.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: ad, status: "active" });

    override.stop();
    assert.equal(ad.playbackRate, 1.0);
  });

  test("event-driven mode without custom requestFrame activates, syncs speed, and cleans up without rAF", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const base = createFakeVideo({ playbackRate: 1.0, readyState: 4, buffered: [[0, 60]] });
    const domVideo = Object.assign(base.element, {
      isConnected: true,
      ended: false,
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    }) as unknown as HTMLVideoElement;
    const emit = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    let speed = 2.0;
    let resolveCalls = 0;
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => {
        resolveCalls += 1;
        return domVideo;
      },
      getSpeed: () => speed,
      onVideo: (state) => indicatorCalls.push(state),
    });

    assert.equal(override.start(), true);
    assert.equal(domVideo.playbackRate, 1.0);

    // Wait past MIN_HOLD_MS (100ms).
    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.equal(domVideo.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: domVideo, status: "active" });

    // Live speed update via sync() applies immediately.
    speed = 3.0;
    override.sync();
    assert.equal(domVideo.playbackRate, 3.0);

    // Hostile rate reset defeated immediately via ratechange.
    domVideo.playbackRate = 1.0;
    emit("ratechange");
    assert.equal(domVideo.playbackRate, 3.0);

    // Waiting/buffering event transitions immediately without re-resolving.
    const callsBeforeWait = resolveCalls;
    base.setReadyState(2);
    emit("waiting");
    assert.equal(domVideo.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: domVideo, status: "buffering" });
    assert.equal(resolveCalls, callsBeforeWait);

    override.stop();
    assert.equal(domVideo.playbackRate, 1.0);
    assert.equal(indicatorCalls.at(-1), null);
    for (const set of listeners.values()) {
      assert.equal(set.size, 0);
    }
  });

  test("skips redundant shadow-DOM re-resolution while locked shadow video stays connected and playing with no DOM mutations", () => {
    const globalEnv = globalThis as { document?: unknown; MutationObserver?: unknown };
    const hadDocument = "document" in globalEnv;
    const previousDocument = globalEnv.document;
    const hadMutationObserver = "MutationObserver" in globalEnv;
    const previousMutationObserver = globalEnv.MutationObserver;

    const observerState: { callback: ((records: MutationRecord[]) => void) | null } = {
      callback: null,
    };
    const fakeShadowRoot = {};
    const fakeDocument = {
      documentElement: {},
      pictureInPictureElement: null,
      getElementsByTagName() {
        return [] as unknown as HTMLCollectionOf<HTMLVideoElement>;
      },
    };

    class FakeMutationObserver {
      constructor(cb: (records: MutationRecord[]) => void) {
        observerState.callback = cb;
      }
      observe() {}
      disconnect() {
        observerState.callback = null;
      }
    }

    try {
      globalEnv.document = fakeDocument;
      globalEnv.MutationObserver = FakeMutationObserver;

      const baseA = createFakeVideo({ playbackRate: 1.0, readyState: 4, buffered: [[0, 60]] });
      let connectedA = true;
      const shadowVideoA = Object.assign(baseA.element, {
        ended: false,
        getRootNode() {
          return fakeShadowRoot;
        },
      }) as unknown as HTMLVideoElement;
      Object.defineProperty(shadowVideoA, "isConnected", {
        get: () => connectedA,
        configurable: true,
      });

      const baseB = createFakeVideo({ playbackRate: 1.0, readyState: 4, buffered: [[0, 60]] });
      const shadowVideoB = Object.assign(baseB.element, {
        isConnected: true,
        ended: false,
        getRootNode() {
          return fakeShadowRoot;
        },
      }) as unknown as HTMLVideoElement;

      let currentTarget: HTMLVideoElement = shadowVideoA;
      let resolveCalls = 0;
      const frames = createFrameDriver();
      const override = createPlaybackOverride({
        resolveVideo: () => {
          resolveCalls += 1;
          return currentTarget;
        },
        getSpeed: () => 2.0,
        onVideo: () => {},
        requestFrame: frames.requestFrame,
        cancelFrame: frames.cancelFrame,
      });

      const startTime = readyTimestamp();
      assert.equal(override.start(), true);
      frames.tick(startTime);
      assert.equal(shadowVideoA.playbackRate, 2.0);
      const callsAfterLock = resolveCalls;

      // Across 3 seconds of ticks with no DOM mutations, no redundant shadow walks occur.
      for (let i = 1; i <= 6; i++) {
        frames.tick(startTime + i * 500);
      }
      assert.equal(resolveCalls, callsAfterLock);

      // SpeedHold mounting its own <speedhold-ui> host does not trigger a shadow re-walk.
      observerState.callback?.([
        {
          addedNodes: [{ nodeType: 1, tagName: "SPEEDHOLD-UI" }],
          removedNodes: [],
        } as unknown as MutationRecord,
      ]);
      frames.tick(startTime + 3600);
      assert.equal(resolveCalls, callsAfterLock);

      // A real light-DOM element mutation enables the next fallback re-resolve.
      observerState.callback?.([
        {
          addedNodes: [{ nodeType: 1, tagName: "SHREDDIT-PLAYER" }],
          removedNodes: [],
        } as unknown as MutationRecord,
      ]);
      frames.tick(startTime + 4200);
      assert.equal(resolveCalls, callsAfterLock + 1);

      // Subsequent ticks without further mutations stay quiet again.
      frames.tick(startTime + 4800);
      frames.tick(startTime + 5400);
      assert.equal(resolveCalls, callsAfterLock + 1);

      // Removing the shadow video inside its own shadow root flips isConnected -> false and swaps immediately.
      currentTarget = shadowVideoB;
      connectedA = false;
      frames.tick(startTime + 5416);
      assert.equal(resolveCalls, callsAfterLock + 2);
      assert.equal(shadowVideoA.playbackRate, 1.0);
      assert.equal(shadowVideoB.playbackRate, 2.0);

      override.stop();
      assert.equal(shadowVideoB.playbackRate, 1.0);
    } finally {
      if (hadDocument) globalEnv.document = previousDocument;
      else delete globalEnv.document;
      if (hadMutationObserver) globalEnv.MutationObserver = previousMutationObserver;
      else delete globalEnv.MutationObserver;
    }
  });

  test("latched session activates synchronously with 0ms delay, emits active or buffering, and restores baseRate on stop", () => {
    const video = createFakeVideo({ playbackRate: 1.25, buffered: [[0, 60]] });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.5,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start({ session: "latched" }), true);
    assert.equal(video.element.playbackRate, 2.5);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.element.playbackRate, 1.25);
    assert.equal(indicatorCalls.at(-1), null);

    const lowBufferVideo = createFakeVideo({ playbackRate: 1.0, buffered: [[0, 1.0]] });
    const lowBufferIndicators: Array<PlaybackIndicatorState> = [];
    const lowBufferOverride = createPlaybackOverride({
      resolveVideo: () => lowBufferVideo.element,
      getSpeed: () => 3.0,
      onVideo: (state) => lowBufferIndicators.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(lowBufferOverride.start({ session: "latched" }), true);
    assert.equal(lowBufferVideo.element.playbackRate, 1.0);
    assert.deepEqual(lowBufferIndicators.at(-1), {
      video: lowBufferVideo.element,
      status: "buffering",
    });

    lowBufferOverride.stop();
    assert.equal(lowBufferIndicators.at(-1), null);
  });

  test("latched session returns false with no indicator when target speed does not exceed video playbackRate", () => {
    for (const [baseRate, speed] of [
      [2.0, 2.0],
      [2.5, 2.0],
    ] as const) {
      const video = createFakeVideo({ playbackRate: baseRate });
      const frames = createFrameDriver();
      const indicatorCalls: Array<PlaybackIndicatorState> = [];
      const override = createPlaybackOverride({
        resolveVideo: () => video.element,
        getSpeed: () => speed,
        onVideo: (state) => indicatorCalls.push(state),
        requestFrame: frames.requestFrame,
        cancelFrame: frames.cancelFrame,
      });

      assert.equal(override.start({ session: "latched" }), false);
      assert.equal(video.element.playbackRate, baseRate);
      assert.equal(indicatorCalls.length, 0);
    }
  });

  test("latched session on a paused video applies rate and indicator without calling play or pause", () => {
    const video = createFakeVideo({ playbackRate: 1.0, paused: true, buffered: [[0, 60]] });
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => video.element,
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start({ session: "latched" }), true);
    assert.equal(video.playCalls, 0);
    assert.equal(video.element.paused, true);
    assert.equal(video.element.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: video.element, status: "active" });

    override.stop();
    assert.equal(video.pauseCalls, 0);
    assert.equal(video.element.paused, true);
    assert.equal(video.element.playbackRate, 1.0);
    assert.equal(indicatorCalls.at(-1), null);
  });

  test("latched session stays locked on a manually paused primary video and re-resolves on ended or disconnect", () => {
    const listeners = new Map<string, Set<() => void>>();
    const primaryBase = createFakeVideo({ playbackRate: 1.0, paused: false, buffered: [[0, 60]] });
    let primaryPaused = false;
    let primaryEnded = false;
    let primaryConnected = true;
    const primary = Object.assign(primaryBase.element, {
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    }) as unknown as HTMLVideoElement;
    Object.defineProperties(primary, {
      paused: { get: () => primaryPaused, configurable: true },
      ended: { get: () => primaryEnded, configurable: true },
      isConnected: { get: () => primaryConnected, configurable: true },
    });
    const emitPrimary = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    const sidebarBase = createFakeVideo({ playbackRate: 1.0, paused: false, buffered: [[0, 60]] });
    const sidebar = Object.assign(sidebarBase.element, {
      isConnected: true,
      ended: false,
    }) as unknown as HTMLVideoElement;

    let resolvedTarget: HTMLVideoElement = primary;
    let resolveCalls = 0;
    const frames = createFrameDriver();
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => {
        resolveCalls += 1;
        return resolvedTarget;
      },
      getSpeed: () => 2.0,
      onVideo: (state) => indicatorCalls.push(state),
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    });

    assert.equal(override.start({ session: "latched" }), true);
    assert.equal(primary.playbackRate, 2.0);
    const callsAfterStart = resolveCalls;

    resolvedTarget = sidebar;
    primaryPaused = true;
    emitPrimary("pause");
    const baseNow = performance.now();
    for (let i = 1; i <= 5; i++) {
      frames.tick(baseNow + i * 600);
    }
    assert.equal(resolveCalls, callsAfterStart);
    assert.equal(primary.playbackRate, 2.0);
    assert.equal(sidebar.playbackRate, 1.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: primary, status: "active" });

    primaryEnded = true;
    emitPrimary("ended");
    frames.tick(baseNow + 3600);
    assert.equal(resolveCalls, callsAfterStart + 1);
    assert.equal(primary.playbackRate, 1.0);
    assert.equal(sidebar.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: sidebar, status: "active" });

    override.stop();
    assert.equal(sidebar.playbackRate, 1.0);

    primaryPaused = false;
    primaryEnded = false;
    primaryConnected = true;
    resolvedTarget = primary;
    assert.equal(override.start({ session: "latched" }), true);
    const callsBeforeDisconnect = resolveCalls;

    resolvedTarget = sidebar;
    primaryConnected = false;
    frames.tick(baseNow + 4200);
    assert.equal(resolveCalls, callsBeforeDisconnect + 1);
    assert.equal(primary.playbackRate, 1.0);
    assert.equal(sidebar.playbackRate, 2.0);

    override.stop();
    assert.equal(sidebar.playbackRate, 1.0);
  });

  test("latched session handles live sync speed changes, hostile ratechange resets, and cleans up listeners on stop", () => {
    const listeners = new Map<string, Set<() => void>>();
    const base = createFakeVideo({ playbackRate: 1.0, buffered: [[0, 60]] });
    const domVideo = Object.assign(base.element, {
      isConnected: true,
      ended: false,
      addEventListener(type: string, fn: () => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    }) as unknown as HTMLVideoElement;
    const emit = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    let speed = 2.0;
    const indicatorCalls: Array<PlaybackIndicatorState> = [];
    const override = createPlaybackOverride({
      resolveVideo: () => domVideo,
      getSpeed: () => speed,
      onVideo: (state) => indicatorCalls.push(state),
    });

    assert.equal(override.start({ session: "latched" }), true);
    assert.equal(domVideo.playbackRate, 2.0);
    assert.deepEqual(indicatorCalls.at(-1), { video: domVideo, status: "active" });

    speed = 3.5;
    override.sync();
    assert.equal(domVideo.playbackRate, 3.5);

    domVideo.playbackRate = 1.0;
    emit("ratechange");
    assert.equal(domVideo.playbackRate, 3.5);

    override.stop();
    assert.equal(domVideo.playbackRate, 1.0);
    assert.equal(indicatorCalls.at(-1), null);
    for (const set of listeners.values()) {
      assert.equal(set.size, 0);
    }
  });
});
