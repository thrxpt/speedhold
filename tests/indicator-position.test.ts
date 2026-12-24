import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { computeIndicatorPosition, DEFAULT_INDICATOR_PADDING } from "../utils/indicator-position";
import type { VideoRect } from "../utils/video-resolver";

function makeRect(left: number, top: number, width: number, height: number): VideoRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

describe("computeIndicatorPosition", () => {
  test("positions the Indicator on a normal centered video", () => {
    const viewport = { width: 1280, height: 720 };
    const rect = makeRect(320, 180, 640, 360);

    assert.deepEqual(computeIndicatorPosition(rect, viewport), { x: 640, y: 252 });
  });

  test("positions the Indicator inside the visible portion when the top is scrolled offscreen", () => {
    const viewport = { width: 1280, height: 720 };
    const moderateScroll = makeRect(320, -200, 640, 360);
    assert.deepEqual(computeIndicatorPosition(moderateScroll, viewport), { x: 640, y: 32 });

    const sliver = makeRect(320, -330, 640, 360);
    assert.deepEqual(computeIndicatorPosition(sliver, viewport), {
      x: 640,
      y: DEFAULT_INDICATOR_PADDING.top,
    });
  });

  test("positions the Indicator inside the visible portion when the bottom is scrolled offscreen", () => {
    const viewport = { width: 1280, height: 720 };
    const moderateScroll = makeRect(320, 520, 640, 360);
    assert.deepEqual(computeIndicatorPosition(moderateScroll, viewport), { x: 640, y: 560 });

    const sliver = makeRect(320, 680, 640, 360);
    assert.deepEqual(computeIndicatorPosition(sliver, viewport), {
      x: 640,
      y: viewport.height - DEFAULT_INDICATOR_PADDING.bottom,
    });
  });

  test("positions the Indicator within the viewport for a tall vertical video taller than the viewport", () => {
    const viewport = { width: 1280, height: 720 };
    const rect = makeRect(440, -300, 400, 1400);

    assert.deepEqual(computeIndicatorPosition(rect, viewport), { x: 640, y: 144 });
  });

  test("centers and clamps horizontally when a video is clipped on the left, right, or both sides", () => {
    const viewport = { width: 1000, height: 800 };

    const leftClipped = makeRect(-300, 100, 600, 400);
    assert.deepEqual(computeIndicatorPosition(leftClipped, viewport), { x: 150, y: 180 });

    const leftSliver = makeRect(-560, 100, 600, 400);
    assert.deepEqual(computeIndicatorPosition(leftSliver, viewport), {
      x: DEFAULT_INDICATOR_PADDING.horizontal,
      y: 180,
    });

    const rightSliver = makeRect(960, 100, 600, 400);
    assert.deepEqual(computeIndicatorPosition(rightSliver, viewport), {
      x: viewport.width - DEFAULT_INDICATOR_PADDING.horizontal,
      y: 180,
    });

    const widerThanViewport = makeRect(-200, 100, 1600, 400);
    assert.deepEqual(computeIndicatorPosition(widerThanViewport, viewport), { x: 500, y: 180 });
  });

  test("returns null when a video is completely offscreen or merely touching a viewport edge", () => {
    const viewport = { width: 1000, height: 800 };

    assert.equal(computeIndicatorPosition(makeRect(100, -500, 400, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(100, 900, 400, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(-500, 100, 400, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(1100, 100, 400, 300), viewport), null);

    assert.equal(computeIndicatorPosition(makeRect(100, -300, 400, 300), viewport), null);
    assert.equal(
      computeIndicatorPosition(makeRect(100, viewport.height, 400, 300), viewport),
      null,
    );
    assert.equal(computeIndicatorPosition(makeRect(-400, 100, 400, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(viewport.width, 100, 400, 300), viewport), null);
  });

  test("returns null for zero-dimension, negative, or non-finite rect or viewport values", () => {
    const viewport = { width: 1000, height: 800 };

    assert.equal(computeIndicatorPosition(makeRect(100, 100, 0, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(100, 100, 400, 0), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(100, 100, 0, 0), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(100, 100, -400, 300), viewport), null);
    assert.equal(computeIndicatorPosition(makeRect(100, 100, 400, -300), viewport), null);

    const nonFiniteRects: VideoRect[] = [
      { left: Number.NaN, right: 500, top: 100, bottom: 400, width: 400, height: 300 },
      {
        left: 100,
        right: Number.POSITIVE_INFINITY,
        top: 100,
        bottom: 400,
        width: 400,
        height: 300,
      },
      {
        left: 100,
        right: 500,
        top: Number.NEGATIVE_INFINITY,
        bottom: 400,
        width: 400,
        height: 300,
      },
      { left: 100, right: 500, top: 100, bottom: Number.NaN, width: 400, height: 300 },
      {
        left: 100,
        right: 500,
        top: 100,
        bottom: 400,
        width: Number.POSITIVE_INFINITY,
        height: 300,
      },
      { left: 100, right: 500, top: 100, bottom: 400, width: 400, height: Number.NaN },
    ];
    for (const rect of nonFiniteRects) {
      assert.equal(computeIndicatorPosition(rect, viewport), null);
    }

    const validRect = makeRect(100, 100, 400, 300);
    assert.equal(computeIndicatorPosition(validRect, { width: 0, height: 800 }), null);
    assert.equal(computeIndicatorPosition(validRect, { width: 1000, height: 0 }), null);
    assert.equal(computeIndicatorPosition(validRect, { width: -100, height: 800 }), null);
    assert.equal(computeIndicatorPosition(validRect, { width: 1000, height: -100 }), null);
    assert.equal(computeIndicatorPosition(validRect, { width: Number.NaN, height: 800 }), null);
    assert.equal(
      computeIndicatorPosition(validRect, { width: 1000, height: Number.POSITIVE_INFINITY }),
      null,
    );
  });

  test("respects custom padding overrides and sanitizes negative or non-finite values", () => {
    const viewport = { width: 1000, height: 800 };

    const topSliver = makeRect(0, -190, 20, 200);
    assert.deepEqual(
      computeIndicatorPosition(topSliver, viewport, { top: 24, bottom: 80, horizontal: 40 }),
      { x: 40, y: 24 },
    );

    const partialOverride = makeRect(0, -190, 20, 200);
    assert.deepEqual(computeIndicatorPosition(partialOverride, viewport, { top: 30 }), {
      x: DEFAULT_INDICATOR_PADDING.horizontal,
      y: 30,
    });

    const bottomSliver = makeRect(0, 790, 20, 200);
    assert.deepEqual(computeIndicatorPosition(bottomSliver, viewport, { bottom: 80 }), {
      x: DEFAULT_INDICATOR_PADDING.horizontal,
      y: 720,
    });

    assert.deepEqual(
      computeIndicatorPosition(topSliver, viewport, {
        top: -10,
        bottom: Number.NaN,
        horizontal: -25,
      }),
      { x: 10, y: 2 },
    );

    assert.deepEqual(
      computeIndicatorPosition(bottomSliver, viewport, {
        top: Number.POSITIVE_INFINITY,
        bottom: Number.NaN,
        horizontal: Number.NEGATIVE_INFINITY,
      }),
      {
        x: DEFAULT_INDICATOR_PADDING.horizontal,
        y: viewport.height - DEFAULT_INDICATOR_PADDING.bottom,
      },
    );
  });

  test("handles viewports smaller than the configured padding", () => {
    const narrowViewport = { width: 100, height: 400 };
    assert.deepEqual(computeIndicatorPosition(makeRect(0, 100, 100, 200), narrowViewport), {
      x: 50,
      y: 140,
    });

    const shortViewport = { width: 400, height: 60 };
    assert.deepEqual(computeIndicatorPosition(makeRect(100, 0, 200, 60), shortViewport), {
      x: 200,
      y: 4,
    });

    const tinyViewport = { width: 80, height: 40 };
    assert.deepEqual(computeIndicatorPosition(makeRect(0, 0, 80, 40), tinyViewport), {
      x: 40,
      y: 0,
    });
  });
});
