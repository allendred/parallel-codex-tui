import { describe, expect, it } from "vitest";
import {
  fitWindowToWorkArea,
  minimumWindowHeight,
  minimumWindowWidth
} from "../apps/desktop/src/main/window-geometry.js";

describe("desktop window geometry", () => {
  it("fits the initial window inside a compact display work area", () => {
    expect(fitWindowToWorkArea({ x: 0, y: 30, width: 1280, height: 631 })).toEqual({
      x: 16,
      y: 46,
      width: 1248,
      height: 599,
      minWidth: minimumWindowWidth,
      minHeight: minimumWindowHeight
    });
  });

  it("centers the preferred size on a larger display", () => {
    expect(fitWindowToWorkArea({ x: 0, y: 0, width: 1920, height: 1080 })).toEqual({
      x: 260,
      y: 90,
      width: 1400,
      height: 900,
      minWidth: minimumWindowWidth,
      minHeight: minimumWindowHeight
    });
  });

  it("never requires a minimum size larger than the available display", () => {
    expect(fitWindowToWorkArea({ x: -700, y: 20, width: 700, height: 480 })).toEqual({
      x: -684,
      y: 36,
      width: 668,
      height: 448,
      minWidth: 668,
      minHeight: 448
    });
  });
});
