import { generateEventId, isUuidV4, type CommandId, type RoomId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { EventEnvelope } from "@voxa/contracts/events";
import type { WebSocket } from "ws";
import { ApiError } from "../errors/api-error.js";
import { serializeError } from "../errors/serialize.js";
import type { RoomStore } from "../rooms/store.js";
import { ConnectionManager, type SocketIdentity } from "./connection-manager.js";
import { EventPublisher } from "./event-publisher.js";
import type { HeartbeatService } from "../rooms/heartbeat-service.js";

const CANONICAL_TYPES = new Set([
  "room:leave", "room:heartbeat", "room:end-request", "host:transfer-request",
  "screen-share:claim", "screen-share:release", "chat:send", "reaction:send", "media:state",
]);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validate(command: CommandEnvelope, identity: SocketIdentity): void {
  if (!isUuidV4(command.commandId) || !CANONICAL_TYPES.has(command.type) ||
      command.roomId !== identity.roomId || command.participantId !== identity.participantId ||
      !object(command.payload)) throw new ApiError("INVALID_REQUEST");
  if (command.expectedRoomRevision !== undefined &&
      (!Number.isSafeInteger(command.expectedRoomRevision) || command.expectedRoomRevision < 0)) {
    throw new ApiError("INVALID_REQUEST");
  }
  if (command.clientMessageId !== undefined &&
      (typeof command.clientMessageId !== "string" || command.clientMessageId.length < 1 ||
        command.clientMessageId.length > 128)) throw new ApiError("INVALID_REQUEST");
  const payload = command.payload as Record<string, unknown>;
  switch (command.type) {
    case "room:leave":
    case "room:heartbeat":
    case "room:end-request":
      if (Object.keys(payload).length !== 0) throw new ApiError("INVALID_REQUEST");
      break;
    case "host:transfer-request":
      if (Object.keys(payload).length !== 1 ||
          typeof payload.targetParticipantId !== "string" || !isUuidV4(payload.targetParticipantId)) {
        throw new ApiError("INVALID_REQUEST");
      }
      break;
    case "screen-share:claim":
      if (Object.keys(payload).some((key) => key !== "trackNames") ||
          (payload.trackNames !== undefined &&
            (!Array.isArray(payload.trackNames) ||
              (payload.trackNames.length !== 1 && payload.trackNames.length !== 2) ||
              payload.trackNames[0] !== "screen" ||
              (payload.trackNames.length === 2 && payload.trackNames[1] !== "screen_audio")))) {
        throw new ApiError("INVALID_REQUEST");
      }
      break;
    case "screen-share:release":
      if (Object.keys(payload).length !== 3 || !isUuidV4(String(payload.claimId)) ||
          !Number.isSafeInteger(payload.generation) || Number(payload.generation) < 1 ||
          !Number.isSafeInteger(payload.connectionGeneration) || Number(payload.connectionGeneration) < 0) {
        throw new ApiError("INVALID_REQUEST");
      }
      break;
    case "chat:send":
      if (typeof payload.text !== "string" || !command.clientMessageId ||
          payload.text.trim().length === 0 || Array.from(payload.text).length > 1000) {
        throw new ApiError("INVALID_REQUEST");
      }
      break;
    case "reaction:send":
      if (!["like", "dislike", "heart", "eyes"].includes(String(payload.reaction))) {
        throw new ApiError("INVALID_REQUEST");
      }
      break;
    default:
      // Canonical types whose domain handlers have not been installed yet.
      throw new ApiError("INVALID_REQUEST");
  }
}

export class CommandDispatcher {
  readonly #tails = new Map<RoomId, Promise<void>>();
  readonly #failureAcks = new Map<string, EventEnvelope<"command:ack">>();

  constructor(
    private readonly rooms: RoomStore,
    private readonly connections: ConnectionManager,
    private readonly publisher: EventPublisher,
    private readonly heartbeat?: HeartbeatService,
  ) {}

  async #serialize(roomId: RoomId, work: () => Promise<void>): Promise<void> {
    const previous = this.#tails.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    this.#tails.set(roomId, tail);
    await previous;
    try {
      await work();
    } finally {
      release();
      if (this.#tails.get(roomId) === tail) this.#tails.delete(roomId);
    }
  }

  async handle(socket: WebSocket, command: CommandEnvelope, identity: SocketIdentity): Promise<void> {
    await this.#serialize(identity.roomId, async () => {
      if (!this.connections.isBoundCurrent(socket, identity)) return;
      const failureKey = JSON.stringify([
        identity.roomId, identity.participantId, identity.generation, command,
      ]);
      const priorFailure = this.#failureAcks.get(failureKey);
      if (priorFailure) {
        await this.publisher.ack(socket, priorFailure);
        return;
      }
      try {
        validate(command, identity);
        const applied = await this.rooms.applyCommand(command, identity.generation);
        await this.publisher.ack(socket, applied.ack, !applied.duplicate);
        if (!applied.duplicate) await this.publisher.broadcast(applied.broadcasts);
        if (!applied.duplicate && command.type === "room:heartbeat") {
          this.heartbeat?.beat(socket, identity);
        }
        if (!applied.duplicate && command.type === "room:leave") {
          this.heartbeat?.stop(socket);
          await this.connections.close(socket, this.rooms);
          socket.close(1000, "Left room");
        }
        if (!applied.duplicate &&
            (command.type === "room:end-request" || command.type === "room:leave")) {
          await this.rooms.completeClose(identity.roomId);
        }
      } catch (error) {
        await this.rooms.completeClose(identity.roomId);
        let version = { roomRevision: 0, eventSequence: 0 };
        try {
          version = await this.rooms.allocateEvent(identity.roomId);
        } catch {
          // A closed room has no sequence allocation or readable state.
        }
        const ack: EventEnvelope<"command:ack"> = {
          eventId: generateEventId(),
          eventSequence: version.eventSequence,
          roomRevision: version.roomRevision,
          type: "command:ack",
          roomId: identity.roomId,
          commandId: command.commandId as CommandId,
          createdAt: new Date().toISOString(),
          payload: { ok: false, ...serializeError(error) },
        };
        // A rate-limited command may be retried after retryAfterMs with the same commandId.
        if (!(error instanceof ApiError && error.code === "RATE_LIMITED")) {
          this.#failureAcks.set(failureKey, ack);
          if (this.#failureAcks.size > 4096) {
            const oldest = this.#failureAcks.keys().next().value;
            if (oldest) this.#failureAcks.delete(oldest);
          }
        }
        await this.publisher.ack(socket, ack, true);
      }
    });
  }
}
