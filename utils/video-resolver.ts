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

const HAVE_CURRENT_DATA =
  typeof HTMLMediaElement === "undefined" ? 2 : HTMLMediaElement.HAVE_CURRENT_DATA;

const SHADOW_CACHE_TTL_MS = 2_000;
const IGNORED_SHADOW_HOST_TAG = "SPEEDHOLD-UI";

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

interface FastQueryRoot extends TraversalRoot {
  readonly getElementsByTagName?: (qualifiedName: string) => ArrayLike<TraversalElement>;
  readonly querySelectorAll?: (selectors: string) => ArrayLike<TraversalElement>;
  readonly documentElement?: TraversalElement | null;
  readonly host?: (TraversalElement & { readonly isConnected?: boolean }) | null;
  readonly isConnected?: boolean;
  readonly lastElementChild?: TraversalElement | null;
}

interface DomTraversalElement extends TraversalElement {
  readonly lastElementChild?: DomTraversalElement | null;
  readonly previousElementSibling?: DomTraversalElement | null;
  readonly isConnected?: boolean;
}

interface ShadowRootCacheEntry {
  shadowRoots: WeakRef<FastQueryRoot>[];
  scannedAt: number;
  dirty: boolean;
  observing: boolean;
  observer: MutationObserver | null;
}

let shadowRootCache = new WeakMap<object, ShadowRootCacheEntry>();

export function clearVideoResolverCache(root?: TraversalRoot): void {
  if (root) {
    const entry = shadowRootCache.get(root);
    if (entry?.observing && entry.observer) {
      entry.observer.disconnect();
      entry.observing = false;
    }
    shadowRootCache.delete(root);
    return;
  }
  shadowRootCache = new WeakMap<object, ShadowRootCacheEntry>();
}

function getNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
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

function isIgnoredShadowHost(element: TraversalElement): boolean {
  return element.tagName.toUpperCase() === IGNORED_SHADOW_HOST_TAG;
}

function getOpenShadowRoot(element: TraversalElement): TraversalRoot | null {
  const shadowRoot = element.shadowRoot;
  // Forms with a named control called "shadowRoot" expose that element here instead of a ShadowRoot.
  if (!shadowRoot || "tagName" in shadowRoot) return null;
  return shadowRoot;
}

function supportsFastDomLookup(root: TraversalRoot): root is FastQueryRoot {
  const candidate = root as FastQueryRoot;
  return (
    typeof candidate.getElementsByTagName === "function" ||
    typeof candidate.querySelectorAll === "function"
  );
}

function queryRootVideos(root: FastQueryRoot): ArrayLike<TraversalElement> | null {
  if (typeof root.getElementsByTagName === "function") {
    return root.getElementsByTagName("video");
  }
  if (typeof root.querySelectorAll === "function") {
    return root.querySelectorAll("video");
  }
  return null;
}

function pushChildElements(
  node: TraversalRoot | DomTraversalElement,
  stack: (TraversalRoot | DomTraversalElement)[],
): void {
  const domNode = node as DomTraversalElement;
  if ("lastElementChild" in domNode) {
    let child = domNode.lastElementChild ?? null;
    while (child) {
      stack.push(child);
      child = child.previousElementSibling ?? null;
    }
    return;
  }

  const children = node.children;
  if (children && typeof children.length === "number") {
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }
}

function discoverOpenShadowRoots(root: FastQueryRoot): WeakRef<FastQueryRoot>[] {
  const shadowRoots: WeakRef<FastQueryRoot>[] = [];
  const visitedRoots = new Set<object>([root]);
  const stack: (TraversalRoot | DomTraversalElement)[] = [];

  if (root.documentElement) {
    stack.push(root.documentElement);
  } else if ("tagName" in root) {
    stack.push(root as DomTraversalElement);
  } else {
    pushChildElements(root, stack);
  }

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isIgnoredShadowHost(element)) continue;

      pushChildElements(current, stack);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        shadowRoots.push(new WeakRef(shadowRoot as FastQueryRoot));
        stack.push(shadowRoot);
      }
    } else {
      pushChildElements(current, stack);
    }
  }

  return shadowRoots;
}

function getObserverTarget(root: FastQueryRoot): Node | null {
  const target = root.documentElement ?? root;
  if (typeof Node !== "undefined" && !(target instanceof Node)) return null;
  return target as unknown as Node;
}

function armOneShotObserver(root: FastQueryRoot, entry: ShadowRootCacheEntry): void {
  if (entry.observing && entry.observer) {
    entry.observer.disconnect();
    entry.observing = false;
  }
  if (typeof MutationObserver !== "function") return;

  const target = getObserverTarget(root);
  if (!target) return;

  if (!entry.observer) {
    const observer = new MutationObserver(() => {
      entry.dirty = true;
      entry.observing = false;
      observer.disconnect();
    });
    entry.observer = observer;
  }

  try {
    entry.observer.observe(target, { childList: true, subtree: true });
    entry.observing = true;
  } catch {
    entry.observing = false;
  }
}

function getShadowRootCacheEntry(root: FastQueryRoot): ShadowRootCacheEntry {
  const now = getNow();
  const existing = shadowRootCache.get(root);
  if (
    existing &&
    !existing.dirty &&
    now >= existing.scannedAt &&
    now - existing.scannedAt < SHADOW_CACHE_TTL_MS
  ) {
    return existing;
  }

  const shadowRoots = discoverOpenShadowRoots(root);
  if (existing) {
    existing.shadowRoots = shadowRoots;
    existing.scannedAt = now;
    existing.dirty = false;
    armOneShotObserver(root, existing);
    return existing;
  }

  const entry: ShadowRootCacheEntry = {
    shadowRoots,
    scannedAt: now,
    dirty: false,
    observing: false,
    observer: null,
  };
  shadowRootCache.set(root, entry);
  armOneShotObserver(root, entry);
  return entry;
}

function collectVideosByTraversal(root: TraversalRoot): (VideoCandidate & TraversalElement)[] {
  const videos: (VideoCandidate & TraversalElement)[] = [];
  const stack: TraversalRoot[] = [root];
  const visitedRoots = new Set<object>([root]);

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    if ("tagName" in current) {
      const element = current as TraversalElement;
      if (isIgnoredShadowHost(element)) continue;

      pushChildElements(current, stack);

      if (isVideoCandidate(element)) videos.push(element);

      const shadowRoot = getOpenShadowRoot(element);
      if (shadowRoot && !visitedRoots.has(shadowRoot)) {
        visitedRoots.add(shadowRoot);
        stack.push(shadowRoot);
      }
    } else {
      pushChildElements(current, stack);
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

function defaultGetComputedStyle(
  element: TraversalElement,
): Pick<CSSStyleDeclaration, "display" | "visibility"> | null {
  if (typeof globalThis.getComputedStyle !== "function" || typeof Element === "undefined") {
    return null;
  }
  return element instanceof Element ? globalThis.getComputedStyle(element) : null;
}

function getDefaultViewport(): ViewportSize {
  return typeof window === "undefined"
    ? { width: 0, height: 0 }
    : { width: window.innerWidth, height: window.innerHeight };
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
  if (candidates.length === 1) {
    const element = candidates[0];
    if (element && isVideoCandidate(element)) {
      const ranked = rankVideoCandidate(
        element,
        isPlayingVideo(element),
        viewport,
        getComputedStyle,
        best,
      );
      if (ranked) best = ranked;
    }
    return best;
  }

  let hasNonPlaying = false;

  // Pass 1: rank actively playing candidates first so a visible playing video skips
  // getBoundingClientRect() and getComputedStyle() on paused feed videos.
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

function resolveVideoFast(
  root: FastQueryRoot,
  explicitViewport: ViewportSize | undefined,
  getComputedStyle: ComputedStyleLookup,
): ResolvedVideo<VideoCandidate & TraversalElement> | null {
  const lightVideos = queryRootVideos(root);
  const entry = getShadowRootCacheEntry(root);
  const refs = entry.shadowRoots;
  const rootIsVideo = "tagName" in root && isVideoCandidate(root as TraversalElement);

  if (!rootIsVideo && (!lightVideos || lightVideos.length === 0) && refs.length === 0) {
    return null;
  }

  const viewport = explicitViewport ?? getDefaultViewport();
  let best: RankedVideoCandidate | undefined;

  if (rootIsVideo) {
    const video = root as VideoCandidate & TraversalElement;
    const ranked = rankVideoCandidate(
      video,
      isPlayingVideo(video),
      viewport,
      getComputedStyle,
      best,
    );
    if (ranked) best = ranked;
  }

  if (lightVideos && lightVideos.length > 0) {
    best = rankCandidateList(lightVideos, viewport, getComputedStyle, best);
  }

  if (refs.length > 0) {
    const checkConnected = root.isConnected !== false;
    let writeIndex = 0;
    for (let index = 0; index < refs.length; index++) {
      const ref = refs[index];
      const shadowRoot = ref.deref();
      if (!shadowRoot || (checkConnected && shadowRoot.host?.isConnected === false)) {
        continue;
      }
      if (writeIndex !== index) refs[writeIndex] = ref;
      writeIndex++;

      const shadowVideos = queryRootVideos(shadowRoot);
      if (shadowVideos) {
        if (shadowVideos.length > 0) {
          best = rankCandidateList(shadowVideos, viewport, getComputedStyle, best);
        }
      } else {
        best = rankCandidateList(
          collectVideosByTraversal(shadowRoot),
          viewport,
          getComputedStyle,
          best,
        );
      }
    }
    refs.length = writeIndex;
  }

  return best ? { video: best.video, rect: best.rect } : null;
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

  const getComputedStyle = options.getComputedStyle ?? defaultGetComputedStyle;

  if (supportsFastDomLookup(root)) {
    return resolveVideoFast(root, options.viewport, getComputedStyle);
  }

  const viewport = options.viewport ?? getDefaultViewport();
  const best = rankCandidateList(
    collectVideosByTraversal(root),
    viewport,
    getComputedStyle,
    undefined,
  );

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
