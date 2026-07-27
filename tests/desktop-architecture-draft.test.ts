import { describe, expect, it } from "vitest";
import { projectArchitectureDraftRequest } from "../apps/desktop/src/renderer/src/architecture-draft.js";

describe("Project architecture analysis request", () => {
  it("requests a source-controlled, evidence-backed LikeC4 model of the Workspace", () => {
    const request = projectArchitectureDraftRequest();

    expect(request).toContain("inspect the current Workspace");
    expect(request).toContain("architecture/system.c4");
    expect(request).toContain("source-controlled");
    expect(request).toContain("entry points");
    expect(request).toContain("packages or modules");
    expect(request).toContain("runtime boundaries");
    expect(request).toContain("storage");
    expect(request).toContain("external dependencies");
    expect(request).toContain("source evidence");
    expect(request).toContain("relationships");
    expect(request).toContain("view index");
    expect(request).toContain("validate");
    expect(request).toContain("LikeC4");
    expect(request).toContain("Do not model Parallel Codex");
  });
});
