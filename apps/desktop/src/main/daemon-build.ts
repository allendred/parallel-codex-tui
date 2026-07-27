import { statSync } from "node:fs";

export function daemonArtifactBuildId(version: string, artifactPath: string): string {
  try {
    const stats = statSync(artifactPath);
    return [version, artifactPath, stats.size, Math.trunc(stats.mtimeMs), stats.ino].join(":");
  } catch {
    return [version, artifactPath, "missing"].join(":");
  }
}

export function daemonBuildMatches(stateBuildId: unknown, currentBuildId: string): boolean {
  return typeof stateBuildId === "string"
    && stateBuildId.length > 0
    && stateBuildId === currentBuildId;
}
