const NATIVE_MOUSE_MODES = new Set([9, 1000, 1002, 1003, 1005, 1006, 1015, 1016]);

export function shouldSuppressNativeMouseMode(params: (number | number[])[]): boolean {
  return params.length > 0 && params.every((value) => (
    typeof value === "number" && NATIVE_MOUSE_MODES.has(value)
  ));
}
