import { describe, expect, it } from "vitest";
import {
  diffEmptyPresentation,
  diffSourceOptionLabel
} from "../apps/desktop/src/renderer/src/diff-source-presentation.js";
import type { DiffSource } from "../apps/desktop/src/renderer/src/types.js";
import { createTranslator } from "../apps/desktop/src/renderer/src/i18n.js";

describe("desktop Diff source presentation", () => {
  it("does not repeat Workspace in the source label", () => {
    expect(diffSourceOptionLabel(source({
      id: "workspace",
      kind: "workspace",
      label: "Workspace changes"
    }))).toBe("工作区变更");
  });

  it("identifies a Worker source by its actual role", () => {
    expect(diffSourceOptionLabel(source({
      id: "worker:actor-1",
      kind: "worker",
      label: "Input reliability",
      workerRole: "actor"
    }))).toBe("实现者 · Input reliability");
  });

  it("uses a useful clean Workspace empty state", () => {
    expect(diffEmptyPresentation(source({
      id: "workspace",
      kind: "workspace",
      label: "Workspace changes"
    }))).toEqual({
      title: "工作区没有变更",
      detail: "可选择一次 Worker 执行查看它记录的补丁。"
    });
  });

  it("explains an empty Worker patch separately", () => {
    expect(diffEmptyPresentation(source({
      id: "worker:critic-1",
      kind: "worker",
      label: "Review",
      workerRole: "critic"
    }))).toEqual({
      title: "Review 没有记录补丁",
      detail: "该 Worker 未在其隔离工作区中产生文件变更。"
    });
  });

  it("localizes generated Diff labels without translating Worker titles", () => {
    const en = createTranslator("en-US");
    const worker = source({
      id: "worker:actor-1",
      kind: "worker",
      label: "Input reliability",
      workerRole: "actor"
    });

    expect(diffSourceOptionLabel(worker, en)).toBe("Actor · Input reliability");
    expect(diffEmptyPresentation(null, en)).toEqual({
      title: "No change sources available",
      detail: "Run a Worker or refresh to load changes."
    });
    expect(diffEmptyPresentation(worker, en)).toEqual({
      title: "Input reliability did not record a patch",
      detail: "This Worker did not produce file changes in its isolated workspace."
    });
  });
});

function source(input: Partial<DiffSource> & Pick<DiffSource, "id" | "kind" | "label">): DiffSource {
  return {
    text: "",
    truncated: false,
    ...input
  };
}
