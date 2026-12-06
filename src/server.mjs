import { readFile } from "node:fs/promises";
import http from "node:http";
import process from "node:process";
import { createDemoClient } from "./lib/demo-client.mjs";
import { createInitialAppState, createScanner } from "./lib/scanner.mjs";
import { createStateStore } from "./lib/state-store.mjs";
import { loadConfigFromEnvAndCli, normalizeConfig, publicConfig } from "./lib/config.mjs";
import { HttpError, buildClientState, isTrustedRequest, readRequestJson, writeJson } from "./lib/web.mjs";

const STATE_BROADCAST_INTERVAL_MS = 250;
const STATIC_ASSETS = {
  "/": ["./ui/index.html", "text/html; charset=utf-8"],
  "/app.js": ["./ui/app.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["./ui/styles.css", "text/css; charset=utf-8"],
};

async function main() {
  const config = loadConfigFromEnvAndCli(process.argv.slice(2), process.env);
  const stateStore = createStateStore(createInitialAppState(config, []));
  const scanner = await createScanner({
    initialConfig: config,
    stateStore,
    ...(config.demo ? { client: createDemoClient() } : {}),
  });

  if (config.once) {
    await scanner.runNow();
    console.log(scanner.summarizeForConsole());
    // A failed scan must not look like "nothing to buy".
    process.exitCode = stateStore.getState().scanner.lastError ? 1 : 0;
    await scanner.close();
    return;
  }

  const clients = new Set();
  const sockets = new Set();
  let broadcastTimer = null;
  let lastBroadcastAt = 0;
  const clientState = () => buildClientState(stateStore.getState());
  const runInBackground = (label, promise) => promise.catch((error) => console.error(`Scanner ${label} failed.`, error));

  // Coalesces bursts of state changes into at most one SSE frame per interval.
  // The frame is built when it is sent, so it always carries the newest state.
  function queueStateBroadcast() {
    if (broadcastTimer) {
      return;
    }

    const waitMs = Math.max(0, STATE_BROADCAST_INTERVAL_MS - (Date.now() - lastBroadcastAt));
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      lastBroadcastAt = Date.now();

      if (clients.size) {
        const frame = `data: ${JSON.stringify(clientState())}\n\n`;
        clients.forEach((client) => client.write(frame));
      }
    }, waitMs);
  }

  const postRoutes = {
    async "/api/config"(request) {
      const current = scanner.getConfig();
      const nextConfig = normalizeConfig({
        ...current,
        ...(await readRequestJson(request)),
        host: current.host,
        port: current.port,
        once: false,
        demo: current.demo,
      });

      await scanner.updateConfig(nextConfig);
      return { ok: true, config: publicConfig(nextConfig) };
    },
    async "/api/scanner/start"() {
      runInBackground("start", scanner.start());
      return { ok: true, state: clientState() };
    },
    async "/api/scanner/stop"() {
      await scanner.stop();
      return { ok: true };
    },
    async "/api/scanner/run-now"() {
      runInBackground("run-now", scanner.runNow());
      return { ok: true, state: clientState() };
    },
    async "/api/scanner/recover"() {
      runInBackground("recover", scanner.recover());
      return { ok: true, state: clientState() };
    },
    async "/api/app/shutdown"() {
      setTimeout(() => shutdown().then(() => process.exit(0), () => process.exit(1)), 0);
      return { ok: true, shuttingDown: true };
    },
  };

  const server = http.createServer(async (request, response) => {
    try {
      const { method, headers } = request;
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;

      if (!isTrustedRequest({ method, host: headers.host, origin: headers.origin }, config.host)) {
        throw new HttpError(403, "Request refused: not from this machine's dashboard.");
      }

      if (method === "GET" && STATIC_ASSETS[pathname]) {
        const [relativePath, contentType] = STATIC_ASSETS[pathname];
        response.writeHead(200, { "content-type": contentType, "cache-control": "no-store" });
        response.end(await readFile(new URL(relativePath, import.meta.url), "utf8"));
      } else if (method === "GET" && pathname === "/api/state") {
        writeJson(response, 200, clientState());
      } else if (method === "GET" && pathname === "/api/config") {
        writeJson(response, 200, { config: publicConfig(scanner.getConfig()) });
      } else if (method === "GET" && pathname === "/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        response.write(`data: ${JSON.stringify(clientState())}\n\n`);
        clients.add(response);
        request.on("close", () => clients.delete(response));
      } else if (method === "POST" && postRoutes[pathname]) {
        writeJson(response, 200, await postRoutes[pathname](request));
      } else {
        writeJson(response, 404, { error: "Not found" });
      }
    } catch (error) {
      writeJson(response, error instanceof HttpError ? error.statusCode : 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const unsubscribe = stateStore.subscribe(queueStateBroadcast);

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  let shutdownPromise = null;
  function shutdown() {
    shutdownPromise ??= (async () => {
      unsubscribe();
      clearTimeout(broadcastTimer);
      clients.forEach((client) => client.end());
      sockets.forEach((socket) => socket.destroy());
      await scanner.close();
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    })();

    return shutdownPromise;
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  console.log(`FUT.GG Price Bot running at http://${config.host}:${config.port}${config.demo ? " (demo data, nothing is sent to FUT.GG)" : ""}`);

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => shutdown().then(() => process.exit(0), () => process.exit(1)));
  }

  if (config.autoStart) {
    runInBackground("start", scanner.start());
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
