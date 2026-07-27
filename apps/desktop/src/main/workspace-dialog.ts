export function workspaceDialogLabels(locale: unknown): {
  title: string;
  buttonLabel: string;
} {
  if (typeof locale === "string" && locale.toLowerCase().startsWith("en")) {
    return {
      title: "Open project workspace",
      buttonLabel: "Open Workspace"
    };
  }
  return {
    title: "打开工程工作区",
    buttonLabel: "打开工作区"
  };
}

export function workspaceCreateDialogLabels(locale: unknown): {
  title: string;
  buttonLabel: string;
  nameFieldLabel: string;
  defaultName: string;
} {
  if (typeof locale === "string" && locale.toLowerCase().startsWith("en")) {
    return {
      title: "Create project workspace",
      buttonLabel: "Create Project",
      nameFieldLabel: "Project folder name",
      defaultName: "untitled-project"
    };
  }
  return {
    title: "新建工程工作区",
    buttonLabel: "创建工程",
    nameFieldLabel: "工程文件夹名称",
    defaultName: "未命名工程"
  };
}
