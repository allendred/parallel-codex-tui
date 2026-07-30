import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("desktop renderer API", () => {
  it("passes an optional message idempotency key to the daemon", async () => {
    const source = await readFile(
      new URL("../apps/desktop/src/renderer/src/api.ts", import.meta.url),
      "utf8"
    );

    expect(source).toContain("idempotencyKey?: string");
    expect(source).toContain("...(idempotencyKey ? { idempotencyKey } : {})");
  });
});
