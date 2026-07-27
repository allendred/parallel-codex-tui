import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  adjacentWorkerLogSearchIndex,
  findWorkerLogSearchMatches
} from "../apps/desktop/src/renderer/src/worker-log-search.js";

describe("desktop Worker log search", () => {
  it("finds case-insensitive English and Chinese matches", () => {
    expect(findWorkerLogSearchMatches(
      "Tests passed\n测试通过\nTESTS failed",
      "tests"
    )).toEqual({
      matches: [
        { start: 0, end: 5 },
        { start: 18, end: 23 }
      ],
      truncated: false
    });
    expect(findWorkerLogSearchMatches("开始测试，测试完成", "测试").matches).toEqual([
      { start: 2, end: 4 },
      { start: 5, end: 7 }
    ]);
    expect(findWorkerLogSearchMatches("a+b A+B 😀", "a+b").matches).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 }
    ]);
  });

  it("ignores blank queries and reports capped result sets", () => {
    expect(findWorkerLogSearchMatches("anything", "  ")).toEqual({
      matches: [],
      truncated: false
    });
    expect(findWorkerLogSearchMatches("x x x", "x", 2)).toEqual({
      matches: [
        { start: 0, end: 1 },
        { start: 2, end: 3 }
      ],
      truncated: true
    });
  });

  it("wraps previous and next navigation", () => {
    expect(adjacentWorkerLogSearchIndex(0, 3, -1)).toBe(2);
    expect(adjacentWorkerLogSearchIndex(2, 3, 1)).toBe(0);
    expect(adjacentWorkerLogSearchIndex(0, 0, 1)).toBe(0);
  });

  it("wires a scoped search bar and custom highlights into the Worker panel", async () => {
    const root = join(process.cwd(), "apps", "desktop", "src", "renderer", "src");
    const [app, styles] = await Promise.all([
      readFile(join(root, "App.tsx"), "utf8"),
      readFile(join(root, "styles.css"), "utf8")
    ]);

    expect(app).toContain('className="worker-log-searchbar"');
    expect(app).toContain('placeholder={t("搜索当前已加载输出")}');
    expect(app).toContain("findWorkerLogSearchMatches");
    expect(app).toContain("findWorkerLogSearchMatches(text, query, 1)");
    expect(app).toContain('&& outputMode === "rendered"');
    expect(app).toContain("scrollWorkerLogRangeIntoView(range, scroller)");
    expect(app).toContain("matchBounds.top");
    expect(app).toContain("worker-log-search-current");
    expect(app).toContain('event.key.toLowerCase() !== "f"');
    expect(styles).toContain("::highlight(worker-log-search)");
    expect(styles).toContain("::highlight(worker-log-search-current)");
  });
});
