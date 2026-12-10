import type { FastifyInstance } from "fastify";
import { ApiError } from "../errors/api-error.js";
import { readyResponseSchema } from "./schemas.js";

export function registerReadyRoute(app: FastifyInstance, isReady: () => boolean): void {
  app.get("/api/ready", { schema: { response: { 200: readyResponseSchema } } }, async () => {
    if (!isReady()) throw new ApiError("SFU_UNAVAILABLE");
    return { status: "ready", service: "signaling" };
  });
}
