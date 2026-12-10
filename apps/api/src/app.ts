import Fastify, { type FastifyInstance } from "fastify";
import type { ApiConfig } from "./config/types.js";

export interface HealthCounters {
  activeRooms: number;
  activeParticipants: number;
}

export type ProviderReadinessCheck = (config: ApiConfig) => boolean | Promise<boolean>;

export interface AppOptions {
  providerReadinessCheck?: ProviderReadinessCheck;
  getHealthCounters?: () => HealthCounters;
}

export function buildApp(config: ApiConfig, options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });
  const providerReadinessCheck = options.providerReadinessCheck ?? (() => false);
  const getHealthCounters = options.getHealthCounters ?? (() => ({ activeRooms: 0, activeParticipants: 0 }));
  let providerReady = false;

  app.addHook("onReady", async () => {
    try {
      providerReady = await providerReadinessCheck(config);
    } catch {
      providerReady = false;
    }
  });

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
    const status = providerReady ? "ready" : "not_ready";
    reply.code(providerReady ? 200 : 503);
    return { status, service: "signaling" };
  });

  return app;
}
