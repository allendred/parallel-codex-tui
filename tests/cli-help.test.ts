import { describe, expect, it } from "vitest";
import { buildCliHelpText } from "../src/cli-help.js";

describe("buildCliHelpText", () => {
  it("renders the theme list from the provided theme names", () => {
    const help = buildCliHelpText(["alpha", "beta"]);

    expect(help).toContain("Quick start:");
    expect(help).toContain("parallel-codex-tui");
    expect(help).toContain("parallel-codex-tui --workspace ./my-project");
    expect(help).toContain("parallel-codex-tui --doctor");
    expect(help.indexOf("Quick start:")).toBeLessThan(help.indexOf("Common options:"));
    expect(help).toContain("First launch creates the local config");
    expect(help).toContain("Common options:");
    expect(help).toContain("Setup and support:");
    expect(help).toContain("Automation and recovery:");
    expect(help).toContain("Advanced:");
    expect(help).toContain("Temporarily use a TUI theme: alpha, beta");
    expect(help).toContain("List built-in TUI theme palettes");
    expect(help).toContain("combine with --theme to filter");
    expect(help).toContain("theme palette");
    expect(help).toContain("--probe-agents");
    expect(help).toContain("fresh + resume probes");
    expect(help).toContain("--probe-router");
    expect(help).toContain("live Codex Router request");
    expect(help).toContain("--runs");
    expect(help).toContain("--submit <request>");
    expect(help).toContain("--idempotency-key <key>");
    expect(help).toContain("--wait");
    expect(help).toContain("--cancel-run [id]");
    expect(help).toContain("--wait-run [id]");
    expect(help).toContain("--watch-run [id]");
    expect(help).toContain("--pause-feature <id>");
    expect(help).toContain("--cancel-feature <id>");
    expect(help).toContain("--resume-feature <id>");
    expect(help).toContain("--retry-task");
    expect(help).toContain("--wait-timeout <s>");
    expect(help).toContain("never cancels the run");
    expect(help).toContain("--json");
    expect(help).not.toContain("codex, graphite, paper");
  });
});
