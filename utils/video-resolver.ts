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

export type ComputedStyleLookup = (
  element: TraversalElement,
) => Pick<CSSStyleDeclaration, "display" | "visibility"> | null;

export interface ResolveVideoOptions {
  readonly root?: TraversalRoot;
  readonly viewport?: ViewportSize;
  readonly getComputedStyle?: ComputedStyleLookup;
  readonly pictureInPictureElement?: TraversalElement | null;
}

const HAVE_CURRENT_DATA =
  typeof HTMLMediaElement === "undefined" ? 2 : HTMLMediaElement.HAVE_CURRENT_DATA;

const CANDIDATE_TIER = {
  offscreenPlaying: 1,
  visiblePaused: 2,
  visiblePlaying: 3,
} as const;

type CandidateTier = (typeof CANDIDATE_TIER)[keyof typeof CANDIDATE_TIER];

interface RankedVideoCandidate {
  readonly video: VideoCandidate & TraversalElement;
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

function getOpenShadowRoot(element: TraversalElement): TraversalRoot | null {
  const shadowRoot = element.shadowRoot;
  // Forms with a named control called "shadowRoot" expose that element here instead of a ShadowRoot.
  if (!shadowRoot || "tagName" in shadowRoot) return null;
  return shadowRoot;
}

function collectVideos(root: TraversalRoot): (VideoCandidate & TraversalElement)[] {
  const videos: (VideoCandidate & TraversalElement)[] = [];
  const stack: TraversalRoot[] = [root];
  const visitedRoots = new Set<object>([root]);

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    const children = current.children;
    if (children && typeof children.length === "number") {
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        if (child) stack.push(child);
      }
    }

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isVideoCandidate(element)) videos.push(element);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        stack.push(shadowRoot);
      }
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

function rankVideoCandidate(
  video: VideoCandidate & TraversalElement,
  viewport: ViewportSize,
  getComputedStyle: ComputedStyleLookup | undefined,
): RankedVideoCandidate | null {
  const rect = video.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  if (isHiddenByStyle(video, getComputedStyle)) return null;

  const visibleArea = getVisibleArea(rect, viewport);
  const playing = isPlayingVideo(video);

  if (visibleArea > 0) {
    return {
      video,
      tier: playing ? CANDIDATE_TIER.visiblePlaying : CANDIDATE_TIER.visiblePaused,
      area: visibleArea,
    };
  }

  if (playing) {
    return {
      video,
      tier: CANDIDATE_TIER.offscreenPlaying,
      area: rect.width * rect.height,
    };
  }

  return null;
}

function isBetterCandidate(
  candidate: RankedVideoCandidate,
  current: RankedVideoCandidate | undefined,
): boolean {
  if (!current) return true;
  if (candidate.tier !== current.tier) return candidate.tier > current.tier;
  return candidate.area > current.area;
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
  const pictureInPictureElement: TraversalElement | null =
    options.pictureInPictureElement !== undefined
      ? options.pictureInPictureElement
      : typeof document === "undefined"
        ? null
        : (document.pictureInPictureElement ?? null);
  if (pictureInPictureElement && isVideoCandidate(pictureInPictureElement)) {
    return pictureInPictureElement;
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
  for (const video of collectVideos(root)) {
    const ranked = rankVideoCandidate(video, viewport, getComputedStyle);
    if (ranked && isBetterCandidate(ranked, best)) best = ranked;
  }

  return best?.video ?? null;
}
