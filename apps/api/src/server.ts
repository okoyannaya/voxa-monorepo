import { pathToFileURL } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { buildApp, type HealthCounters } from "./app.js";
import { ConfigurationError, loadConfig } from "./config/env.js";

export interface ServerOptions {
  env?: NodeJS.ProcessEnv;
  getHealthCounters?: () => HealthCounters;
}

export interface RunningServer {
  app: ReturnType<typeof buildApp>;
  wsServer: WebSocketServer;
  close: () => Promise<void>;
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const config = loadConfig(options.env);
  const app = buildApp(config, { getHealthCounters: options.getHealthCounters });
  const wsServer = new WebSocketServer({ noServer: true });

  app.server.on("upgrade", (request, socket, head) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (requestUrl.pathname !== "/ws") {
      socket.destroy();
      return;
    }

    wsServer.handleUpgrade(request, socket, head, (client) => {
      wsServer.emit("connection", client, request);
    });
  });

  wsServer.on("connection", (client: WebSocket) => {
    client.close(1000, "Signaling bootstrap is not implemented");
  });

  await app.listen({ host: "0.0.0.0", port: config.port });

  return {
    app,
    wsServer,
    close: async () => {
      for (const client of wsServer.clients) {
        client.close(1001, "Server shutting down");
      }
      await new Promise<void>((resolve, reject) => {
        wsServer.close((error) => (error ? reject(error) : resolve()));
      });
      await app.close();
    },
  };
}

async function main(): Promise<void> {
  const runningServer = await startServer();
  const shutdown = async (): Promise<void> => {
    await runningServer.close();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((error: unknown) => {
    if (error instanceof Error && error.name === "ConfigurationError") {
      console.error("API startup failed: invalid configuration");
    } else {
      console.error("API startup failed");
    }
    process.exitCode = 1;
  });
}
