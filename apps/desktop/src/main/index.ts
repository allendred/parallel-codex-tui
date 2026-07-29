import { closeSync, openSync } from "node:fs";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { app, BrowserWindow, clipboard, dialog, ipcMain, screen, shell } from "electron";
import {
  normalizeArchitectureRevision,
  normalizeArchitectureProvenance,
  normalizeArchitectureWorkspace,
  normalizeExecutionArchitectureTask,
  resolveArchitectureWorkspaceSource
} from "./architecture-ipc.js";
import { ArchitectureService } from "./architecture-service.js";
import { withBundledCodexOnPath } from "./bundled-codex.js";
import { CodexAuthManager } from "./codex-auth.js";
import { daemonArtifactBuildId, daemonBuildMatches } from "./daemon-build.js";
import { fitWindowToWorkArea } from "./window-geometry.js";
import {
  workspaceCreateDialogLabels,
  workspaceDialogLabels
} from "./workspace-dialog.js";
import { CODEX_DEVICE_AUTH_URL } from "../shared/codex-auth.js";

interface DaemonConnection {
  version: 1;
  type?: "ready";
  pid: number;
  instanceId: string;
  url: string;
  token: string;
  appRoot: string;
  buildId: string;
}

interface DaemonRequest {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
}

let mainWindow: BrowserWindow | null = null;
let daemon: DaemonConnection | null = null;
let daemonStartup: Promise<DaemonConnection> | null = null;
const streamControllers = new Map<number, AbortController>();
const architectureService = new ArchitectureService();
let codexAuthManager: CodexAuthManager | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!app.isReady()) return;
    if (!mainWindow) {
      createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    daemon = await connectOrLaunchDaemon();
    installIpc();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  }).catch((error) => {
    dialog.showErrorBox(
      "Parallel Codex failed to start",
      error instanceof Error ? error.stack ?? error.message : String(error)
    );
    app.quit();
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  for (const controller of streamControllers.values()) {
    controller.abort();
  }
  streamControllers.clear();
  codexAuthManager?.cancel();
});

function createWindow(): void {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const geometry = fitWindowToWorkArea(display.workArea);
  mainWindow = new BrowserWindow({
    ...geometry,
    backgroundColor: "#101213",
    title: "Parallel Codex",
    show: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  if (!app.isPackaged) {
    mainWindow.webContents.on("console-message", (details) => {
      process.stderr.write(`[renderer:${details.level}] ${details.message}\n`);
    });
    mainWindow.webContents.on("preload-error", (_event, preloadPath, error) => {
      process.stderr.write(`[preload] ${preloadPath}: ${error.stack ?? error.message}\n`);
    });
    mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
      process.stderr.write(`[renderer:load] ${code} ${description} ${url}\n`);
    });
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL() ?? "";
    if (currentUrl && url !== currentUrl) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

function installIpc(): void {
  ipcMain.handle("daemon:request", async (_event, request: DaemonRequest) => {
    if (!request.path.startsWith("/api/v1/")) {
      throw new Error("Only versioned daemon API paths are allowed");
    }
    return daemonRequest(request);
  });
  ipcMain.handle("workspace:choose", async (_event, locale: unknown) => {
    const labels = workspaceDialogLabels(locale);
    const options = {
      ...labels,
      properties: ["openDirectory"] as Array<"openDirectory">
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("workspace:create", async (_event, locale: unknown) => {
    const labels = workspaceCreateDialogLabels(locale);
    const options = {
      title: labels.title,
      buttonLabel: labels.buttonLabel,
      nameFieldLabel: labels.nameFieldLabel,
      defaultPath: join(app.getPath("documents"), labels.defaultName),
      properties: [
        "createDirectory",
        "showOverwriteConfirmation"
      ] as Array<"createDirectory" | "showOverwriteConfirmation">
    };
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return null;
    }
    const workspacePath = resolve(result.filePath);
    await mkdir(workspacePath, { recursive: true });
    return workspacePath;
  });
  ipcMain.handle("path:show", async (_event, path: string) => {
    shell.showItemInFolder(path);
  });
  ipcMain.handle(
    "path:open-workspace",
    async (_event, workspace: unknown, sourcePath: unknown) => {
      const path = resolveArchitectureWorkspaceSource(workspace, sourcePath);
      const metadata = await stat(path);
      if (!metadata.isFile() && !metadata.isDirectory()) {
        throw new Error("Architecture source is not a file or directory");
      }
      const error = await shell.openPath(path);
      if (error) throw new Error(error);
    }
  );
  ipcMain.handle("clipboard:write", async (_event, text: unknown) => {
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 1024 * 1024) {
      throw new Error("Clipboard text must be a string no larger than 1 MiB");
    }
    clipboard.writeText(text);
  });
  ipcMain.handle("codex-auth:status", async () => codexAuthentication().status());
  ipcMain.handle("codex-auth:start", async () => {
    const result = await codexAuthentication().start();
    if (result.state === "waiting") {
      void shell.openExternal(CODEX_DEVICE_AUTH_URL);
    }
    return result;
  });
  ipcMain.handle("codex-auth:cancel", async () => codexAuthentication().cancel());
  ipcMain.handle("codex-auth:open-page", async () => {
    await shell.openExternal(CODEX_DEVICE_AUTH_URL);
  });
  ipcMain.handle(
    "architecture:system",
    async (
      _event,
      workspace: unknown,
      refresh: unknown,
      provenance: unknown
    ) => architectureService.loadSystem(
      normalizeArchitectureWorkspace(workspace),
      refresh === true,
      normalizeArchitectureProvenance(provenance)
    )
  );
  ipcMain.handle("architecture:history", async (_event, workspace: unknown) => (
    architectureService.loadSystemHistory(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle(
    "architecture:revision",
    async (_event, workspace: unknown, revision: unknown) => (
      architectureService.loadSystemRevision(
        normalizeArchitectureWorkspace(workspace),
        normalizeArchitectureRevision(revision)
      )
    )
  );
  ipcMain.handle("architecture:update-state", async (_event, workspace: unknown) => (
    architectureService.loadSystemUpdate(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle("architecture:update-begin", async (_event, workspace: unknown) => (
    architectureService.beginSystemUpdate(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle(
    "architecture:update-finalize",
    async (_event, workspace: unknown, provenance: unknown) => (
      architectureService.finalizeSystemUpdate(
        normalizeArchitectureWorkspace(workspace),
        normalizeArchitectureProvenance(provenance)
      )
    )
  );
  ipcMain.handle("architecture:update-apply", async (_event, workspace: unknown) => (
    architectureService.applySystemUpdate(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle("architecture:update-discard", async (_event, workspace: unknown) => (
    architectureService.discardSystemUpdate(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle("architecture:update-rollback", async (_event, workspace: unknown) => (
    architectureService.rollbackSystemUpdate(normalizeArchitectureWorkspace(workspace))
  ));
  ipcMain.handle("architecture:execution", async (_event, task: unknown) => (
    architectureService.loadExecution(normalizeExecutionArchitectureTask(task))
  ));
  ipcMain.on("daemon:subscribe", (event, workspace: string) => {
    startEventStream(event.sender.id, workspace, (value) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("daemon:event", value);
      }
    });
  });
  ipcMain.on("daemon:unsubscribe", (event) => {
    streamControllers.get(event.sender.id)?.abort();
    streamControllers.delete(event.sender.id);
  });
}

async function daemonRequest(request: DaemonRequest): Promise<unknown> {
  return daemonRequestAttempt(request, true);
}

async function daemonRequestAttempt(request: DaemonRequest, retry: boolean): Promise<unknown> {
  const connection = daemon ?? await connectOrLaunchDaemon();
  let response: Response;
  try {
    response = await fetch(`${connection.url}${request.path}`, {
      method: request.method ?? "GET",
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" })
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) })
    });
  } catch (error) {
    if (retry) {
      invalidateDaemon(connection);
      return daemonRequestAttempt(request, false);
    }
    throw error;
  }
  if (response.status === 401 && retry) {
    invalidateDaemon(connection);
    return daemonRequestAttempt(request, false);
  }
  const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) {
    throw new Error(body?.error?.message ?? `Daemon request failed (${response.status})`);
  }
  return body;
}

function startEventStream(
  webContentsId: number,
  workspace: string,
  send: (event: unknown) => void
): void {
  streamControllers.get(webContentsId)?.abort();
  const controller = new AbortController();
  streamControllers.set(webContentsId, controller);
  void followEventStream(workspace, controller.signal, send).finally(() => {
    if (streamControllers.get(webContentsId) === controller) {
      streamControllers.delete(webContentsId);
    }
  });
}

async function followEventStream(
  workspace: string,
  signal: AbortSignal,
  send: (event: unknown) => void
): Promise<void> {
  let retryMs = 500;
  while (!signal.aborted) {
    let connection: DaemonConnection | null = null;
    const streamController = new AbortController();
    let connectionLost = false;
    const abortStream = () => streamController.abort();
    signal.addEventListener("abort", abortStream, { once: true });
    let healthCheckRunning = false;
    const healthCheck = setInterval(() => {
      if (healthCheckRunning || signal.aborted || streamController.signal.aborted || !connection) {
        return;
      }
      healthCheckRunning = true;
      void daemonIsHealthy(connection).then((healthy) => {
        if (!healthy && connection && !signal.aborted) {
          connectionLost = true;
          invalidateDaemon(connection);
          streamController.abort();
        }
      }).finally(() => {
        healthCheckRunning = false;
      });
    }, 3000);
    healthCheck.unref();
    try {
      connection = daemon ?? await connectOrLaunchDaemon();
      const response = await fetch(
        `${connection.url}/api/v1/events?workspace=${encodeURIComponent(workspace)}`,
        {
          headers: { Authorization: `Bearer ${connection.token}` },
          signal: streamController.signal
        }
      );
      if (!response.ok || !response.body) {
        throw new Error(`Event stream failed (${response.status})`);
      }
      retryMs = 500;
      await consumeEventStream(response.body, signal, send);
      if (!signal.aborted) {
        connectionLost = true;
        invalidateDaemon(connection);
        throw new Error("Daemon event stream closed");
      }
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      if (connection && (connectionLost || !(await daemonIsHealthy(connection)))) {
        connectionLost = true;
        invalidateDaemon(connection);
      }
      send({
        version: 1,
        type: "error",
        payload: {
          message: connectionLost
            ? "Local daemon disconnected; reconnecting..."
            : error instanceof Error ? error.message : String(error)
        }
      });
      await delay(retryMs, signal);
      retryMs = Math.min(5000, retryMs * 2);
    } finally {
      clearInterval(healthCheck);
      signal.removeEventListener("abort", abortStream);
      streamController.abort();
    }
  }
}

async function consumeEventStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  send: (event: unknown) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        return;
      }
      pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = pending.indexOf("\n\n");
      while (boundary >= 0) {
        const block = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const data = block.split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) {
          send(JSON.parse(data));
        }
        boundary = pending.indexOf("\n\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function connectOrLaunchDaemon(): Promise<DaemonConnection> {
  if (daemon) {
    return daemon;
  }
  if (daemonStartup) {
    return daemonStartup;
  }
  daemonStartup = (async () => {
    const buildId = currentDaemonBuildId();
    const existing = await readDaemonState();
    if (existing && existing.appRoot === desiredAppRoot()) {
      const healthy = await daemonIsHealthy(existing);
      if (healthy && daemonBuildMatches(existing.buildId, buildId)) {
        daemon = existing;
        return existing;
      }
      if (healthy) {
        stopStaleDaemon(existing);
      }
    }
    const launched = await launchDaemon(buildId);
    daemon = launched;
    await writeDaemonState(launched);
    return launched;
  })().finally(() => {
    daemonStartup = null;
  });
  return daemonStartup;
}

async function launchDaemon(buildId: string): Promise<DaemonConnection> {
  const entry = daemonEntryPath();
  const appRoot = desiredAppRoot();
  const logsDir = join(app.getPath("userData"), "logs");
  await mkdir(logsDir, { recursive: true });
  const stderrFd = openSync(join(logsDir, "daemon.log"), "a", 0o600);
  const configuredNode = process.env.PCT_NODE?.trim();
  const useElectronNode = app.isPackaged && !configuredNode;
  const packagedNodePath = app.isPackaged
    ? join(process.resourcesPath, "native", "node_modules")
    : null;
  const packagedConfigTemplatePath = app.isPackaged
    ? join(process.resourcesPath, "config.example.toml")
    : null;
  const agentEnvironment = desktopAgentEnvironment();
  const child = spawn(configuredNode || (useElectronNode ? process.execPath : "node"), [
    entry,
    "--app-root",
    appRoot,
    "--port",
    "0"
  ], {
    cwd: appRoot,
    detached: true,
    env: {
      ...agentEnvironment,
      ...(useElectronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      ...(packagedNodePath ? {
        NODE_PATH: [packagedNodePath, agentEnvironment.NODE_PATH].filter(Boolean).join(delimiter)
      } : {}),
      ...(packagedConfigTemplatePath ? {
        PCT_CONFIG_TEMPLATE_PATH: packagedConfigTemplatePath
      } : {})
    },
    stdio: ["ignore", "pipe", stderrFd]
  });
  try {
    const ready = await readDaemonReadyLine(child, appRoot, buildId);
    child.stdout?.destroy();
    child.unref();
    closeSync(stderrFd);
    return ready;
  } catch (error) {
    child.kill("SIGTERM");
    closeSync(stderrFd);
    throw error;
  }
}

function codexAuthentication(): CodexAuthManager {
  codexAuthManager ??= new CodexAuthManager({
    env: desktopAgentEnvironment()
  });
  return codexAuthManager;
}

function desktopAgentEnvironment(): NodeJS.ProcessEnv {
  return app.isPackaged
    ? withBundledCodexOnPath(process.env, process.resourcesPath)
    : { ...process.env };
}

async function readDaemonReadyLine(
  child: ChildProcess,
  appRoot: string,
  buildId: string
): Promise<DaemonConnection> {
  if (!child.stdout) {
    throw new Error("Daemon stdout is unavailable");
  }
  const lines = createInterface({ input: child.stdout });
  const result = await Promise.race([
    new Promise<DaemonConnection>((resolveReady, reject) => {
      lines.once("line", (line) => {
        try {
          const value = JSON.parse(line) as Omit<DaemonConnection, "appRoot" | "buildId">;
          if (value.type !== "ready" || !value.url || !value.token || !value.instanceId) {
            throw new Error("Daemon emitted an invalid ready record");
          }
          resolveReady({ ...value, appRoot, buildId });
        } catch (error) {
          reject(error);
        }
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Daemon exited during startup (${code ?? "signal"})`)));
    }),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error("Timed out starting local daemon")), 15_000).unref();
    })
  ]);
  lines.close();
  return result;
}

async function daemonIsHealthy(connection: DaemonConnection): Promise<boolean> {
  try {
    const response = await fetch(`${connection.url}/api/v1/health`, {
      headers: { Authorization: `Bearer ${connection.token}` },
      signal: AbortSignal.timeout(1500)
    });
    if (!response.ok) {
      return false;
    }
    const value = await response.json() as { version?: number; instanceId?: string; pid?: number };
    return value.version === 1
      && value.instanceId === connection.instanceId
      && value.pid === connection.pid;
  } catch {
    return false;
  }
}

function stopStaleDaemon(connection: DaemonConnection): void {
  try {
    process.kill(connection.pid, "SIGTERM");
  } catch {
    // The daemon may have exited after the authenticated health check.
  }
}

function invalidateDaemon(connection: DaemonConnection): void {
  if (daemon?.instanceId === connection.instanceId) {
    daemon = null;
  }
}

function daemonEntryPath(): string {
  const configured = process.env.PCT_DAEMON_ENTRY?.trim();
  if (configured) {
    return resolve(configured);
  }
  const development = resolve(process.cwd(), "../../dist/daemon-cli.js");
  if (!app.isPackaged) {
    return development;
  }
  return join(__dirname, "daemon.js");
}

function currentDaemonBuildId(): string {
  return daemonArtifactBuildId(
    app.getVersion(),
    app.isPackaged ? app.getAppPath() : daemonEntryPath()
  );
}

function desiredAppRoot(): string {
  return process.env.PCT_APP_ROOT?.trim()
    ? resolve(process.env.PCT_APP_ROOT)
    : app.isPackaged ? homedir() : resolve(process.cwd(), "../..");
}

async function readDaemonState(): Promise<DaemonConnection | null> {
  try {
    const value = JSON.parse(await readFile(daemonStatePath(), "utf8")) as Partial<DaemonConnection>;
    if (value.version !== 1 || !value.url || !value.token || !value.instanceId || !value.pid || !value.appRoot) {
      return null;
    }
    return {
      version: 1,
      type: value.type,
      pid: value.pid,
      instanceId: value.instanceId,
      url: value.url,
      token: value.token,
      appRoot: value.appRoot,
      buildId: typeof value.buildId === "string" ? value.buildId : ""
    };
  } catch {
    return null;
  }
}

async function writeDaemonState(connection: DaemonConnection): Promise<void> {
  const path = daemonStatePath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(connection, null, 2)}\n`, { mode: 0o600 });
  const handle = await open(path, "r+");
  try {
    await handle.chmod(0o600);
  } finally {
    await handle.close();
  }
}

function daemonStatePath(): string {
  return join(app.getPath("userData"), "daemon.json");
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolveDelay) => {
    if (signal.aborted) {
      resolveDelay();
      return;
    }
    const timer = setTimeout(resolveDelay, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolveDelay();
    }, { once: true });
  });
}
