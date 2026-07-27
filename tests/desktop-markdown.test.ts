import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  normalizeMarkdownSource,
  renderedWorkerMarkdownSource
} from "../apps/desktop/src/renderer/src/markdown-source.js";

describe("desktop Markdown rendering", () => {
  it("removes terminal formatting without changing Markdown", () => {
    expect(normalizeMarkdownSource("\u001B[32m## Done\u001B[0m\r\n--------\r\n- pass")).toBe(
      "## Done\n\n---\n\n- pass"
    );
  });

  it("renders the final Codex answer while Raw mode retains the complete log", () => {
    const output = [
      "$ codex exec -",
      "user",
      "# Prompt",
      "codex",
      "Working through the task.",
      "diff --git a/a b/a",
      "+temporary evidence",
      "tokens used",
      "12,345",
      "## Final result",
      "",
      "- tests passed",
      "- review approved"
    ].join("\n");

    expect(renderedWorkerMarkdownSource(output)).toBe(
      "## Final result\n\n- tests passed\n- review approved"
    );
    expect(output).toContain("temporary evidence");
  });

  it("removes the launch command from a Markdown-only Worker response", () => {
    expect(renderedWorkerMarkdownSource("$ claude --print\n# Review\n\nApproved")).toBe(
      "# Review\n\nApproved"
    );
  });

  it("uses the shared GFM renderer for chat and rendered Worker output", async () => {
    const rendererRoot = join(process.cwd(), "apps", "desktop", "src", "renderer", "src");
    const [app, markdown, styles] = await Promise.all([
      readFile(join(rendererRoot, "App.tsx"), "utf8"),
      readFile(join(rendererRoot, "MarkdownContent.tsx"), "utf8"),
      readFile(join(rendererRoot, "styles.css"), "utf8")
    ]);

    expect(markdown).toContain("<ReactMarkdown");
    expect(markdown).toContain("remarkPlugins={[remarkGfm]}");
    expect(app).toContain('<MarkdownContent className="message-body"');
    expect(app).toContain('<MarkdownContent className="worker-log-markdown"');
    expect(app).toContain('outputMode === "rendered"');
    expect(app).toContain('className="worker-turn-group"');
    expect(app).toContain("const visibleBottom = listBounds.bottom - 8");
    expect(app).toContain("const observer = new ResizeObserver");
    expect(app).toContain("[ensureSelectedWorkerVisible, task?.details.task.id]");
    expect(app).toContain('aria-label={t("跳转到最新输出")}');
    expect(styles).toContain(".worker-list { min-width: 0; min-height: 0; overflow-y: auto; padding-bottom: 8px;");
    expect(styles).toContain(".worker-log-markdown p { white-space: pre-wrap; }");
    expect(styles).toContain("@container worker-log-pane");
  });
});
