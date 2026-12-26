export const DISABLED_SITE_ROW_HEIGHT = 28;
export const DISABLED_SITE_ROW_GAP = 2;
export const DISABLED_SITE_ROW_STRIDE = DISABLED_SITE_ROW_HEIGHT + DISABLED_SITE_ROW_GAP;
export const DISABLED_SITES_LIST_PADDING = 4;
export const DISABLED_SITES_VIEWPORT_HEIGHT = 124;
export const DISABLED_SITES_OVERSCAN = 4;

export interface VirtualWindowInput {
  readonly totalCount: number;
  readonly scrollTop: number;
  readonly viewportHeight?: number;
  readonly rowHeight?: number;
  readonly rowGap?: number;
  readonly overscan?: number;
}

export interface VirtualWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerHeight: number;
  readonly bottomSpacerHeight: number;
  readonly totalContentHeight: number;
}

export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const {
    totalCount,
    scrollTop,
    viewportHeight = DISABLED_SITES_VIEWPORT_HEIGHT,
    rowHeight = DISABLED_SITE_ROW_HEIGHT,
    rowGap = DISABLED_SITE_ROW_GAP,
    overscan = DISABLED_SITES_OVERSCAN,
  } = input;

  if (totalCount <= 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalContentHeight: 0,
    };
  }

  const stride = rowHeight + rowGap;
  const totalContentHeight = totalCount * rowHeight + (totalCount - 1) * rowGap;
  const maxScrollTop = Math.max(0, totalContentHeight - viewportHeight);
  const clampedScrollTop = Math.min(maxScrollTop, Math.max(0, scrollTop));

  const firstVisible = Math.floor(clampedScrollTop / stride);
  const visibleCount = Math.ceil((viewportHeight + rowGap) / stride) + 1;

  const startIndex = Math.max(0, firstVisible - overscan);
  const endIndex = Math.min(totalCount, firstVisible + visibleCount + overscan);

  // Subtract rowGap because the flex container's gap adds rowGap between spacer and adjacent item
  const topSpacerHeight = startIndex > 0 ? startIndex * stride - rowGap : 0;
  const remainingAfter = totalCount - endIndex;
  const bottomSpacerHeight = remainingAfter > 0 ? remainingAfter * stride - rowGap : 0;

  return {
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    totalContentHeight,
  };
}
