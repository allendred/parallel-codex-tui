import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { URL } from "node:url";
import { ZodError, z } from "zod";
import {
  DAEMON_API_VERSION,
  DaemonFeatureRequestSchema,
  DaemonMainConversationArchiveRequestSchema,
  DaemonMainConversationRenameRequestSchema,
  DaemonMainConversationRequestSchema,
  DaemonMessageRequestSchema,
  DaemonNativeSessionCreateSchema,
  DaemonNativeSessionInputSchema,
  DaemonNativeSessionResizeSchema,
  DaemonRoleConfigurationClearRequestSchema,
  DaemonRoleConfigurationRequestSchema,
  DaemonTaskArchiveRequestSchema,
  DaemonTaskRenameRequestSchema,
  DaemonTaskRequestSchema,
  DaemonWorkspaceRequestSchema,
  type DaemonErrorResponse,
  type DaemonEvent,
  type DaemonHealth
} from "./protocol.js";
import {
  DaemonNotFoundError,
  DaemonService,
  type WorkerOutputReadMode
} from "./service.js";

const MAX_REQUEST_BYTES = 1024 * 1024;

export interface DaemonServerOptions {
  service: DaemonService;
  token: string;
  host?: string;
  port?: number;
}

export interface DaemonServer {
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function startDaemonServer(options: DaemonServerOptions): Promise<DaemonServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const streams = new Set<ServerResponse>();
  const server = createServer((request, response) => {
    void handleRequest(options, request, response, streams).catch((error) => {
      if (!response.headersSent) {
        writeError(response, requestId(request), error);
      } else {
        response.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
  server.keepAliveTimeout = 30_000;
  server.requestTimeout = 30_000;
  server.headersTimeout = 35_000;

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Daemon server did not publish a TCP address");
  }

  return {
    host,
    port: address.port,
    url: `http://${host}:${address.port}`,
    close: async () => {
      for (const stream of streams) {
        stream.end();
      }
      streams.clear();
      server.closeIdleConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      await options.service.close();
    }
  };
}

async function handleRequest(
  options: DaemonServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  streams: Set<ServerResponse>
): Promise<void> {
  const id = requestId(request);
  response.setHeader("X-Request-Id", id);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (!authorized(request, options.token)) {
    writeError(response, id, new DaemonHttpError(401, "unauthorized", "Invalid daemon token"));
    return;
  }

  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "GET" && path === "/api/v1/health") {
    const health: DaemonHealth = {
      version: DAEMON_API_VERSION,
      instanceId: options.service.instanceId,
      pid: process.pid,
      startedAt: options.service.startedAt
    };
    writeJson(response, 200, health);
    return;
  }
  if (request.method === "GET" && path === "/api/v1/workspaces") {
    writeJson(response, 200, {
      version: DAEMON_API_VERSION,
      workspaces: await options.service.listWorkspaces()
    });
    return;
  }
  if (request.method === "GET" && path === "/api/v1/control-center") {
    writeJson(response, 200, await options.service.controlCenterSnapshot());
    return;
  }
  if (request.method === "POST" && path === "/api/v1/workspaces/open") {
    const body = DaemonWorkspaceRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.openWorkspace(body.workspace));
    return;
  }
  if (request.method === "GET" && path === "/api/v1/snapshot") {
    writeJson(response, 200, await options.service.snapshot(requiredQuery(url, "workspace")));
    return;
  }
  if (request.method === "GET" && path === "/api/v1/setup") {
    writeJson(response, 200, await options.service.setupStatus(requiredQuery(url, "workspace")));
    return;
  }
  if (request.method === "GET" && path === "/api/v1/main-conversations") {
    writeJson(response, 200, await options.service.listMainConversations(
      requiredQuery(url, "workspace"),
      ["1", "true"].includes(url.searchParams.get("includeArchived") ?? "")
    ));
    return;
  }
  if (request.method === "POST" && path === "/api/v1/main-conversations") {
    const body = DaemonWorkspaceRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 201, await options.service.startMainConversation(body.workspace));
    return;
  }
  if (request.method === "PUT" && path === "/api/v1/main-conversations/active") {
    const body = DaemonMainConversationRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.activateMainConversation(
      body.workspace,
      body.conversationId
    ));
    return;
  }
  if (request.method === "PUT" && path === "/api/v1/main-conversations/title") {
    const body = DaemonMainConversationRenameRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.renameMainConversation(
      body.workspace,
      body.conversationId,
      body.title
    ));
    return;
  }
  if (request.method === "PUT" && path === "/api/v1/main-conversations/archive") {
    const body = DaemonMainConversationArchiveRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.setMainConversationArchived(
      body.workspace,
      body.conversationId,
      body.archived
    ));
    return;
  }
  if (request.method === "POST" && path === "/api/v1/main-conversations/export") {
    const body = DaemonMainConversationRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.exportMainConversation(
      body.workspace,
      body.conversationId
    ));
    return;
  }
  if (request.method === "GET" && path === "/api/v1/events") {
    streamEvents(
      response,
      streams,
      options.service,
      requiredQuery(url, "workspace")
    );
    return;
  }
  if (request.method === "PUT" && path === "/api/v1/active-task") {
    const body = DaemonWorkspaceRequestSchema.extend({
      taskId: z.string().min(1).nullable()
    }).strict().parse(await readJsonBody(request));
    await options.service.activateTask(body.workspace, body.taskId);
    writeJson(response, 200, { version: DAEMON_API_VERSION, ok: true });
    return;
  }
  if (request.method === "GET" && path === "/api/v1/worker-output") {
    writeJson(response, 200, await options.service.workerOutput(
      requiredQuery(url, "workspace"),
      requiredQuery(url, "taskId"),
      requiredQuery(url, "workerId"),
      numberQuery(url, "cursor", 0),
      numberQuery(url, "maxBytes", 256 * 1024),
      workerOutputModeQuery(url)
    ));
    return;
  }
  if (request.method === "GET" && path === "/api/v1/diff") {
    writeJson(response, 200, await options.service.taskDiff(
      requiredQuery(url, "workspace"),
      requiredQuery(url, "taskId")
    ));
    return;
  }
  if (request.method === "PUT" && path === "/api/v1/roles") {
    const body = DaemonRoleConfigurationRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.updateRoleConfiguration(body));
    return;
  }
  if (request.method === "DELETE" && path === "/api/v1/roles") {
    const body = DaemonRoleConfigurationClearRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.clearRoleConfiguration(body));
    return;
  }
  if (request.method === "POST" && path === "/api/v1/native-sessions") {
    const body = DaemonNativeSessionCreateSchema.parse(await readJsonBody(request));
    writeJson(response, 201, await options.service.createNativeTerminal(body));
    return;
  }
  if (request.method === "POST" && path === "/api/v1/messages") {
    const body = DaemonMessageRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 202, await options.service.submitMessage(body));
    return;
  }

  const taskMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)$/);
  if (request.method === "GET" && taskMatch) {
    writeJson(response, 200, await options.service.taskSnapshot(
      requiredQuery(url, "workspace"),
      decodePathSegment(taskMatch[1]!)
    ));
    return;
  }
  const taskTitleMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)\/title$/);
  if (request.method === "PUT" && taskTitleMatch) {
    const body = DaemonTaskRenameRequestSchema.parse({
      ...await readJsonBody(request) as object,
      taskId: decodePathSegment(taskTitleMatch[1]!)
    });
    writeJson(response, 200, await options.service.renameTask(body.workspace, body.taskId, body.title));
    return;
  }
  const taskArchiveMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)\/archive$/);
  if (request.method === "PUT" && taskArchiveMatch) {
    const body = DaemonTaskArchiveRequestSchema.parse({
      ...await readJsonBody(request) as object,
      taskId: decodePathSegment(taskArchiveMatch[1]!)
    });
    writeJson(response, 200, await options.service.setTaskArchived(
      body.workspace,
      body.taskId,
      body.archived
    ));
    return;
  }
  const taskExportMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)\/export$/);
  if (request.method === "POST" && taskExportMatch) {
    const body = DaemonWorkspaceRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 200, await options.service.exportTask(
      body.workspace,
      decodePathSegment(taskExportMatch[1]!)
    ));
    return;
  }
  const taskRetryMatch = path.match(/^\/api\/v1\/tasks\/([^/]+)\/retry$/);
  if (request.method === "POST" && taskRetryMatch) {
    const body = DaemonWorkspaceRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 202, await options.service.retryTask(
      body.workspace,
      decodePathSegment(taskRetryMatch[1]!)
    ));
    return;
  }
  const featureMatch = path.match(/^\/api\/v1\/features\/([^/]+)\/(pause|cancel|resume)$/);
  if (request.method === "POST" && featureMatch) {
    const body = DaemonTaskRequestSchema.parse(await readJsonBody(request));
    const input = DaemonFeatureRequestSchema.parse({
      ...body,
      featureId: decodePathSegment(featureMatch[1]!)
    });
    const action = featureMatch[2]!;
    writeJson(response, 202, action === "resume"
      ? await options.service.resumeFeature(input)
      : await options.service.featureCommand(action as "pause" | "cancel", input));
    return;
  }
  const runCancelMatch = path.match(/^\/api\/v1\/runs\/([^/]+)\/cancel$/);
  if (request.method === "POST" && runCancelMatch) {
    const body = DaemonWorkspaceRequestSchema.parse(await readJsonBody(request));
    writeJson(response, 202, await options.service.cancelRun(
      body.workspace,
      decodePathSegment(runCancelMatch[1]!)
    ));
    return;
  }
  const nativeOutputMatch = path.match(/^\/api\/v1\/native-sessions\/([^/]+)\/output$/);
  if (request.method === "GET" && nativeOutputMatch) {
    writeJson(response, 200, options.service.nativeTerminalOutput(
      decodePathSegment(nativeOutputMatch[1]!),
      numberQuery(url, "cursor", 0),
      numberQuery(url, "maxBytes", 256 * 1024)
    ));
    return;
  }
  const nativeInputMatch = path.match(/^\/api\/v1\/native-sessions\/([^/]+)\/input$/);
  if (request.method === "POST" && nativeInputMatch) {
    const body = DaemonNativeSessionInputSchema.parse(await readJsonBody(request));
    writeJson(response, 200, options.service.writeNativeTerminal(
      decodePathSegment(nativeInputMatch[1]!),
      body.data
    ));
    return;
  }
  const nativeResizeMatch = path.match(/^\/api\/v1\/native-sessions\/([^/]+)\/size$/);
  if (request.method === "PUT" && nativeResizeMatch) {
    const body = DaemonNativeSessionResizeSchema.parse(await readJsonBody(request));
    writeJson(response, 200, options.service.resizeNativeTerminal(
      decodePathSegment(nativeResizeMatch[1]!),
      body.cols,
      body.rows
    ));
    return;
  }
  const nativeCloseMatch = path.match(/^\/api\/v1\/native-sessions\/([^/]+)$/);
  if (request.method === "DELETE" && nativeCloseMatch) {
    writeJson(response, 200, options.service.closeNativeTerminal(
      decodePathSegment(nativeCloseMatch[1]!)
    ));
    return;
  }

  throw new DaemonHttpError(404, "not_found", `Unknown endpoint: ${request.method ?? "GET"} ${path}`);
}

function streamEvents(
  response: ServerResponse,
  streams: Set<ServerResponse>,
  service: DaemonService,
  workspace: string
): void {
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.flushHeaders();
  streams.add(response);
  const send = (event: DaemonEvent) => {
    if (!response.destroyed && !response.writableEnded) {
      response.write(`id: ${event.instanceId}:${event.sequence}\n`);
      response.write(`event: ${event.type}\n`);
      response.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };
  const unsubscribe = service.subscribe(workspace, send);
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) {
      response.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 15_000);
  heartbeat.unref();
  const close = () => {
    clearInterval(heartbeat);
    unsubscribe();
    streams.delete(response);
  };
  response.once("close", close);
  response.once("finish", close);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const rawChunk of request) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      throw new DaemonHttpError(413, "request_too_large", "Request body exceeds 1 MiB");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DaemonHttpError(400, "invalid_json", "Request body is not valid JSON");
  }
}

function authorized(request: IncomingMessage, token: string): boolean {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    return false;
  }
  const candidate = Buffer.from(value.slice(7));
  const expected = Buffer.from(token);
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function requiredQuery(url: URL, name: string): string {
  const value = url.searchParams.get(name)?.trim();
  if (!value) {
    throw new DaemonHttpError(400, "missing_parameter", `Missing query parameter: ${name}`);
  }
  return value;
}

function numberQuery(url: URL, name: string, fallback: number): number {
  const value = url.searchParams.get(name);
  if (value === null) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new DaemonHttpError(400, "invalid_parameter", `Invalid numeric query parameter: ${name}`);
  }
  return parsed;
}

function workerOutputModeQuery(url: URL): WorkerOutputReadMode {
  const value = url.searchParams.get("mode")?.trim() || "forward";
  if (value === "forward" || value === "tail" || value === "before") {
    return value;
  }
  throw new DaemonHttpError(400, "invalid_parameter", "Invalid Worker output read mode");
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new DaemonHttpError(400, "invalid_path", "Invalid URL path encoding");
  }
}

function requestId(request: IncomingMessage): string {
  const value = request.headers["x-request-id"];
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value)
    ? value
    : randomUUID();
}

function writeJson(response: ServerResponse, status: number, value: unknown): void {
  const body = `${JSON.stringify(value)}\n`;
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(body);
}

function writeError(response: ServerResponse, requestIdValue: string, error: unknown): void {
  const mapped = mapError(error);
  const body: DaemonErrorResponse = {
    version: DAEMON_API_VERSION,
    error: {
      code: mapped.code,
      message: mapped.message,
      requestId: requestIdValue
    }
  };
  writeJson(response, mapped.status, body);
}

function mapError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof DaemonHttpError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof DaemonNotFoundError) {
    return { status: 404, code: "not_found", message: error.message };
  }
  if (error instanceof ZodError) {
    return {
      status: 400,
      code: "invalid_request",
      message: error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; ")
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const conflict = /already active|already (?:completed|failed|cancelled)|not active/i.test(message);
  return {
    status: conflict ? 409 : 500,
    code: conflict ? "conflict" : "internal_error",
    message
  };
}

class DaemonHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "DaemonHttpError";
  }
}
