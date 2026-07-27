export interface WindowWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InitialWindowGeometry extends WindowWorkArea {
  minWidth: number;
  minHeight: number;
}

export const preferredWindowWidth = 1400;
export const preferredWindowHeight = 900;
export const minimumWindowWidth = 760;
export const minimumWindowHeight = 520;

const windowEdgeMargin = 16;

export function fitWindowToWorkArea(workArea: WindowWorkArea): InitialWindowGeometry {
  const workWidth = Math.max(1, Math.floor(workArea.width));
  const workHeight = Math.max(1, Math.floor(workArea.height));
  const horizontalInset = Math.min(windowEdgeMargin, Math.floor((workWidth - 1) / 2));
  const verticalInset = Math.min(windowEdgeMargin, Math.floor((workHeight - 1) / 2));
  const width = Math.max(1, Math.min(preferredWindowWidth, workWidth - horizontalInset * 2));
  const height = Math.max(1, Math.min(preferredWindowHeight, workHeight - verticalInset * 2));

  return {
    x: Math.round(workArea.x + (workWidth - width) / 2),
    y: Math.round(workArea.y + (workHeight - height) / 2),
    width,
    height,
    minWidth: Math.min(minimumWindowWidth, width),
    minHeight: Math.min(minimumWindowHeight, height)
  };
}
