import type { FastifyInstance } from "fastify";
import type { RoomId } from "@voxa/contracts/ids";
import type { RoomStore } from "../rooms/store.js";
import { roomIdParamsSchema, statusResponseSchema } from "./schemas.js";

interface RoomParams { roomId: string }

export function registerStatusRoute(app: FastifyInstance, rooms: RoomStore): void {
  app.get<{ Params: RoomParams }>("/api/rooms/:roomId", {
    schema: { params: roomIdParamsSchema, response: { 200: statusResponseSchema } },
  }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const room = await rooms.getRoom(request.params.roomId as RoomId);
    return {
      roomId: room.roomId,
      status: room.status,
      capacity: {
        maxParticipants: room.maxParticipants,
        occupied: room.occupancy.occupied,
        available: room.maxParticipants - room.occupancy.occupied,
      },
    };
  });
}
