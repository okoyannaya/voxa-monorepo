import { pathToFileURL } from "node:url";
import type { WebSocketServer } from "ws";
import type { MediaBootstrapPayload } from "@voxa/contracts/events";
import { buildApp, type HealthCounters } from "./app.js";
import { ConfigurationError, loadConfig } from "./config/env.js";
import { RoomStore } from "./rooms/store.js";
import { TokenStore } from "./tokens/store.js";
import { attachSocketServer } from "./ws/socket-server.js";
import type { SocketIdentity } from "./ws/connection-manager.js";
import type { ProviderCleanup } from "./rooms/room-close-service.js";

export interface ServerOptions {
  env?: NodeJS.ProcessEnv;
  getHealthCounters?: () => HealthCounters;
  getMediaBootstrap?: (identity: SocketIdentity) => Promise<MediaBootstrapPayload>;
  providerCleanup?: ProviderCleanup;
}

export interface RunningServer {
  app: ReturnType<typeof buildApp>;
  wsServer: WebSocketServer;
  close: () => Promise<void>;
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const config = loadConfig(options.env);
  const tokens = new TokenStore();
  const rooms = new RoomStore({
    tokens,
    maxActiveRooms: config.maxActiveRooms,
    maxRoomDurationMs: config.maxRoomDurationMs,
    rateLimitConfig: config.rateLimitConfig,
  });
  const app = buildApp(config, { getHealthCounters: options.getHealthCounters, roomStore: rooms });
  const wsServer = attachSocketServer(app.server, {
    appOrigin: config.appOrigin,
    rooms,
    tokens,
    getMediaBootstrap: options.getMediaBootstrap,
    providerCleanup: options.providerCleanup,
  });

  await app.listen({ host: "0.0.0.0", port: config.port });

  return {
    app,
    wsServer,
    close: async () => {
      for (const roomId of rooms.roomIds()) await rooms.closeRoom(roomId, "shutdown");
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
