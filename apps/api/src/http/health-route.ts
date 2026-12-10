import type { FastifyInstance } from "fastify";
import type { HealthCounters } from "../app.js";
import { healthResponseSchema } from "./schemas.js";

export function registerHealthRoute(app: FastifyInstance, getCounters: () => HealthCounters): void {
  app.get("/api/health", { schema: { response: { 200: healthResponseSchema } } }, async () => {
    const counters = getCounters();
    return {
      status: "ok",
      service: "signaling",
      version: "build-id",
      uptimeSeconds: Math.floor(process.uptime()),
      activeRooms: counters.activeRooms,
      activeParticipants: counters.activeParticipants,
    };
  });
}
