import { describe, expect, it } from "vitest";
import {
  buildDesktopSetupGuidance,
  codexOnlyConfigurationScopes,
  codexOnlyRoleSelection,
  type DesktopSetupStatus
} from "../apps/desktop/src/renderer/src/setup-guidance.js";

describe("desktop setup guidance", () => {
  it("turns missing default Agents into install and role-recovery actions", () => {
    const guidance = buildDesktopSetupGuidance(status([
      "codex: missing",
      "claude: missing"
    ]));

    expect(guidance.ready).toBe(false);
    expect(guidance.canConfigureRoles).toBe(true);
    expect(guidance.canUseCodexOnly).toBe(false);
    expect(guidance.canSignInToCodex).toBe(false);
    expect(guidance.issues).toEqual([
      expect.objectContaining({
        kind: "missing-command",
        subject: "codex",
        installCommand: "npm install -g @openai/codex\ncodex --login"
      }),
      expect.objectContaining({
        kind: "missing-command",
        subject: "claude",
        installCommand: "npm install -g @anthropic-ai/claude-code\nclaude"
      })
    ]);
  });

  it("recognizes environment, workspace, capability, and proxy failures", () => {
    const guidance = buildDesktopSetupGuidance(status([
      "workspace permissions: denied (/tmp/project; need read/write/search)",
      "workers.codex.model.env.OPENAI_API_KEY: missing env OPENAI_API_KEY",
      "codex capabilities: incompatible (missing --add-dir)",
      "workers.codex proxy: unreachable (127.0.0.1:7890)"
    ]));

    expect(guidance.issues.map((issue) => issue.kind)).toEqual([
      "workspace-permissions",
      "missing-environment",
      "incompatible-command",
      "proxy"
    ]);
    expect(guidance.issues[1]).toEqual(expect.objectContaining({
      subject: "OPENAI_API_KEY"
    }));
  });

  it("keeps healthy checks out of the workbench", () => {
    expect(buildDesktopSetupGuidance({
      version: 1,
      generatedAt: "2026-07-26T00:00:00.000Z",
      ok: true,
      lines: ["codex: ok", "claude: ok"]
    })).toEqual({
      ready: true,
      issues: [],
      canConfigureRoles: false,
      canUseCodexOnly: false,
      canSignInToCodex: false
    });
  });

  it("turns a signed-out Codex CLI into an in-app sign-in action", () => {
    const guidance = buildDesktopSetupGuidance(status([
      "codex: ok",
      "codex authentication: missing"
    ]));

    expect(guidance.canSignInToCodex).toBe(true);
    expect(guidance.issues).toEqual([
      expect.objectContaining({
        kind: "authentication",
        subject: "codex",
        installCommand: null
      })
    ]);
  });

  it("offers a complete Codex-only role map when Codex is ready and Claude is missing", () => {
    const guidance = buildDesktopSetupGuidance(status([
      "codex: ok",
      "claude: missing"
    ]));
    expect(guidance.canUseCodexOnly).toBe(true);

    expect(codexOnlyRoleSelection([{
      id: "codex",
      model: "gpt-5",
      modelProvider: "openai",
      assignable: true
    }])).toEqual({
      main: { engine: "codex", model: "gpt-5" },
      judge: { engine: "codex", model: "gpt-5" },
      actor: { engine: "codex", model: "gpt-5" },
      critic: { engine: "codex", model: "gpt-5" }
    });
    expect(codexOnlyRoleSelection([{
      id: "codex",
      model: "gpt-5",
      modelProvider: "openai",
      assignable: false
    }])).toBeNull();
    expect(codexOnlyConfigurationScopes(null)).toEqual(["next", "future"]);
    expect(codexOnlyConfigurationScopes("task-1")).toEqual(["task", "next", "future"]);
  });
});

function status(lines: string[]): DesktopSetupStatus {
  return {
    version: 1,
    generatedAt: "2026-07-26T00:00:00.000Z",
    ok: false,
    lines
  };
}
