import Fastify, { type FastifyInstance } from "fastify";
import type { ApiConfig } from "./config/types.js";
import { createReadiness, type ProviderConfigCheck } from "./ready.js";
import { errorHttpStatus, normalizeHttpError, serializeError } from "./errors/serialize.js";

export interface HealthCounters {
  activeRooms: number;
  activeParticipants: number;
}

export type ProviderReadinessCheck = ProviderConfigCheck;

export interface AppOptions {
  providerReadinessCheck?: ProviderReadinessCheck;
  getHealthCounters?: () => HealthCounters;
}

export function buildApp(config: ApiConfig, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const getHealthCounters = options.getHealthCounters ?? (() => ({ activeRooms: 0, activeParticipants: 0 }));
  const readiness = createReadiness(config, options.providerReadinessCheck);

  app.setErrorHandler((error, _request, reply) => {
    const safeError = normalizeHttpError(error);
    reply.code(errorHttpStatus(safeError)).send(serializeError(safeError));
  });

  app.addHook("onReady", readiness.initialize);

  app.get("/api/health", async () => {
    const counters = getHealthCounters();
    return {
      status: "ok",
      service: "signaling",
      version: "build-id",
      uptimeSeconds: Math.floor(process.uptime()),
      activeRooms: counters.activeRooms,
      activeParticipants: counters.activeParticipants,
    };
  });

  app.get("/api/ready", async (_request, reply) => {
    const ready = readiness.isReady();
    const status = ready ? "ready" : "not_ready";
    reply.code(ready ? 200 : 503);
    return { status, service: "signaling" };
  });

  return app;
}
