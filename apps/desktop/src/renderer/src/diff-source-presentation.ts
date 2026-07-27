import type { DiffSource } from "./types.js";
import { defaultTranslator, localizedToken, type Translator } from "./i18n.js";

export interface DiffEmptyPresentation {
  title: string;
  detail: string;
}

export function diffSourceOptionLabel(
  source: DiffSource,
  t: Translator = defaultTranslator
): string {
  if (source.kind === "workspace") return t("工作区变更");
  return `${localizedToken(t, source.workerRole ?? "worker")} · ${source.label}`;
}

export function diffEmptyPresentation(
  source: DiffSource | null,
  t: Translator = defaultTranslator
): DiffEmptyPresentation {
  if (!source) {
    return {
      title: t("没有可用的变更来源"),
      detail: t("运行 Worker 或刷新后即可加载变更。")
    };
  }
  if (source.kind === "workspace") {
    return {
      title: t("工作区没有变更"),
      detail: t("可选择一次 Worker 执行查看它记录的补丁。")
    };
  }
  return {
    title: t("{label} 没有记录补丁", { label: source.label }),
    detail: t("该 Worker 未在其隔离工作区中产生文件变更。")
  };
}
