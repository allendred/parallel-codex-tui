import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CodexAuthManager,
  parseCodexDeviceAuthOutput,
  stripTerminalControl
} from "../apps/desktop/src/main/codex-auth.js";

describe("desktop Codex authentication", () => {
  it("extracts only the official device URL and one-time code from styled CLI output", () => {
    const output = [
      "\u001b[94mhttps://auth.openai.com/codex/device\u001b[0m",
      "Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m",
      "\u001b[94mRLTP-QWQ51\u001b[0m"
    ].join("\n");

    expect(parseCodexDeviceAuthOutput(output)).toEqual({
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "RLTP-QWQ51",
      expiresInMinutes: 15
    });
    expect(stripTerminalControl(output)).not.toContain("\u001b");
  });

  it("refuses codes that are not paired with the official OpenAI device page", () => {
    expect(parseCodexDeviceAuthOutput(
      "Open https://example.com/device and enter ABCD-EFGH"
    )).toBeNull();
  });

  it("runs the complete non-interactive device flow without requiring a terminal", async () => {
    const root = await mkdtemp(join(tmpdir(), "pct-codex-auth-"));
    const command = join(root, "codex");
    const marker = join(root, "signed-in");
    await writeFile(command, [
      "#!/bin/sh",
      "if [ \"$1\" = \"login\" ] && [ \"$2\" = \"status\" ]; then",
      "  if [ -f \"$PCT_TEST_AUTH_MARKER\" ]; then",
      "    echo \"Logged in using ChatGPT\"",
      "    exit 0",
      "  fi",
      "  echo \"Not logged in\" >&2",
      "  exit 1",
      "fi",
      "echo \"https://auth.openai.com/codex/device\"",
      "echo \"expires in 15 minutes\"",
      "echo \"ABCD-EFGH\"",
      "sleep 0.1",
      "touch \"$PCT_TEST_AUTH_MARKER\"",
      ""
    ].join("\n"));
    await chmod(command, 0o755);
    const manager = new CodexAuthManager({
      command,
      env: { PCT_TEST_AUTH_MARKER: marker },
      instructionsTimeoutMs: 2000
    });

    expect(await manager.status()).toEqual(expect.objectContaining({
      state: "signed-out"
    }));
    expect(await manager.start()).toEqual(expect.objectContaining({
      state: "waiting",
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EFGH"
    }));
    expect(await waitForSignedIn(manager)).toEqual(expect.objectContaining({
      state: "signed-in",
      method: "ChatGPT"
    }));
  });
});

async function waitForSignedIn(manager: CodexAuthManager) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const status = await manager.status();
    if (status.state === "signed-in") {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for Codex device authentication");
}
