import type { FastifyInstance } from "fastify";
import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";
import type { RoomStore } from "../rooms/store.js";
import {
  admissionResponseSchema,
  createRoomBodySchema,
  createRoomResponseSchema,
  joinRoomBodySchema,
  reconnectRoomBodySchema,
  roomIdParamsSchema,
} from "./schemas.js";

interface RoomParams { roomId: string }
interface CreateRoomBody { displayName: string; maxParticipants: number }
interface JoinRoomBody { displayName: string; inviteCredential: string }
interface ReconnectRoomBody { participantId: string; reconnectToken: string }

export interface RoomsRouteOptions {
  rooms: RoomStore;
  publicAppUrl: string;
  isReady: () => boolean;
  maxRoomParticipants: number;
}

function requireReady(isReady: () => boolean): void {
  if (!isReady()) throw new ApiError("SFU_UNAVAILABLE");
}

export function registerRoomsRoutes(app: FastifyInstance, options: RoomsRouteOptions): void {
  app.post<{ Body: CreateRoomBody }>("/api/rooms", {
    schema: { body: createRoomBodySchema, response: { 201: createRoomResponseSchema } },
  }, async (request, reply) => {
    requireReady(options.isReady);
    if (request.body.maxParticipants > options.maxRoomParticipants) throw new ApiError("INVALID_REQUEST");
    reply.header("Cache-Control", "no-store");
    const admission = await options.rooms.createRoom(
      request.body.displayName, request.body.maxParticipants, request.ip,
    );
    const joinUrl = new URL(`/room/${admission.roomId}`, options.publicAppUrl);
    joinUrl.searchParams.set("invite", admission.inviteCredential);
    reply.code(201);
    return {
      roomId: admission.roomId,
      joinUrl: joinUrl.toString(),
      participantId: admission.participantId,
      participantToken: admission.participantToken,
      reconnectToken: admission.reconnectToken,
      role: admission.role,
      expiresAt: admission.participantTokenExpiresAt,
      reconnectExpiresAt: admission.reconnectTokenExpiresAt,
      reservationExpiresAt: admission.reservationExpiresAt,
    };
  });

  app.post<{ Params: RoomParams; Body: JoinRoomBody }>("/api/rooms/:roomId/join", {
    schema: { params: roomIdParamsSchema, body: joinRoomBodySchema, response: { 200: admissionResponseSchema } },
  }, async (request, reply) => {
    requireReady(options.isReady);
    reply.header("Cache-Control", "no-store");
    const admission = await options.rooms.joinRoom(
      request.params.roomId as RoomId, request.body.displayName, request.body.inviteCredential,
      request.ip,
    );
    return {
      participantId: admission.participantId,
      participantToken: admission.participantToken,
      reconnectToken: admission.reconnectToken,
      role: admission.role,
      expiresAt: admission.participantTokenExpiresAt,
      reconnectExpiresAt: admission.reconnectTokenExpiresAt,
      reservationExpiresAt: admission.reservationExpiresAt,
    };
  });

  app.post<{ Params: RoomParams; Body: ReconnectRoomBody }>("/api/rooms/:roomId/reconnect", {
    schema: { params: roomIdParamsSchema, body: reconnectRoomBodySchema, response: { 200: admissionResponseSchema } },
  }, async (request, reply) => {
    requireReady(options.isReady);
    reply.header("Cache-Control", "no-store");
    const admission = await options.rooms.reconnectRoom(
      request.params.roomId as RoomId,
      request.body.participantId as ParticipantId,
      request.body.reconnectToken,
    );
    return {
      participantId: admission.participantId,
      participantToken: admission.participantToken,
      reconnectToken: admission.reconnectToken,
      role: admission.role,
      expiresAt: admission.participantTokenExpiresAt,
      reconnectExpiresAt: admission.reconnectTokenExpiresAt,
      reservationExpiresAt: admission.reservationExpiresAt,
      connectionGeneration: admission.connectionGeneration,
    };
  });
}
