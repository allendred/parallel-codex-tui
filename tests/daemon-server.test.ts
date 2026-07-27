import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DaemonService } from "../src/daemon/service.js";
import { startDaemonServer, type DaemonServer } from "../src/daemon/server.js";

describe("daemon HTTP server", () => {
  let root = "";
  let server: DaemonServer | null = null;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pct-daemon-server-"));
  });

  afterEach(async () => {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("requires authentication and serves workspace snapshots", async () => {
    const token = "test-token-that-is-long-enough";
    server = await startDaemonServer({
      service: new DaemonService({ appRoot: join(root, "app") }),
      token
    });

    const unauthorized = await fetch(`${server.url}/api/v1/health`);
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual(expect.objectContaining({
      error: expect.objectContaining({ code: "unauthorized" })
    }));

    const health = await api(server.url, token, "/api/v1/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual(expect.objectContaining({
      version: 1,
      pid: process.pid
    }));

    const workspace = join(root, "workspace");
    const opened = await api(server.url, token, "/api/v1/workspaces/open", {
      method: "POST",
      body: JSON.stringify({ workspace })
    });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toEqual(expect.objectContaining({
      workspace: expect.objectContaining({ path: workspace }),
      tasks: []
    }));

    const snapshot = await api(
      server.url,
      token,
      `/api/v1/snapshot?workspace=${encodeURIComponent(workspace)}`
    );
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toEqual(expect.objectContaining({
      activeTaskId: null,
      roleTargets: expect.any(Object)
    }));

    const controlCenter = await api(server.url, token, "/api/v1/control-center");
    expect(controlCenter.status).toBe(200);
    expect(await controlCenter.json()).toEqual(expect.objectContaining({
      version: 1,
      workspaces: [
        expect.objectContaining({
          workspace: expect.objectContaining({ path: workspace }),
          snapshot: expect.objectContaining({ tasks: [], runs: [] }),
          error: null
        })
      ]
    }));
  });

  it("returns structured validation errors", async () => {
    const token = "test-token-that-is-long-enough";
    server = await startDaemonServer({
      service: new DaemonService({ appRoot: join(root, "app") }),
      token
    });
    const response = await api(server.url, token, "/api/v1/workspaces/open", {
      method: "POST",
      body: JSON.stringify({ workspace: "" })
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(expect.objectContaining({
      error: expect.objectContaining({
        code: "invalid_request",
        requestId: expect.any(String)
      })
    }));

    const invalidContext = await api(server.url, token, "/api/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        workspace: join(root, "workspace"),
        request: "Review this",
        contextReferences: [{ kind: "worker", workerId: "" }]
      })
    });
    expect(invalidContext.status).toBe(400);
    expect(await invalidContext.json()).toEqual(expect.objectContaining({
      error: expect.objectContaining({ code: "invalid_request" })
    }));
  });

  it("serves the desktop setup check as a versioned workspace resource", async () => {
    const token = "test-token-that-is-long-enough";
    const workspace = join(root, "workspace");
    server = await startDaemonServer({
      service: new DaemonService({
        appRoot: join(root, "app"),
        runtimePreflight: async () => ({
          ok: false,
          lines: ["codex: missing"]
        })
      }),
      token
    });

    const response = await api(
      server.url,
      token,
      `/api/v1/setup?workspace=${encodeURIComponent(workspace)}`
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.objectContaining({
      version: 1,
      ok: false,
      lines: ["codex: missing"]
    }));
  });

  it("exposes the Main conversation catalog and lifecycle routes", async () => {
    const token = "test-token-that-is-long-enough";
    server = await startDaemonServer({
      service: new DaemonService({ appRoot: join(root, "app") }),
      token
    });
    const workspace = join(root, "workspace");
    const created = await api(server.url, token, "/api/v1/main-conversations", {
      method: "POST",
      body: JSON.stringify({ workspace })
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { conversation: { id: string } };

    const renamed = await api(server.url, token, "/api/v1/main-conversations/title", {
      method: "PUT",
      body: JSON.stringify({
        workspace,
        conversationId: createdBody.conversation.id,
        title: "Desktop session"
      })
    });
    expect(renamed.status).toBe(200);

    const catalog = await api(
      server.url,
      token,
      `/api/v1/main-conversations?workspace=${encodeURIComponent(workspace)}&includeArchived=true`
    );
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toEqual(expect.objectContaining({
      conversations: expect.arrayContaining([
        expect.objectContaining({ title: "Desktop session", current: true })
      ])
    }));
  });
});

function api(url: string, token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${url}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init.headers
    }
  });
}
