import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bundledCodexExecutable,
  codexNativeTarget,
  withBundledCodexOnPath
} from "../apps/desktop/src/main/bundled-codex.js";

describe("desktop bundled Codex", () => {
  it("keeps the pinned CLI, staging hook, and packaged resource wired together", async () => {
    const packageJson = JSON.parse(await readFile(
      join(process.cwd(), "apps", "desktop", "package.json"),
      "utf8"
    ));

    expect(packageJson.devDependencies["@openai/codex"]).toBe("0.145.0");
    expect(packageJson.scripts.postinstall).toBe("node node_modules/electron/install.js");
    expect(packageJson.build.beforePack).toBe("scripts/stage-bundled-codex.cjs");
    expect(packageJson.build.extraResources).toContainEqual({
      from: "build/bundled-codex",
      to: "bundled-codex"
    });
  });

  it("maps supported desktop targets to the official native packages", () => {
    expect(codexNativeTarget("darwin", "arm64")).toEqual({
      packageName: "@openai/codex-darwin-arm64",
      targetTriple: "aarch64-apple-darwin",
      executableName: "codex"
    });
    expect(codexNativeTarget("linux", "x64")?.packageName)
      .toBe("@openai/codex-linux-x64");
    expect(codexNativeTarget("win32", "x64")?.executableName)
      .toBe("codex.exe");
    expect(codexNativeTarget("freebsd", "x64")).toBeNull();
  });

  it("keeps the user's PATH first and appends the bundled fallback once", async () => {
    const resources = await mkdtemp(join(tmpdir(), "pct-bundled-codex-"));
    const executable = bundledCodexExecutable(resources, "darwin", "arm64");
    expect(executable).not.toBeNull();
    await mkdir(dirname(executable!), { recursive: true });
    await writeFile(executable!, "#!/bin/sh\nexit 0\n");
    await chmod(executable!, 0o755);

    const first = withBundledCodexOnPath(
      { PATH: "/custom/bin:/usr/bin" },
      resources,
      "darwin",
      "arm64"
    );
    const second = withBundledCodexOnPath(first, resources, "darwin", "arm64");

    expect(first.PATH).toBe(`/custom/bin:/usr/bin:${dirname(executable!)}`);
    expect(second.PATH).toBe(first.PATH);
    expect(first.PCT_BUNDLED_CODEX).toBe(executable);
  });

  it("does not advertise a fallback that was not packaged", () => {
    const env = withBundledCodexOnPath(
      { PATH: "/usr/bin" },
      "/missing/resources",
      "darwin",
      "arm64"
    );
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});
