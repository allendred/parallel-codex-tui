import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const desktopRoot = new URL("../apps/desktop/src/", import.meta.url);

async function desktopSource(file: string): Promise<string> {
  return readFile(new URL(file, desktopRoot), "utf8").catch(() => "");
}

describe("desktop workspace dialog localization", () => {
  it("defines Chinese default and English workspace picker labels", async () => {
    const source = await desktopSource("main/workspace-dialog.ts");

    expect(source).toContain('title: "打开工程工作区"');
    expect(source).toContain('buttonLabel: "打开工作区"');
    expect(source).toContain('title: "Open project workspace"');
    expect(source).toContain('buttonLabel: "Open Workspace"');
    expect(source).toContain('title: "新建工程工作区"');
    expect(source).toContain('buttonLabel: "创建工程"');
    expect(source).toContain('nameFieldLabel: "工程文件夹名称"');
    expect(source).toContain('title: "Create project workspace"');
    expect(source).toContain('buttonLabel: "Create Project"');
    expect(source).toContain('nameFieldLabel: "Project folder name"');
  });

  it("passes the active renderer locale through preload to the main process", async () => {
    const [app, preload, main] = await Promise.all([
      desktopSource("renderer/src/App.tsx"),
      desktopSource("preload/index.ts"),
      desktopSource("main/index.ts")
    ]);

    expect(app).toContain("const { locale, t } = useI18n();");
    expect(app).toContain("window.parallelCodex.chooseWorkspace(locale)");
    expect(app).toContain("window.parallelCodex.createWorkspace(locale)");
    expect(preload).toContain('chooseWorkspace: (locale: "zh-CN" | "en-US")');
    expect(preload).toContain('createWorkspace: (locale: "zh-CN" | "en-US")');
    expect(main).toContain("workspaceDialogLabels(locale)");
    expect(main).toContain("workspaceCreateDialogLabels(locale)");
    expect(main).toContain('ipcMain.handle("workspace:create"');
    expect(main).toContain("await mkdir(workspacePath, { recursive: true })");
  });
});
