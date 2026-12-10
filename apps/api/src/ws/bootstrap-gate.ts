import { generateEventId, isUuidV4, type CommandId, type RoomId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { EventEnvelope, MediaBootstrapPayload } from "@voxa/contracts/events";
import type { RawData, WebSocket } from "ws";
import { ApiError } from "../errors/api-error.js";
import { serializeError } from "../errors/serialize.js";
import type { RoomStore } from "../rooms/store.js";
import { ConnectionManager, type SocketIdentity } from "./connection-manager.js";
import { EventPublisher } from "./event-publisher.js";
import type { HeartbeatService } from "../rooms/heartbeat-service.js";

export interface BootstrapGateOptions {
  rooms: RoomStore;
  connections: ConnectionManager;
  publisher: EventPublisher;
  getMediaBootstrap?: (identity: SocketIdentity) => Promise<MediaBootstrapPayload>;
  onCommand?: (socket: WebSocket, command: CommandEnvelope, identity: SocketIdentity) => Promise<void>;
  heartbeat?: HeartbeatService;
}

function parseMessage(data: RawData): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(data.toString());
  } catch {
    throw new ApiError("INVALID_REQUEST");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError("INVALID_REQUEST");
  return value as Record<string, unknown>;
}

export class BootstrapGate {
  readonly #rooms: RoomStore;
  readonly #connections: ConnectionManager;
  readonly #publisher: EventPublisher;
  readonly #getMediaBootstrap?: BootstrapGateOptions["getMediaBootstrap"];
  readonly #onCommand?: BootstrapGateOptions["onCommand"];
  readonly #heartbeat?: HeartbeatService;

  constructor(options: BootstrapGateOptions) {
    this.#rooms = options.rooms;
    this.#connections = options.connections;
    this.#publisher = options.publisher;
    this.#getMediaBootstrap = options.getMediaBootstrap;
    this.#onCommand = options.onCommand;
    this.#heartbeat = options.heartbeat;
  }

  async #sendError(socket: WebSocket, roomId: RoomId, error: unknown, commandId?: CommandId): Promise<void> {
    const connection = this.#connections.get(socket);
    let version = { roomRevision: 0, eventSequence: 0 };
    if (connection?.state === "connected") {
      try { version = await this.#rooms.allocateEvent(roomId); } catch { /* Room already removed. */ }
    }
    const event: EventEnvelope = {
      eventId: generateEventId(),
      eventSequence: version.eventSequence,
      roomRevision: version.roomRevision,
      type: "error",
      roomId,
      ...(commandId ? { commandId } : {}),
      createdAt: new Date().toISOString(),
      payload: serializeError(error),
    };
    this.#publisher.direct(socket, event);
  }

  async handle(socket: WebSocket, data: RawData): Promise<void> {
    const connection = this.#connections.get(socket);
    if (!connection) return;
    let commandId: CommandId | undefined;
    try {
      const command = parseMessage(data);
      if (typeof command.commandId === "string" && isUuidV4(command.commandId)) {
        commandId = command.commandId as CommandId;
      }
      const isBootstrap = command.type === "room:join" || command.type === "room:reconnect";
      if (connection.state === "pending_bootstrap" && !isBootstrap) {
        throw new ApiError("BOOTSTRAP_REQUIRED");
      }
      if (connection.state === "connected" && isBootstrap) {
        throw new ApiError("ALREADY_BOOTSTRAPPED");
      }
      if (!commandId || !isUuidV4(String(command.roomId)) ||
          !isUuidV4(String(command.participantId))) throw new ApiError("INVALID_REQUEST");
      if (command.roomId !== connection.roomId || command.participantId !== connection.participantId) {
        throw new ApiError("INVALID_TOKEN");
      }
      if (connection.state === "connected") {
        if (!this.#onCommand) throw new ApiError("INVALID_REQUEST");
        await this.#onCommand(socket, command as unknown as CommandEnvelope, connection);
        return;
      }
      const payload = command.payload;
      const token = payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>).bootstrapToken : undefined;
      if (!this.#connections.matchesHeaderToken(socket, token)) throw new ApiError("INVALID_TOKEN");
      if (!this.#getMediaBootstrap) throw new ApiError("SFU_UNAVAILABLE");
      this.#publisher.beginCutover(socket, connection.roomId);

      const completion = await this.#rooms.completeBootstrap(
        connection.roomId, connection.participantId, connection.generation,
        token, command.type as "room:join" | "room:reconnect",
      );
      let media: MediaBootstrapPayload;
      try {
        media = await this.#getMediaBootstrap(connection);
      } catch (error) {
        await this.#rooms.markDisconnected(
          connection.roomId, connection.participantId, connection.generation,
        );
        throw error;
      }
      if (!this.#connections.bind(socket, completion.snapshot.roomRevision)) {
        await this.#rooms.markDisconnected(
          connection.roomId, connection.participantId, connection.generation,
        );
        this.#publisher.abortCutover(socket);
        return;
      }
      await this.#publisher.completeCutover(socket, completion, media, commandId);
      this.#heartbeat?.start(socket, connection);
    } catch (error) {
      this.#publisher.abortCutover(socket);
      await this.#sendError(socket, connection.roomId, error, commandId);
    }
  }
}
