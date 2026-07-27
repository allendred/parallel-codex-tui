import { TUI_THEME_NAMES } from "./tui/theme.js";

export function buildCliHelpText(themeNames: readonly string[] = TUI_THEME_NAMES): string {
  return `Usage: parallel-codex-tui [options]

Quick start:
  parallel-codex-tui
  parallel-codex-tui --workspace ./my-project
  parallel-codex-tui --doctor

First launch creates the local config and lets you open or create a project.

Common options:
  -w, --workspace <path>  Project workspace for worker sessions and edits
  -t, --task <id>         Open an existing task session
      --theme <name>      Temporarily use a TUI theme: ${themeNames.join(", ")}
      --themes            List built-in TUI theme palettes; combine with --theme to filter
  -v, --version           Print the current version
  -h, --help              Print this help message

Setup and support:
      --init              Write .parallel-codex/config.toml if missing
      --doctor            Check config, agent commands, and theme palette preview
      --probe-agents      With --doctor, run fresh + resume probes (uses model quota)
      --probe-router      With --doctor, run one live Codex Router request
      --diagnostics [dir] Export a sanitized support bundle; defaults inside the workspace

Automation and recovery:
      --runs              List persisted Supervisor runs without opening the TUI
      --submit <request>  Submit a detached request; use - to read piped stdin
      --idempotency-key <key>  Reuse one submitted run for the same automation key
      --wait              Wait after submit, retry, or resume; Ctrl+C never cancels the run
      --cancel-run [id]   Cancel a run by id, or the latest active run when omitted
      --wait-run [id]     Wait for a run by id, or the latest unfinished run
      --watch-run [id]    Follow run events and Worker output without taking control
      --pause-feature <id>   Pause an active Feature in --task
      --cancel-feature <id>  Cancel an active Feature in --task
      --resume-feature <id>  Resume a paused Feature in --task as a detached run
      --retry-task           Retry the latest failed/cancelled turn in --task
      --wait-timeout <s>  Bound waiting or watching; never cancels the run
      --json              Emit machine-readable output; watch mode uses JSON Lines

Advanced:
      --app-root <path>   App root for configuration lookup

Options with values also accept --name=value and -x=value forms.`;
}

export const helpText = buildCliHelpText();
