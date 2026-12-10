import { generateEventId, isUuidV4, type CommandId, type RoomId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { EventEnvelope, MediaBootstrapPayload } from "@voxa/contracts/events";
import type { RawData, WebSocket } from "ws";
import { ApiError } from "../errors/api-error.js";
import { serializeError } from "../errors/serialize.js";
import type { RoomStore } from "../rooms/store.js";
import { ConnectionManager, type SocketIdentity } from "./connection-manager.js";

export interface BootstrapGateOptions {
  rooms: RoomStore;
  connections: ConnectionManager;
  getMediaBootstrap?: (identity: SocketIdentity) => Promise<MediaBootstrapPayload>;
  onCommand?: (socket: WebSocket, command: CommandEnvelope, identity: SocketIdentity) => Promise<void>;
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

function send(socket: WebSocket, event: EventEnvelope): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
}

export class BootstrapGate {
  readonly #rooms: RoomStore;
  readonly #connections: ConnectionManager;
  readonly #getMediaBootstrap?: BootstrapGateOptions["getMediaBootstrap"];
  readonly #onCommand?: BootstrapGateOptions["onCommand"];

  constructor(options: BootstrapGateOptions) {
    this.#rooms = options.rooms;
    this.#connections = options.connections;
    this.#getMediaBootstrap = options.getMediaBootstrap;
    this.#onCommand = options.onCommand;
  }

  #sendError(socket: WebSocket, roomId: RoomId, error: unknown, commandId?: CommandId): void {
    const connection = this.#connections.get(socket);
    send(socket, {
      eventId: generateEventId(),
      eventSequence: connection?.state === "connected"
        ? this.#connections.nextEventSequence(roomId, 0) : 0,
      roomRevision: connection?.roomRevision ?? 0,
      type: "error",
      roomId,
      ...(commandId ? { commandId } : {}),
      createdAt: new Date().toISOString(),
      payload: serializeError(error),
    });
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

      const snapshot = await this.#rooms.completeBootstrap(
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
      if (!this.#connections.bind(socket, snapshot.roomRevision)) {
        await this.#rooms.markDisconnected(
          connection.roomId, connection.participantId, connection.generation,
        );
        return;
      }
      const snapshotSequence = this.#connections.nextEventSequence(connection.roomId, snapshot.lastEventSequence);
      send(socket, {
        eventId: generateEventId(),
        eventSequence: snapshotSequence,
        roomRevision: snapshot.roomRevision,
        type: "room:snapshot",
        roomId: connection.roomId,
        commandId,
        createdAt: new Date().toISOString(),
        payload: snapshot,
      });
      send(socket, {
        eventId: generateEventId(),
        eventSequence: this.#connections.nextEventSequence(connection.roomId, snapshotSequence),
        roomRevision: snapshot.roomRevision,
        type: "media:bootstrap",
        roomId: connection.roomId,
        commandId,
        createdAt: new Date().toISOString(),
        payload: media,
      });
    } catch (error) {
      this.#sendError(socket, connection.roomId, error, commandId);
    }
  }
}
