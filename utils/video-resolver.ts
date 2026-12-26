export interface VideoRect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface VideoCandidate {
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  getBoundingClientRect(): VideoRect;
}

export interface TraversalElement {
  readonly tagName: string;
  readonly children: ArrayLike<TraversalElement>;
  readonly shadowRoot: TraversalRoot | null;
}

export interface TraversalRoot {
  readonly children: ArrayLike<TraversalElement>;
}

export interface ResolvedVideo<T extends VideoCandidate & TraversalElement = HTMLVideoElement> {
  readonly video: T;
  readonly rect: VideoRect | null;
}

export type ComputedStyleLookup = (
  element: TraversalElement,
) => Pick<CSSStyleDeclaration, "display" | "visibility"> | null;

export interface ResolveVideoOptions {
  readonly root?: TraversalRoot;
  readonly viewport?: ViewportSize;
  readonly getComputedStyle?: ComputedStyleLookup;
  readonly pictureInPictureElement?: TraversalElement | null;
}

interface FastTraversalRoot extends TraversalRoot {
  getElementsByTagName(qualifiedName: string): ArrayLike<TraversalElement>;
}

interface LinkedTraversalParent {
  readonly lastElementChild: (TraversalElement & LinkedTraversalChild) | null;
}

interface LinkedTraversalChild {
  readonly previousElementSibling: (TraversalElement & LinkedTraversalChild) | null;
}

const HAVE_CURRENT_DATA =
  typeof HTMLMediaElement === "undefined" ? 2 : HTMLMediaElement.HAVE_CURRENT_DATA;

const SPEEDHOLD_UI_TAG = "SPEEDHOLD-UI";

const CANDIDATE_TIER = {
  offscreenPlaying: 1,
  visiblePaused: 2,
  visiblePlaying: 3,
} as const;

type CandidateTier = (typeof CANDIDATE_TIER)[keyof typeof CANDIDATE_TIER];

interface RankedVideoCandidate {
  readonly video: VideoCandidate & TraversalElement;
  readonly rect: VideoRect;
  readonly tier: CandidateTier;
  readonly area: number;
}

function isVideoCandidate(element: TraversalElement): element is VideoCandidate & TraversalElement {
  if (element.tagName.toUpperCase() !== "VIDEO") return false;
  const candidate = element as Partial<VideoCandidate>;
  return (
    typeof candidate.paused === "boolean" &&
    typeof candidate.ended === "boolean" &&
    typeof candidate.readyState === "number" &&
    typeof candidate.getBoundingClientRect === "function"
  );
}

function isSpeedHoldUiHost(element: TraversalElement): boolean {
  return element.tagName.toUpperCase() === SPEEDHOLD_UI_TAG;
}

function getOpenShadowRoot(element: TraversalElement): TraversalRoot | null {
  const shadowRoot = element.shadowRoot;
  // Forms with a named control called "shadowRoot" expose that element here instead of a ShadowRoot.
  if (!shadowRoot || "tagName" in shadowRoot) return null;
  return shadowRoot;
}

function hasGetElementsByTagName(root: TraversalRoot): root is FastTraversalRoot {
  return typeof (root as Partial<FastTraversalRoot>).getElementsByTagName === "function";
}

function pushChildrenInReverse(current: TraversalRoot, stack: TraversalRoot[]): void {
  if ("lastElementChild" in current) {
    let child = (current as TraversalRoot & LinkedTraversalParent).lastElementChild;
    while (child) {
      stack.push(child);
      child = child.previousElementSibling;
    }
    return;
  }

  const children = current.children;
  if (children && typeof children.length === "number") {
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }
}

function collectVideos(root: TraversalRoot): (VideoCandidate & TraversalElement)[] {
  const videos: (VideoCandidate & TraversalElement)[] = [];
  const stack: TraversalRoot[] = [root];
  const visitedRoots = new Set<object>([root]);

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isSpeedHoldUiHost(element)) continue;

      pushChildrenInReverse(current, stack);

      if (isVideoCandidate(element)) videos.push(element);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        stack.push(shadowRoot);
      }
    } else {
      pushChildrenInReverse(current, stack);
    }
  }

  return videos;
}

function collectShadowVideos(root: TraversalRoot): (VideoCandidate & TraversalElement)[] {
  const videos: (VideoCandidate & TraversalElement)[] = [];
  const stack: TraversalRoot[] = [root];
  const visitedRoots = new Set<object>([root]);
  const shadowRoots: TraversalRoot[] = [];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isSpeedHoldUiHost(element)) continue;

      pushChildrenInReverse(current, stack);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        shadowRoots.push(shadowRoot);
      }
    } else {
      pushChildrenInReverse(current, stack);
    }
  }

  if (shadowRoots.length === 0) return videos;

  // Traverse discovered shadow roots (and any nested shadow roots) in DOM order.
  for (let index = shadowRoots.length - 1; index >= 0; index--) {
    stack.push(shadowRoots[index]);
  }

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isSpeedHoldUiHost(element)) continue;

      pushChildrenInReverse(current, stack);

      if (isVideoCandidate(element)) videos.push(element);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        stack.push(shadowRoot);
      }
    } else {
      pushChildrenInReverse(current, stack);
    }
  }

  return videos;
}

function isPlayingVideo(video: VideoCandidate): boolean {
  return !video.paused && !video.ended && video.readyState >= HAVE_CURRENT_DATA;
}

function getVisibleArea(rect: VideoRect, viewport: ViewportSize): number {
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  if (!(viewport.width > 0 && viewport.height > 0)) return 0;

  const visibleWidth = Math.min(viewport.width, rect.right) - Math.max(0, rect.left);
  const visibleHeight = Math.min(viewport.height, rect.bottom) - Math.max(0, rect.top);
  if (!(visibleWidth > 0 && visibleHeight > 0)) return 0;
  return visibleWidth * visibleHeight;
}

function isHiddenByStyle(
  video: TraversalElement,
  getComputedStyle: ComputedStyleLookup | undefined,
): boolean {
  if (!getComputedStyle) return false;
  const style = getComputedStyle(video);
  return Boolean(
    style &&
    (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse"),
  );
}

function canBeatCandidate(
  tier: CandidateTier,
  area: number,
  current: RankedVideoCandidate | undefined,
): boolean {
  if (!current) return true;
  if (tier !== current.tier) return tier > current.tier;
  return area > current.area;
}

function rankVideoCandidate(
  video: VideoCandidate & TraversalElement,
  playing: boolean,
  viewport: ViewportSize,
  getComputedStyle: ComputedStyleLookup | undefined,
  currentBest: RankedVideoCandidate | undefined,
): RankedVideoCandidate | null {
  if (!playing && currentBest?.tier === CANDIDATE_TIER.visiblePlaying) return null;

  const rect = video.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;

  const visibleArea = getVisibleArea(rect, viewport);

  let tier: CandidateTier;
  let area: number;
  if (visibleArea > 0) {
    tier = playing ? CANDIDATE_TIER.visiblePlaying : CANDIDATE_TIER.visiblePaused;
    area = visibleArea;
  } else if (playing) {
    tier = CANDIDATE_TIER.offscreenPlaying;
    area = rect.width * rect.height;
  } else {
    return null;
  }

  if (!canBeatCandidate(tier, area, currentBest)) return null;
  if (isHiddenByStyle(video, getComputedStyle)) return null;

  return { video, rect, tier, area };
}

function rankCandidateList(
  candidates: ArrayLike<TraversalElement>,
  viewport: ViewportSize,
  getComputedStyle: ComputedStyleLookup | undefined,
  initialBest: RankedVideoCandidate | undefined,
): RankedVideoCandidate | undefined {
  let best = initialBest;
  let hasNonPlaying = false;

  // Pass 1: rank actively playing candidates first. Once any visible playing video is found,
  // all paused candidates can be skipped without calling getBoundingClientRect() or getComputedStyle().
  for (let index = 0; index < candidates.length; index++) {
    const element = candidates[index];
    if (!element || !isVideoCandidate(element)) continue;

    if (!isPlayingVideo(element)) {
      hasNonPlaying = true;
      continue;
    }

    const ranked = rankVideoCandidate(element, true, viewport, getComputedStyle, best);
    if (ranked) best = ranked;
  }

  if (!hasNonPlaying || best?.tier === CANDIDATE_TIER.visiblePlaying) return best;

  // Pass 2: rank non-playing candidates only when no visible playing video exists.
  for (let index = 0; index < candidates.length; index++) {
    const element = candidates[index];
    if (!element || !isVideoCandidate(element) || isPlayingVideo(element)) continue;

    const ranked = rankVideoCandidate(element, false, viewport, getComputedStyle, best);
    if (ranked) best = ranked;
  }

  return best;
}

export function resolveVideoWithRect(): ResolvedVideo<HTMLVideoElement> | null;
export function resolveVideoWithRect(
  options: Omit<ResolveVideoOptions, "root" | "pictureInPictureElement"> & {
    readonly root?: Document | ShadowRoot;
    readonly pictureInPictureElement?: Element | null;
  },
): ResolvedVideo<HTMLVideoElement> | null;
export function resolveVideoWithRect<
  T extends VideoCandidate & TraversalElement = VideoCandidate & TraversalElement,
>(options: ResolveVideoOptions): ResolvedVideo<T> | null;
export function resolveVideoWithRect(
  options: ResolveVideoOptions = {},
): ResolvedVideo<VideoCandidate & TraversalElement> | null {
  const pictureInPictureElement: TraversalElement | null =
    options.pictureInPictureElement !== undefined
      ? options.pictureInPictureElement
      : typeof document === "undefined"
        ? null
        : (document.pictureInPictureElement ?? null);
  if (pictureInPictureElement && isVideoCandidate(pictureInPictureElement)) {
    return { video: pictureInPictureElement, rect: null };
  }

  const root = options.root ?? (typeof document === "undefined" ? null : document);
  if (!root) return null;

  const viewport =
    options.viewport ??
    (typeof window === "undefined"
      ? { width: 0, height: 0 }
      : { width: window.innerWidth, height: window.innerHeight });

  const getComputedStyle =
    options.getComputedStyle ??
    (typeof globalThis.getComputedStyle === "function" && typeof Element !== "undefined"
      ? (element) => (element instanceof Element ? globalThis.getComputedStyle(element) : null)
      : undefined);

  let best: RankedVideoCandidate | undefined;
  if (hasGetElementsByTagName(root)) {
    best = rankCandidateList(
      root.getElementsByTagName("video"),
      viewport,
      getComputedStyle,
      undefined,
    );
    if (best?.tier !== CANDIDATE_TIER.visiblePlaying) {
      const shadowVideos = collectShadowVideos(root);
      if (shadowVideos.length > 0) {
        best = rankCandidateList(shadowVideos, viewport, getComputedStyle, best);
      }
    }
  } else {
    best = rankCandidateList(collectVideos(root), viewport, getComputedStyle, undefined);
  }

  return best ? { video: best.video, rect: best.rect } : null;
}

export function resolveVideo(): HTMLVideoElement | null;
export function resolveVideo(
  options: Omit<ResolveVideoOptions, "root" | "pictureInPictureElement"> & {
    readonly root?: Document | ShadowRoot;
    readonly pictureInPictureElement?: Element | null;
  },
): HTMLVideoElement | null;
export function resolveVideo<
  T extends VideoCandidate & TraversalElement = VideoCandidate & TraversalElement,
>(options: ResolveVideoOptions): T | null;
export function resolveVideo(
  options: ResolveVideoOptions = {},
): (VideoCandidate & TraversalElement) | null {
  return resolveVideoWithRect(options)?.video ?? null;
}

export function createResolvedRectCache<
  T extends VideoCandidate & TraversalElement = HTMLVideoElement,
>() {
  let cached: ResolvedVideo<T> | null = null;

  return {
    record(resolved: ResolvedVideo<T> | null): T | null {
      cached = resolved;
      return resolved?.video ?? null;
    },
    consumeForVideo(video: T | null, previousVideo: T | null): VideoRect | null {
      const rect =
        video !== null && video !== previousVideo && cached?.video === video ? cached.rect : null;
      cached = null;
      return rect;
    },
    clear() {
      cached = null;
    },
  };
}
