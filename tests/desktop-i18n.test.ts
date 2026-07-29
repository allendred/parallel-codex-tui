import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  createTranslator,
  loadLocale,
  localizedToken,
  nextLocale,
  normalizeLocale,
  saveLocale,
  translate
} from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop i18n", () => {
  it("preserves Chinese as the default and normalizes supported locale aliases", () => {
    expect(DEFAULT_LOCALE).toBe("zh-CN");
    expect(normalizeLocale(null)).toBe("zh-CN");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("en")).toBe("en-US");
    expect(normalizeLocale("en-US")).toBe("en-US");
    expect(normalizeLocale("fr-FR")).toBe("zh-CN");
  });

  it("loads, saves, and toggles the global desktop locale", () => {
    const storage = memoryStorage();
    expect(loadLocale(storage)).toBe("zh-CN");

    saveLocale(storage, "en-US");

    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(loadLocale(storage)).toBe("en-US");
    expect(nextLocale("en-US")).toBe("zh-CN");
    expect(nextLocale("zh-CN")).toBe("en-US");
  });

  it("translates typed messages and interpolates values", () => {
    expect(translate("zh-CN", "显示 {visible}/{total} 个任务", { visible: 3, total: 5 }))
      .toBe("显示 3/5 个任务");
    expect(translate("en-US", "显示 {visible}/{total} 个任务", { visible: 3, total: 5 }))
      .toBe("Showing 3 of 5 tasks");
    expect(createTranslator("en-US")("打开工作区")).toBe("Open workspace");
    expect(createTranslator("en-US")("打开或创建工程")).toBe("Open or create project");
    expect(createTranslator("en-US")("新建工程")).toBe("New project");
    expect(createTranslator("en-US")("打开已有工程")).toBe("Open existing project");
    expect(createTranslator("en-US")("加载更早")).toBe("Load earlier");
    expect(createTranslator("en-US")("较早输出未载入")).toBe("Earlier output is not loaded");
    expect(createTranslator("en-US")("搜索 Worker 输出")).toBe("Search Worker output");
    expect(createTranslator("en-US")("在更早输出中继续查找")).toBe("Search earlier output");
    expect(createTranslator("en-US")("下一个匹配")).toBe("Next match");
    expect(createTranslator("en-US")("Agent 尚未准备好")).toBe("Agents need setup");
    expect(createTranslator("en-US")("解释这个工程")).toBe("Explain this project");
    expect(createTranslator("en-US")("仅使用 Codex（推荐）"))
      .toBe("Use Codex only (recommended)");
    expect(createTranslator("en-US")("执行")).toBe("Execution");
    expect(createTranslator("en-US")("记录")).toBe("Activity");
    expect(createTranslator("en-US")("执行详情")).toBe("Execution details");
    expect(createTranslator("en-US")("你的想法或问题")).toBe("Your idea or question");
    expect(createTranslator("en-US")("你想做什么？")).toBe("What would you like to do?");
    expect(createTranslator("en-US")("架构记忆 v{revision}", { revision: 3 }))
      .toBe("Architecture memory v3");
    expect(createTranslator("en-US")("工程已变化")).toBe("Project changed");
    expect(createTranslator("en-US")("正在查看架构记忆 v{revision}", { revision: 2 }))
      .toBe("Viewing architecture memory v2");
    expect(createTranslator("en-US")("1 个工程文件变化待审阅"))
      .toBe("1 project file change needs review");
    expect(createTranslator("en-US")("{count} 个工程文件变化待审阅", { count: 3 }))
      .toBe("3 project file changes need review");
    expect(createTranslator("en-US")("这是已保存的历史快照，使用前请与当前工程核对。"))
      .toBe("This is a saved historical snapshot. Verify it against the current project before use.");
    expect(createTranslator("en-US")("历史版本")).toBe("Historical");
  });

  it("translates Worker continuity and history controls", () => {
    const en = createTranslator("en-US");

    expect(en("显示当前轮次")).toBe("Show current turn");
    expect(en("显示历史执行")).toBe("Show run history");
    expect(en("第 {run}/{total} 次", { run: 2, total: 3 })).toBe("Run 2/3");
    expect(en("{workers} 个 Worker · {runs} 次执行", { workers: 2, runs: 5 }))
      .toBe("2 Workers · 5 runs");
  });

  it("shares localized role and lifecycle labels", () => {
    const en = createTranslator("en-US");
    expect(localizedToken(en, "main")).toBe("Main");
    expect(localizedToken(en, "ready_for_pair")).toBe("Waiting for pair");
    expect(localizedToken(en, "unknown_state")).toBe("unknown state");
  });
});

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }
  };
}
