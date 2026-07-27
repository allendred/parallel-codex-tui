import type { RuntimePreflightResult } from "./doctor.js";

export interface StartupPreflightMessage {
  from: "system";
  text: string;
}

export function startupPreflightMessages(
  preflight: RuntimePreflightResult
): StartupPreflightMessage[] {
  if (preflight.ok) {
    return [];
  }
  const issues = preflight.lines.filter(isStartupPreflightIssue);
  if (issues.length === 0) {
    return [];
  }

  const visibleIssues = issues.slice(0, 4).map(formatStartupPreflightIssue);
  const remaining = issues.length - visibleIssues.length;
  const actions = startupPreflightActions(issues);
  return [{
    from: "system",
    text: [
      "## Setup needed",
      "",
      "Agents are not ready yet:",
      ...visibleIssues.map((issue) => `- ${issue}`),
      ...(remaining > 0 ? [`- ${remaining} more ${remaining === 1 ? "issue" : "issues"}; see Doctor for details`] : []),
      "",
      "Next steps:",
      ...actions.map((action) => `- ${action}`),
      "- Run `parallel-codex-tui --doctor` to verify the setup."
    ].join("\n")
  }];
}

function isStartupPreflightIssue(line: string): boolean {
  return /(?:^|: )(?:warning\b|missing\b|incompatible\b|unreachable\b|invalid\b|denied\b|failed\b)/i.test(line);
}

function formatStartupPreflightIssue(line: string): string {
  if (line.startsWith("workspace permissions: denied")) {
    return `Workspace is not writable (${parenthesizedDetail(line)})`;
  }
  if (/^codex: missing\b/i.test(line)) {
    return "Codex CLI was not found";
  }
  if (/^claude: missing\b/i.test(line)) {
    return "Claude CLI was not found";
  }
  const incompatible = line.match(/^([^:]+) capabilities: incompatible\b(?:\s*\((.*)\))?/i);
  if (incompatible) {
    const name = incompatible[1]?.trim() || "Agent";
    const detail = incompatible[2]?.trim();
    return `${name} CLI is incompatible${detail ? ` (${detail})` : ""}`;
  }
  if (/\bproxy: unreachable\b/i.test(line)) {
    return `Configured proxy is unreachable (${parenthesizedDetail(line)})`;
  }
  const missingEnvironment = line.match(/^([^:]+): missing env ([A-Za-z_][A-Za-z0-9_]*)$/i);
  if (missingEnvironment) {
    return `Environment variable ${missingEnvironment[2]} is not set for ${missingEnvironment[1]}`;
  }
  return line;
}

function startupPreflightActions(issues: string[]): string[] {
  const actions: string[] = [];
  if (issues.some((line) => /^codex: missing\b/i.test(line))) {
    actions.push("Install and sign in to the Codex CLI.");
  }
  if (issues.some((line) => /^claude: missing\b/i.test(line))) {
    actions.push(
      "Either install and sign in to Claude Code, or open role settings with `Ctrl+E` and move Claude roles to an installed Provider."
    );
  }
  if (issues.some((line) => /^workspace permissions: denied\b/i.test(line))) {
    actions.push("Choose a project folder your user account can read and write.");
  }
  if (issues.some((line) => /\bproxy: unreachable\b/i.test(line))) {
    actions.push("Start the configured proxy or remove the stale proxy setting.");
  }
  if (issues.some((line) => /: missing env [A-Za-z_][A-Za-z0-9_]*$/i.test(line))) {
    actions.push("Set the required environment variable, then restart Parallel Codex.");
  }
  if (issues.some((line) => /capabilities: incompatible\b/i.test(line))) {
    actions.push("Update the affected CLI or adjust its Provider capability profile.");
  }
  return [...new Set(actions)];
}

function parenthesizedDetail(line: string): string {
  return line.match(/\((.*)\)$/)?.[1]?.trim() || line;
}
