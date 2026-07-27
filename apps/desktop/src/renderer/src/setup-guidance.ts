import type {
  DesktopSetupStatus,
  RoleConfigurationScope,
  RoleExecutionSelection,
  RoleProviderOption
} from "./types.js";

export type DesktopSetupIssueKind =
  | "workspace-permissions"
  | "missing-command"
  | "authentication"
  | "missing-environment"
  | "incompatible-command"
  | "proxy"
  | "other";

export interface DesktopSetupIssue {
  id: string;
  kind: DesktopSetupIssueKind;
  subject: string;
  detail: string;
  installCommand: string | null;
}

export interface DesktopSetupGuidance {
  ready: boolean;
  issues: DesktopSetupIssue[];
  canConfigureRoles: boolean;
  canUseCodexOnly: boolean;
  canSignInToCodex: boolean;
}

export type { DesktopSetupStatus };

export function buildDesktopSetupGuidance(
  status: DesktopSetupStatus | null
): DesktopSetupGuidance {
  if (!status || status.ok) {
    return {
      ready: status?.ok ?? false,
      issues: [],
      canConfigureRoles: false,
      canUseCodexOnly: false,
      canSignInToCodex: false
    };
  }

  const issues = status.lines.flatMap((line, index) => {
    const issue = setupIssue(line, index);
    return issue ? [issue] : [];
  });
  const missingCommands = new Set(
    issues
      .filter((issue) => issue.kind === "missing-command")
      .map((issue) => issue.subject.toLowerCase())
  );
  return {
    ready: false,
    issues,
    canConfigureRoles: missingCommands.has("claude"),
    canUseCodexOnly: missingCommands.has("claude") && !missingCommands.has("codex"),
    canSignInToCodex: issues.some((issue) => (
      issue.kind === "authentication" && issue.subject.toLowerCase() === "codex"
    ))
  };
}

export function codexOnlyRoleSelection(
  providers: RoleProviderOption[]
): RoleExecutionSelection | null {
  const codex = providers.find((provider) => provider.id === "codex" && provider.assignable);
  if (!codex) return null;
  const target = { engine: codex.id, model: codex.model };
  return {
    main: { ...target },
    judge: { ...target },
    actor: { ...target },
    critic: { ...target }
  };
}

export function codexOnlyConfigurationScopes(
  activeTaskId: string | null
): RoleConfigurationScope[] {
  return activeTaskId ? ["task", "next", "future"] : ["next", "future"];
}

function setupIssue(line: string, index: number): DesktopSetupIssue | null {
  if (/^workspace permissions: denied\b/i.test(line)) {
    return issue(index, "workspace-permissions", "workspace", line);
  }

  if (/^codex authentication: missing\b/i.test(line)) {
    return issue(index, "authentication", "codex", line);
  }

  const missingCommand = line.match(/^([^:]+): missing$/i);
  if (missingCommand) {
    const command = missingCommand[1]?.trim() || "Agent";
    return issue(
      index,
      "missing-command",
      command,
      line,
      installCommandFor(command)
    );
  }

  const missingEnvironment = line.match(/: missing env ([A-Za-z_][A-Za-z0-9_]*)$/i);
  if (missingEnvironment) {
    return issue(
      index,
      "missing-environment",
      missingEnvironment[1] ?? "environment",
      line
    );
  }

  const incompatibleCommand = line.match(/^([^:]+) capabilities: incompatible\b/i);
  if (incompatibleCommand) {
    return issue(
      index,
      "incompatible-command",
      incompatibleCommand[1]?.trim() || "Agent",
      line
    );
  }

  if (/\bproxy: (?:unreachable|invalid)\b/i.test(line)) {
    return issue(index, "proxy", "proxy", line);
  }

  if (/(?:^|: )(?:warning\b|invalid\b|denied\b|failed\b)/i.test(line)) {
    return issue(index, "other", "runtime", line);
  }
  return null;
}

function issue(
  index: number,
  kind: DesktopSetupIssueKind,
  subject: string,
  detail: string,
  installCommand: string | null = null
): DesktopSetupIssue {
  return {
    id: `${kind}:${subject}:${index}`,
    kind,
    subject,
    detail,
    installCommand
  };
}

function installCommandFor(command: string): string | null {
  if (command.toLowerCase() === "codex") {
    return "npm install -g @openai/codex\ncodex --login";
  }
  if (command.toLowerCase() === "claude") {
    return "npm install -g @anthropic-ai/claude-code\nclaude";
  }
  return null;
}
