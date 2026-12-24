import type { VideoRect, ViewportSize } from "./video-resolver";

export interface IndicatorPosition {
  readonly x: number;
  readonly y: number;
}

export interface IndicatorPadding {
  readonly top: number;
  readonly bottom: number;
  readonly horizontal: number;
}

export const INDICATOR_VERTICAL_OFFSET_RATIO = 0.2;

export const DEFAULT_INDICATOR_PADDING: IndicatorPadding = {
  top: 16,
  bottom: 56,
  horizontal: 72,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolvePaddingValue(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function hasValidRect(rect: VideoRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.right) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.bottom) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

function hasValidViewport(viewport: ViewportSize): boolean {
  return (
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  );
}

export function computeIndicatorPosition(
  rect: VideoRect,
  viewport: ViewportSize,
  padding: Partial<IndicatorPadding> = DEFAULT_INDICATOR_PADDING,
): IndicatorPosition | null {
  if (!hasValidRect(rect) || !hasValidViewport(viewport)) return null;

  const visibleLeft = Math.max(0, rect.left);
  const visibleRight = Math.min(viewport.width, rect.right);
  const visibleTop = Math.max(0, rect.top);
  const visibleBottom = Math.min(viewport.height, rect.bottom);

  const visibleWidth = visibleRight - visibleLeft;
  const visibleHeight = visibleBottom - visibleTop;
  if (!(visibleWidth > 0 && visibleHeight > 0)) return null;

  const topPadding = resolvePaddingValue(padding.top, DEFAULT_INDICATOR_PADDING.top);
  const bottomPadding = resolvePaddingValue(padding.bottom, DEFAULT_INDICATOR_PADDING.bottom);
  const horizontalPadding = resolvePaddingValue(
    padding.horizontal,
    DEFAULT_INDICATOR_PADDING.horizontal,
  );

  const rawX = visibleLeft + visibleWidth / 2;
  const rawY = visibleTop + visibleHeight * INDICATOR_VERTICAL_OFFSET_RATIO;

  const minX = horizontalPadding;
  const maxX = viewport.width - horizontalPadding;
  const x = minX <= maxX ? clamp(rawX, minX, maxX) : viewport.width / 2;

  const minY = topPadding;
  const maxY = viewport.height - bottomPadding;
  const y = minY <= maxY ? clamp(rawY, minY, maxY) : Math.max(0, maxY);

  return { x, y };
}
