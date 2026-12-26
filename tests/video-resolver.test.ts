import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createResolvedRectCache,
  resolveVideo,
  resolveVideoWithRect,
  type TraversalElement,
  type TraversalRoot,
  type VideoCandidate,
  type VideoRect,
} from "../utils/video-resolver";

const VIEWPORT = { width: 1000, height: 800 };

interface FakeVideo extends VideoCandidate, TraversalElement {
  readonly id: string;
}

interface FakeElement extends TraversalElement {
  children: TraversalElement[];
  shadowRoot: TraversalRoot | null;
}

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

interface FakeRoot extends TraversalRoot {
  children: TraversalElement[];
}

function makeRoot(children: TraversalElement[] = []): FakeRoot {
  return { children };
}

function makeElement(
  tagName: string,
  children: TraversalElement[] = [],
  shadowRoot: TraversalRoot | null = null,
): FakeElement {
  return { tagName, children, shadowRoot };
}

function makeVideo(
  id: string,
  overrides: {
    tagName?: string;
    paused?: boolean;
    ended?: boolean;
    readyState?: number;
    rect?: VideoRect;
    shadowRoot?: TraversalRoot | null;
    children?: TraversalElement[];
  } = {},
): FakeVideo {
  const rect = overrides.rect ?? makeRect(0, 0, 640, 360);
  return {
    id,
    tagName: overrides.tagName ?? "VIDEO",
    paused: overrides.paused ?? false,
    ended: overrides.ended ?? false,
    readyState: overrides.readyState ?? 2,
    children: overrides.children ?? [],
    shadowRoot: overrides.shadowRoot ?? null,
    getBoundingClientRect: () => rect,
  };
}

describe("resolveVideo", () => {
  test("returns null when no video elements exist", () => {
    const root = makeRoot([makeElement("DIV", [makeElement("SPAN")])]);
    assert.equal(resolveVideo({ root, viewport: VIEWPORT }), null);
  });

  test("ignores zero-area videos even when actively playing", () => {
    const zeroWidth = makeVideo("zero-width", { rect: makeRect(10, 10, 0, 360) });
    const zeroHeight = makeVideo("zero-height", { rect: makeRect(10, 10, 640, 0) });
    const zeroBoth = makeVideo("zero-both", { rect: makeRect(0, 0, 0, 0) });

    const root = makeRoot([zeroWidth, zeroHeight, zeroBoth]);
    assert.equal(resolveVideo({ root, viewport: VIEWPORT }), null);
  });

  test("ignores videos hidden by display or visibility styles", () => {
    const hiddenDisplay = makeVideo("display-none", { rect: makeRect(0, 0, 900, 700) });
    const hiddenVisibility = makeVideo("visibility-hidden", { rect: makeRect(0, 0, 800, 600) });
    const collapsedVisibility = makeVideo("visibility-collapse", {
      rect: makeRect(0, 0, 700, 500),
    });
    const visible = makeVideo("visible", { rect: makeRect(0, 0, 200, 150) });

    const styles = new Map<TraversalElement, { display: string; visibility: string }>([
      [hiddenDisplay, { display: "none", visibility: "visible" }],
      [hiddenVisibility, { display: "block", visibility: "hidden" }],
      [collapsedVisibility, { display: "block", visibility: "collapse" }],
      [visible, { display: "block", visibility: "visible" }],
    ]);

    const root = makeRoot([hiddenDisplay, hiddenVisibility, collapsedVisibility, visible]);
    const resolved = resolveVideo<FakeVideo>({
      root,
      viewport: VIEWPORT,
      getComputedStyle: (element) => styles.get(element) ?? null,
    });
    assert.equal(resolved, visible);
  });

  test("prefers an actively playing visible video over a larger paused visible video", () => {
    const pausedLarge = makeVideo("paused-large", {
      paused: true,
      rect: makeRect(0, 0, 900, 700),
    });
    const playingSmall = makeVideo("playing-small", {
      paused: false,
      readyState: 2,
      rect: makeRect(50, 50, 200, 150),
    });

    const root = makeRoot([pausedLarge, playingSmall]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), playingSmall);
  });

  test("treats readyState below HAVE_CURRENT_DATA or ended videos as not playing", () => {
    const metadataOnly = makeVideo("ready-1", {
      paused: false,
      readyState: 1,
      rect: makeRect(0, 0, 800, 600),
    });
    const emptyData = makeVideo("ready-0", {
      paused: false,
      readyState: 0,
      rect: makeRect(0, 0, 800, 600),
    });
    const endedVideo = makeVideo("ended", {
      paused: false,
      ended: true,
      readyState: 4,
      rect: makeRect(0, 0, 800, 600),
    });
    const currentData = makeVideo("ready-2", {
      paused: false,
      ended: false,
      readyState: 2,
      rect: makeRect(0, 0, 160, 90),
    });

    const root = makeRoot([metadataOnly, emptyData, endedVideo, currentData]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), currentData);
  });

  test("ranks visible playing videos by viewport intersection area", () => {
    const mostlyOffscreenHuge = makeVideo("huge-clipped", {
      rect: makeRect(0, -1900, 1000, 2000),
    });
    const fullyVisibleSmaller = makeVideo("fully-visible", {
      rect: makeRect(100, 100, 400, 300),
    });

    const root = makeRoot([mostlyOffscreenHuge, fullyVisibleSmaller]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), fullyVisibleSmaller);
  });

  test("ranks visible paused videos by intersection area when none are playing visibly", () => {
    const offscreenPlaying = makeVideo("offscreen-playing", {
      paused: false,
      rect: makeRect(0, 1200, 800, 600),
    });
    const pausedClipped = makeVideo("paused-clipped", {
      paused: true,
      readyState: 0,
      rect: makeRect(0, -450, 500, 500),
    });
    const pausedPreloadNone = makeVideo("paused-preload-none", {
      paused: true,
      readyState: 0,
      rect: makeRect(100, 100, 300, 200),
    });

    const root = makeRoot([offscreenPlaying, pausedClipped, pausedPreloadNone]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), pausedPreloadNone);
  });

  test("falls back to largest off-screen playing video when none intersect the viewport", () => {
    const above = makeVideo("above", { rect: makeRect(0, -500, 300, 200) });
    const below = makeVideo("below", { rect: makeRect(0, 900, 600, 400) });
    const left = makeVideo("left", { rect: makeRect(-400, 0, 300, 200) });
    const right = makeVideo("right", { rect: makeRect(1100, 0, 300, 200) });

    const root = makeRoot([above, below, left, right]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), below);
  });

  test("treats videos merely touching a viewport edge as off-screen", () => {
    const touchingTop = makeVideo("touching-top", {
      paused: true,
      rect: makeRect(0, -200, 400, 200),
    });
    const touchingBottom = makeVideo("touching-bottom", {
      paused: true,
      rect: makeRect(0, VIEWPORT.height, 400, 200),
    });
    const offscreenPlaying = makeVideo("offscreen-playing", {
      paused: false,
      rect: makeRect(0, 1000, 100, 100),
    });

    const root = makeRoot([touchingTop, touchingBottom, offscreenPlaying]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), offscreenPlaying);
  });

  test("returns null when only off-screen paused, ended, or loading videos exist", () => {
    const paused = makeVideo("paused", { paused: true, rect: makeRect(0, 900, 640, 360) });
    const ended = makeVideo("ended", {
      paused: false,
      ended: true,
      rect: makeRect(0, -500, 640, 360),
    });
    const loading = makeVideo("loading", {
      paused: false,
      readyState: 1,
      rect: makeRect(1100, 0, 640, 360),
    });

    const root = makeRoot([paused, ended, loading]);
    assert.equal(resolveVideo({ root, viewport: VIEWPORT }), null);
  });

  test("traverses open and nested shadow roots and compares them with light-DOM videos", () => {
    const slottedPaused = makeVideo("slotted-paused", {
      paused: true,
      rect: makeRect(0, 0, 600, 400),
    });
    const nestedPlaying = makeVideo("nested-playing", {
      paused: false,
      rect: makeRect(0, 0, 320, 180),
    });
    const innerHost = makeElement("INNER-PLAYER", [], makeRoot([nestedPlaying]));
    const outerHost = makeElement("OUTER-PLAYER", [slottedPaused], makeRoot([innerHost]));

    const root = makeRoot([outerHost]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), nestedPlaying);
  });

  test("ignores closed shadow roots, clobbered shadowRoot controls, and cyclic references", () => {
    const closedHost = makeElement("CLOSED-HOST", [], null);
    const clobberedShadow = makeElement("INPUT", [
      makeVideo("clobbered", { rect: makeRect(0, 0, 900, 700) }),
    ]);
    const formHost = makeElement("FORM", [], clobberedShadow);

    const cyclicRoot = makeRoot();
    const cyclicHost = makeElement("CYCLIC-HOST", [], cyclicRoot);
    const validVideo = makeVideo("valid", { rect: makeRect(0, 0, 200, 100) });
    cyclicRoot.children = [cyclicHost, validVideo];

    const root = makeRoot([closedHost, formHost, cyclicHost]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), validVideo);
  });

  test("breaks equal tier and area ties by first element in DOM traversal order", () => {
    const first = makeVideo("first", { rect: makeRect(0, 0, 400, 300) });
    const second = makeVideo("second", { rect: makeRect(400, 300, 400, 300) });

    const root = makeRoot([first, second]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), first);
  });

  test("matches lowercase XHTML video tags and ignores non-media video elements", () => {
    const nonMedia = makeElement("VIDEO");
    const xhtmlVideo = makeVideo("xhtml", {
      tagName: "video",
      rect: makeRect(0, 0, 300, 200),
    });

    const root = makeRoot([nonMedia, xhtmlVideo]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), xhtmlVideo);
  });

  test("resolves the Picture-in-Picture video over a larger visible playing video", () => {
    const visiblePlaying = makeVideo("visible-playing", {
      paused: false,
      rect: makeRect(0, 0, 900, 700),
    });
    const pipVideo = makeVideo("pip", {
      paused: true,
      rect: makeRect(0, 0, 200, 150),
    });

    const root = makeRoot([visiblePlaying]);
    assert.equal(
      resolveVideo<FakeVideo>({
        root,
        viewport: VIEWPORT,
        pictureInPictureElement: pipVideo,
      }),
      pipVideo,
    );
  });

  test("resolves a Picture-in-Picture video with a zero-area rect even without root", () => {
    const visiblePlaying = makeVideo("visible-playing", {
      paused: false,
      rect: makeRect(0, 0, 900, 700),
    });
    const pipVideo = makeVideo("pip-zero", {
      paused: true,
      rect: makeRect(0, 0, 0, 0),
    });

    const root = makeRoot([visiblePlaying]);
    assert.equal(
      resolveVideo<FakeVideo>({
        root,
        viewport: VIEWPORT,
        pictureInPictureElement: pipVideo,
      }),
      pipVideo,
    );
    assert.equal(resolveVideo<FakeVideo>({ pictureInPictureElement: pipVideo }), pipVideo);
  });

  test("resolves an off-screen, CSS-hidden, or lowercase XHTML Picture-in-Picture video", () => {
    const visiblePlaying = makeVideo("visible-playing", {
      paused: false,
      rect: makeRect(0, 0, 900, 700),
    });
    const offscreenPip = makeVideo("pip-offscreen", {
      paused: true,
      rect: makeRect(0, -1000, 640, 360),
    });
    const hiddenStyles = [
      { display: "none", visibility: "visible" },
      { display: "block", visibility: "hidden" },
      { display: "block", visibility: "collapse" },
    ];
    const xhtmlPip = makeVideo("pip-xhtml", {
      tagName: "video",
      paused: true,
      rect: makeRect(0, 0, 0, 0),
    });

    assert.equal(
      resolveVideo<FakeVideo>({
        root: makeRoot(),
        viewport: VIEWPORT,
        pictureInPictureElement: offscreenPip,
      }),
      offscreenPip,
    );
    assert.equal(
      resolveVideo<FakeVideo>({
        root: makeRoot([visiblePlaying]),
        viewport: VIEWPORT,
        pictureInPictureElement: offscreenPip,
      }),
      offscreenPip,
    );

    for (const style of hiddenStyles) {
      const hiddenPip = makeVideo(`pip-${style.display}-${style.visibility}`, {
        paused: true,
        rect: makeRect(0, 0, 320, 180),
      });
      const styles = new Map<TraversalElement, { display: string; visibility: string }>([
        [hiddenPip, style],
        [visiblePlaying, { display: "block", visibility: "visible" }],
      ]);
      assert.equal(
        resolveVideo<FakeVideo>({
          root: makeRoot([visiblePlaying]),
          viewport: VIEWPORT,
          pictureInPictureElement: hiddenPip,
          getComputedStyle: (element) => styles.get(element) ?? null,
        }),
        hiddenPip,
      );
    }

    assert.equal(
      resolveVideo<FakeVideo>({
        root: makeRoot([visiblePlaying]),
        viewport: VIEWPORT,
        pictureInPictureElement: xhtmlPip,
      }),
      xhtmlPip,
    );
  });

  test("falls back to normal DOM and shadow-root ranking when pictureInPictureElement is null or invalid", () => {
    const slottedPaused = makeVideo("slotted-paused", {
      paused: true,
      rect: makeRect(0, 0, 600, 400),
    });
    const nestedPlaying = makeVideo("nested-playing", {
      paused: false,
      rect: makeRect(0, 0, 320, 180),
    });
    const host = makeElement("PLAYER-HOST", [slottedPaused], makeRoot([nestedPlaying]));
    const root = makeRoot([host]);

    assert.equal(
      resolveVideo<FakeVideo>({
        root,
        viewport: VIEWPORT,
        pictureInPictureElement: null,
      }),
      nestedPlaying,
    );
    assert.equal(
      resolveVideo({
        root: makeRoot(),
        viewport: VIEWPORT,
        pictureInPictureElement: null,
      }),
      null,
    );
    assert.equal(
      resolveVideo<FakeVideo>({
        root,
        viewport: VIEWPORT,
        pictureInPictureElement: makeElement("DIV"),
      }),
      nestedPlaying,
    );
    assert.equal(
      resolveVideo<FakeVideo>({
        root,
        viewport: VIEWPORT,
        pictureInPictureElement: makeElement("VIDEO"),
      }),
      nestedPlaying,
    );
  });

  test("defaults to document.pictureInPictureElement when omitted and respects explicit null", () => {
    const globalDocument = globalThis as { document?: unknown };
    const hadDocument = "document" in globalDocument;
    const previousDocument = globalDocument.document;
    const visiblePlaying = makeVideo("visible-playing", {
      paused: false,
      rect: makeRect(0, 0, 800, 600),
    });
    const pipVideo = makeVideo("pip", {
      paused: true,
      rect: makeRect(0, 0, 0, 0),
    });

    try {
      globalDocument.document = {
        children: [visiblePlaying],
        pictureInPictureElement: pipVideo,
      };

      assert.equal(resolveVideo(), pipVideo);
      assert.equal(
        resolveVideo<FakeVideo>({
          root: makeRoot([visiblePlaying]),
          viewport: VIEWPORT,
          pictureInPictureElement: null,
        }),
        visiblePlaying,
      );

      globalDocument.document = {
        children: [visiblePlaying],
        pictureInPictureElement: undefined,
      };
      assert.equal(resolveVideo({ viewport: VIEWPORT }), visiblePlaying);
    } finally {
      if (hadDocument) {
        globalDocument.document = previousDocument;
      } else {
        delete globalDocument.document;
      }
    }
  });

  test("uses light-DOM getElementsByTagName fast path without walking DOM children when a visible playing video exists", () => {
    const pausedOffscreen = makeVideo("paused-offscreen", {
      paused: true,
      rect: makeRect(0, 1200, 640, 360),
    });
    const playingVisible = makeVideo("playing-visible", {
      paused: false,
      rect: makeRect(20, 20, 800, 450),
    });

    let childrenWalked = 0;
    const fastRoot = {
      get children() {
        childrenWalked += 1;
        return [makeElement("DIV", [pausedOffscreen, playingVisible])];
      },
      getElementsByTagName(tagName: string) {
        assert.equal(tagName, "video");
        return [pausedOffscreen, playingVisible];
      },
    };

    const resolved = resolveVideo<FakeVideo>({ root: fastRoot, viewport: VIEWPORT });
    assert.equal(resolved, playingVisible);
    assert.equal(childrenWalked, 0);
  });

  test("falls back to shadow-DOM traversal when light-DOM fast path finds no visible playing video", () => {
    const lightPaused = makeVideo("light-paused", {
      paused: true,
      rect: makeRect(0, 0, 800, 600),
    });
    const shadowPlaying = makeVideo("shadow-playing", {
      paused: false,
      rect: makeRect(40, 40, 320, 180),
    });
    const nestedHost = makeElement("NESTED-PLAYER", [], makeRoot([shadowPlaying]));
    const outerHost = makeElement("OUTER-PLAYER", [lightPaused], makeRoot([nestedHost]));

    const fastRoot = {
      children: [outerHost],
      getElementsByTagName() {
        return [lightPaused];
      },
    };

    const resolved = resolveVideo<FakeVideo>({ root: fastRoot, viewport: VIEWPORT });
    assert.equal(resolved, shadowPlaying);
  });

  test("skips SpeedHold's own speedhold-ui shadow host during traversal", () => {
    let speedholdShadowAccessed = 0;
    const speedholdHost: TraversalElement = {
      tagName: "SPEEDHOLD-UI",
      children: [],
      get shadowRoot() {
        speedholdShadowAccessed += 1;
        return makeRoot([makeVideo("inside-ui", { rect: makeRect(0, 0, 900, 700) })]);
      },
    };
    const realVideo = makeVideo("real", { paused: true, rect: makeRect(0, 0, 400, 300) });

    const root = makeRoot([speedholdHost, realVideo]);
    assert.equal(resolveVideo<FakeVideo>({ root, viewport: VIEWPORT }), realVideo);
    assert.equal(speedholdShadowAccessed, 0);

    // Also skipped during light-DOM fast-path shadow fallback.
    const fastRoot = {
      children: [speedholdHost, realVideo],
      getElementsByTagName() {
        return [realVideo];
      },
    };
    assert.equal(resolveVideo<FakeVideo>({ root: fastRoot, viewport: VIEWPORT }), realVideo);
    assert.equal(speedholdShadowAccessed, 0);
  });

  test("skips getComputedStyle on offscreen paused videos and skips layout/style on paused videos when a visible playing video exists", () => {
    let pausedRectCalls = 0;
    const pausedVisible: FakeVideo = {
      ...makeVideo("paused-visible", { paused: true, rect: makeRect(0, 0, 800, 600) }),
      getBoundingClientRect() {
        pausedRectCalls += 1;
        return makeRect(0, 0, 800, 600);
      },
    };
    const pausedOffscreen = makeVideo("paused-offscreen", {
      paused: true,
      rect: makeRect(0, 2000, 640, 360),
    });
    const playingVisible = makeVideo("playing-visible", {
      paused: false,
      rect: makeRect(10, 10, 400, 300),
    });
    const smallerPlaying = makeVideo("smaller-playing", {
      paused: false,
      rect: makeRect(10, 10, 200, 100),
    });

    const styledElements: TraversalElement[] = [];
    const root = makeRoot([pausedVisible, pausedOffscreen, playingVisible, smallerPlaying]);
    const resolved = resolveVideo<FakeVideo>({
      root,
      viewport: VIEWPORT,
      getComputedStyle: (el) => {
        styledElements.push(el);
        return { display: "block", visibility: "visible" };
      },
    });

    assert.equal(resolved, playingVisible);
    assert.equal(pausedRectCalls, 0);
    assert.deepEqual(styledElements, [playingVisible]);

    // When only paused videos exist, offscreen paused videos never trigger getComputedStyle.
    const pausedStyledElements: TraversalElement[] = [];
    const pausedOnlyRoot = makeRoot([pausedOffscreen, pausedVisible]);
    const resolvedPaused = resolveVideo<FakeVideo>({
      root: pausedOnlyRoot,
      viewport: VIEWPORT,
      getComputedStyle: (el) => {
        pausedStyledElements.push(el);
        return { display: "block", visibility: "visible" };
      },
    });
    assert.equal(resolvedPaused, pausedVisible);
    assert.deepEqual(pausedStyledElements, [pausedVisible]);
  });

  test("resolveVideoWithRect returns the measured rect and leaves PiP rect null without measuring", () => {
    const rect = makeRect(50, 80, 640, 360);
    const playing = makeVideo("playing", { paused: false, rect });
    const withRect = resolveVideoWithRect<FakeVideo>({
      root: makeRoot([playing]),
      viewport: VIEWPORT,
    });
    assert.deepEqual(withRect, { video: playing, rect });

    let pipRectCalls = 0;
    const pip: FakeVideo = {
      ...makeVideo("pip", { paused: true }),
      getBoundingClientRect() {
        pipRectCalls += 1;
        return makeRect(0, 0, 100, 100);
      },
    };
    const pipResult = resolveVideoWithRect<FakeVideo>({ pictureInPictureElement: pip });
    assert.deepEqual(pipResult, { video: pip, rect: null });
    assert.equal(pipRectCalls, 0);
  });

  test("createResolvedRectCache reuses fresh rects on lock/swap and clears stale rects on same-video updates or toggles", () => {
    const rectA = makeRect(10, 20, 640, 360);
    const rectAStale = makeRect(10, 200, 640, 360);
    const rectB = makeRect(30, 40, 800, 450);
    const videoA = makeVideo("a", { rect: rectA });
    const videoB = makeVideo("b", { rect: rectB });
    const cache = createResolvedRectCache<FakeVideo>();

    // Initial lock consumes the freshly recorded rect once and clears the cache.
    assert.equal(cache.record({ video: videoA, rect: rectA }), videoA);
    assert.deepEqual(cache.consumeForVideo(videoA, null), rectA);
    assert.equal(cache.consumeForVideo(videoA, null), null);

    // Same-video update (e.g. heartbeat re-resolve + status change) discards and clears the cached rect.
    assert.equal(cache.record({ video: videoA, rect: rectAStale }), videoA);
    assert.equal(cache.consumeForVideo(videoA, videoA), null);
    assert.equal(cache.consumeForVideo(videoA, null), null);

    // Explicit clear (e.g. showIndicator toggle) drops any unconsumed rect from a deduplicated heartbeat.
    assert.equal(cache.record({ video: videoA, rect: rectAStale }), videoA);
    cache.clear();
    assert.equal(cache.consumeForVideo(videoA, null), null);

    // Video swap consumes the new video's fresh rect cleanly.
    assert.equal(cache.record({ video: videoB, rect: rectB }), videoB);
    assert.deepEqual(cache.consumeForVideo(videoB, videoA), rectB);
  });
});
