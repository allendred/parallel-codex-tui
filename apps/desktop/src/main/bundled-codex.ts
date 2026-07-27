import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface CodexNativeTarget {
  packageName: string;
  targetTriple: string;
  executableName: string;
}

const targets: Partial<Record<NodeJS.Platform, Partial<Record<string, CodexNativeTarget>>>> = {
  darwin: {
    arm64: {
      packageName: "@openai/codex-darwin-arm64",
      targetTriple: "aarch64-apple-darwin",
      executableName: "codex"
    },
    x64: {
      packageName: "@openai/codex-darwin-x64",
      targetTriple: "x86_64-apple-darwin",
      executableName: "codex"
    }
  },
  linux: {
    arm64: {
      packageName: "@openai/codex-linux-arm64",
      targetTriple: "aarch64-unknown-linux-musl",
      executableName: "codex"
    },
    x64: {
      packageName: "@openai/codex-linux-x64",
      targetTriple: "x86_64-unknown-linux-musl",
      executableName: "codex"
    }
  },
  win32: {
    arm64: {
      packageName: "@openai/codex-win32-arm64",
      targetTriple: "aarch64-pc-windows-msvc",
      executableName: "codex.exe"
    },
    x64: {
      packageName: "@openai/codex-win32-x64",
      targetTriple: "x86_64-pc-windows-msvc",
      executableName: "codex.exe"
    }
  }
};

export function codexNativeTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): CodexNativeTarget | null {
  return targets[platform]?.[arch] ?? null;
}

export function bundledCodexExecutable(
  resourcesPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const target = codexNativeTarget(platform, arch);
  return target
    ? join(resourcesPath, "bundled-codex", target.targetTriple, "bin", target.executableName)
    : null;
}

export function withBundledCodexOnPath(
  env: NodeJS.ProcessEnv,
  resourcesPath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): NodeJS.ProcessEnv {
  const executable = bundledCodexExecutable(resourcesPath, platform, arch);
  if (!executable || !existsSync(executable)) {
    return { ...env };
  }

  const binDirectory = dirname(executable);
  const currentPath = env.PATH?.trim() ?? "";
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const pathEntries = currentPath.split(pathDelimiter).filter(Boolean);
  if (!pathEntries.includes(binDirectory)) {
    pathEntries.push(binDirectory);
  }
  return {
    ...env,
    PATH: pathEntries.join(pathDelimiter),
    PCT_BUNDLED_CODEX: executable
  };
}
