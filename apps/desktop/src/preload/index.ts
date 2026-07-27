import { contextBridge, ipcRenderer } from "electron";
import type {
  ArchitectureExecutionTask,
  ArchitectureMemoryHistory,
  ArchitectureModelSnapshot
} from "../shared/architecture.js";
import type { CodexAuthSnapshot } from "../shared/codex-auth.js";

export interface DesktopDaemonRequest {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
}

const api = {
  request: <T>(request: DesktopDaemonRequest): Promise<T> => (
    ipcRenderer.invoke("daemon:request", request) as Promise<T>
  ),
  chooseWorkspace: (locale: "zh-CN" | "en-US"): Promise<string | null> => (
    ipcRenderer.invoke("workspace:choose", locale)
  ),
  createWorkspace: (locale: "zh-CN" | "en-US"): Promise<string | null> => (
    ipcRenderer.invoke("workspace:create", locale)
  ),
  showPath: (path: string): Promise<void> => ipcRenderer.invoke("path:show", path),
  writeClipboard: (text: string): Promise<void> => ipcRenderer.invoke("clipboard:write", text),
  codexAuthStatus: (): Promise<CodexAuthSnapshot> => (
    ipcRenderer.invoke("codex-auth:status") as Promise<CodexAuthSnapshot>
  ),
  startCodexAuth: (): Promise<CodexAuthSnapshot> => (
    ipcRenderer.invoke("codex-auth:start") as Promise<CodexAuthSnapshot>
  ),
  cancelCodexAuth: (): Promise<CodexAuthSnapshot> => (
    ipcRenderer.invoke("codex-auth:cancel") as Promise<CodexAuthSnapshot>
  ),
  openCodexAuthPage: (): Promise<void> => ipcRenderer.invoke("codex-auth:open-page"),
  loadSystemArchitecture: (
    workspace: string,
    refresh = false
  ): Promise<ArchitectureModelSnapshot> => (
    ipcRenderer.invoke("architecture:system", workspace, refresh) as Promise<ArchitectureModelSnapshot>
  ),
  loadSystemArchitectureHistory: (
    workspace: string
  ): Promise<ArchitectureMemoryHistory> => (
    ipcRenderer.invoke("architecture:history", workspace) as Promise<ArchitectureMemoryHistory>
  ),
  loadSystemArchitectureRevision: (
    workspace: string,
    revision: number
  ): Promise<ArchitectureModelSnapshot> => (
    ipcRenderer.invoke(
      "architecture:revision",
      workspace,
      revision
    ) as Promise<ArchitectureModelSnapshot>
  ),
  loadExecutionArchitecture: (
    task: ArchitectureExecutionTask
  ): Promise<ArchitectureModelSnapshot> => (
    ipcRenderer.invoke("architecture:execution", task) as Promise<ArchitectureModelSnapshot>
  ),
  subscribeWorkspace: (workspace: string, listener: (event: unknown) => void): (() => void) => {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value);
    ipcRenderer.on("daemon:event", receive);
    ipcRenderer.send("daemon:subscribe", workspace);
    return () => {
      ipcRenderer.off("daemon:event", receive);
      ipcRenderer.send("daemon:unsubscribe");
    };
  },
  platform: process.platform
};

contextBridge.exposeInMainWorld("parallelCodex", api);

export type ParallelCodexDesktopApi = typeof api;
