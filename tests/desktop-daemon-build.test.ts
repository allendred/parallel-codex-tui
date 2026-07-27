import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  daemonArtifactBuildId,
  daemonBuildMatches
} from "../apps/desktop/src/main/daemon-build.js";

describe("desktop daemon build identity", () => {
  it("changes when the packaged application artifact changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-desktop-daemon-build-"));
    const artifact = join(root, "app.asar");
    await writeFile(artifact, "first");
    const first = daemonArtifactBuildId("0.4.6", artifact);

    await writeFile(artifact, "second-build");
    const second = daemonArtifactBuildId("0.4.6", artifact);

    expect(second).not.toBe(first);
  });

  it("still produces a stable identity before a development artifact exists", () => {
    const artifact = join(tmpdir(), "pct-missing-daemon-artifact", "daemon.js");

    expect(daemonArtifactBuildId("0.4.6", artifact)).toBe(
      `0.4.6:${artifact}:missing`
    );
  });

  it("rejects legacy and changed daemon states while accepting the current build", () => {
    expect(daemonBuildMatches(undefined, "current")).toBe(false);
    expect(daemonBuildMatches("", "current")).toBe(false);
    expect(daemonBuildMatches("previous", "current")).toBe(false);
    expect(daemonBuildMatches("current", "current")).toBe(true);
  });
});
