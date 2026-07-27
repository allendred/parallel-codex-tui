import { describe, expect, it } from "vitest";
import { shouldSuppressNativeMouseMode } from "../apps/desktop/src/renderer/src/terminal-input.js";

describe("desktop native terminal mouse policy", () => {
  it("keeps xterm in local selection mode for native Agent mouse protocols", () => {
    expect(shouldSuppressNativeMouseMode([1000])).toBe(true);
    expect(shouldSuppressNativeMouseMode([1002, 1006])).toBe(true);
    expect(shouldSuppressNativeMouseMode([9, 1016])).toBe(true);
  });

  it("leaves unrelated terminal modes to xterm", () => {
    expect(shouldSuppressNativeMouseMode([1049])).toBe(false);
    expect(shouldSuppressNativeMouseMode([2004])).toBe(false);
    expect(shouldSuppressNativeMouseMode([1000, 1049])).toBe(false);
    expect(shouldSuppressNativeMouseMode([[1000, 1]])).toBe(false);
  });
});
