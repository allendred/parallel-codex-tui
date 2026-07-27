#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { prepareAppRoot } from "./core/app-root.js";
import { inheritMacSystemProxy } from "./core/system-proxy.js";
import { DaemonService } from "./daemon/service.js";
import { startDaemonServer } from "./daemon/server.js";
import { runSupervisorJob } from "./supervisor/runner.js";

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});

async function main(): Promise<void> {
  const supervisorRunDir = process.env.PCT_SUPERVISOR_RUN_DIR;
  if (supervisorRunDir) {
    delete process.env.PCT_SUPERVISOR_RUN_DIR;
    await runSupervisorJob(supervisorRunDir);
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  await inheritMacSystemProxy(process.env);
  await prepareAppRoot(args.appRoot);
  const token = args.token ?? randomBytes(32).toString("base64url");
  const service = new DaemonService({ appRoot: args.appRoot, cwd: process.cwd() });
  const server = await startDaemonServer({
    service,
    token,
    host: args.host,
    port: args.port
  });
  process.stdout.write(`${JSON.stringify({
    version: 1,
    type: "ready",
    pid: process.pid,
    instanceId: service.instanceId,
    url: server.url,
    token
  })}\n`);

  await new Promise<void>((resolveShutdown) => {
    let closing = false;
    const close = () => {
      if (closing) {
        return;
      }
      closing = true;
      void server.close().finally(resolveShutdown);
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
}

interface DaemonCliArgs {
  appRoot: string;
  host: string;
  port: number;
  token: string | null;
}

function parseArgs(args: string[]): DaemonCliArgs {
  let appRoot = process.cwd();
  let host = "127.0.0.1";
  let port = 0;
  let token: string | null = process.env.PCT_DAEMON_TOKEN?.trim() || null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const [name, inlineValue] = arg.split("=", 2);
    if (!["--app-root", "--host", "--port", "--token"].includes(name!)) {
      throw new Error(`Unknown daemon option: ${arg}`);
    }
    const value = inlineValue ?? args[++index];
    if (!value) {
      throw new Error(`Missing value for ${name}`);
    }
    if (name === "--app-root") {
      appRoot = resolve(value);
    } else if (name === "--host") {
      host = value;
    } else if (name === "--token") {
      token = value;
    } else {
      port = Number(value);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid daemon port: ${value}`);
      }
    }
  }
  if (!token || token.length < 16) {
    token = null;
  }
  return { appRoot, host, port, token };
}
