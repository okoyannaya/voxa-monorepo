import Fastify, { type FastifyInstance } from "fastify";
import type { ApiConfig } from "./config/types.js";
import { createReadiness, type ProviderConfigCheck } from "./ready.js";
import { errorHttpStatus, normalizeHttpError, serializeError } from "./errors/serialize.js";
import { RoomStore } from "./rooms/store.js";
import { registerRoomsRoutes } from "./http/rooms-routes.js";
import { registerStatusRoute } from "./http/status-route.js";
import { registerHealthRoute } from "./http/health-route.js";
import { registerReadyRoute } from "./http/ready-route.js";
import { ApiError } from "./errors/api-error.js";

export interface HealthCounters {
  activeRooms: number;
  activeParticipants: number;
}

export type ProviderReadinessCheck = ProviderConfigCheck;

export interface AppOptions {
  providerReadinessCheck?: ProviderReadinessCheck;
  getHealthCounters?: () => HealthCounters;
  roomStore?: RoomStore;
}

export function buildApp(config: ApiConfig, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const getHealthCounters = options.getHealthCounters ?? (() => ({ activeRooms: 0, activeParticipants: 0 }));
  const readiness = createReadiness(config, options.providerReadinessCheck ?? ((candidate) =>
    Boolean(candidate.cfRealtimeSfuAppId && candidate.cfRealtimeSfuAppSecret &&
      candidate.turnKeyId && candidate.turnKeyApiToken)));
  const rooms = options.roomStore ?? new RoomStore({
    maxActiveRooms: config.maxActiveRooms,
    maxRoomDurationMs: config.maxRoomDurationMs,
    rateLimitConfig: config.rateLimitConfig,
  });

  app.setErrorHandler((error, _request, reply) => {
    const safeError = normalizeHttpError(error);
    reply.code(errorHttpStatus(safeError)).send(serializeError(safeError));
  });
  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send(serializeError(new ApiError("ROOM_NOT_FOUND")));
  });

  app.addHook("onReady", readiness.initialize);

  registerRoomsRoutes(app, {
    rooms,
    publicAppUrl: config.publicAppUrl,
    isReady: readiness.isReady,
    maxRoomParticipants: config.maxRoomParticipants,
  });
  registerStatusRoute(app, rooms);
  registerHealthRoute(app, getHealthCounters);
  registerReadyRoute(app, readiness.isReady);

  return app;
}
