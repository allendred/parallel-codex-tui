import { describe, expect, it } from "vitest";
import { startupPreflightMessages } from "../src/cli-startup-preflight.js";

describe("startupPreflightMessages", () => {
  it("keeps a healthy startup quiet", () => {
    expect(startupPreflightMessages({
      ok: true,
      lines: [
        "workspace permissions: ok (read/write/search)",
        "codex: ok",
        "codex capabilities: ok (exec sandbox/add-dir)",
        "workers.codex proxy: direct (no proxy configured)",
        "native workspace trust: interactive (confirm only workspaces you trust when prompted)"
      ]
    })).toEqual([]);
  });

  it("summarizes actionable failures without flooding chat", () => {
    const messages = startupPreflightMessages({
      ok: false,
      lines: [
        "workspace permissions: denied (/tmp/project; need read/write/search)",
        "codex: missing",
        "claude capabilities: incompatible (--resume missing)",
        "workers.codex proxy: unreachable (127.0.0.1:7890)",
        "workers.codex.model.env.OPENAI_API_KEY: missing env OPENAI_API_KEY"
      ]
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]?.from).toBe("system");
    expect(messages[0]?.text).toContain("## Setup needed");
    expect(messages[0]?.text).toContain("- Workspace is not writable");
    expect(messages[0]?.text).toContain("- Codex CLI was not found");
    expect(messages[0]?.text).toContain("- claude CLI is incompatible");
    expect(messages[0]?.text).toContain("- Configured proxy is unreachable");
    expect(messages[0]?.text).toContain("1 more issue");
    expect(messages[0]?.text).toContain("Install and sign in to the Codex CLI");
    expect(messages[0]?.text).toContain("Run `parallel-codex-tui --doctor`");
    expect(messages[0]?.text).not.toContain("Startup preflight needs attention");
  });

  it("explains how to continue when the optional Claude role is unavailable", () => {
    const [message] = startupPreflightMessages({
      ok: false,
      lines: ["claude: missing"]
    });

    expect(message?.text).toContain("Claude CLI was not found");
    expect(message?.text).toContain("install and sign in to Claude Code");
    expect(message?.text).toContain("open role settings with `Ctrl+E`");
    expect(message?.text).toContain("move Claude roles to an installed Provider");
  });

  it("keeps non-blocking compatibility warnings in doctor output", () => {
    expect(startupPreflightMessages({
      ok: true,
      lines: ["codex capabilities: warning (help not recognized; compatibility unverified)"]
    })).toEqual([]);
  });
});
