import { createHmac, timingSafeEqual } from "node:crypto";
import { randomBytes, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import type { WebSocket } from "ws";
import type { RoomStore } from "../rooms/store.js";

export interface SocketIdentity {
  roomId: RoomId;
  participantId: ParticipantId;
  generation: number;
}

export interface SocketConnection extends SocketIdentity {
  state: "pending_bootstrap" | "connected";
  headerTokenHash: Buffer;
  roomRevision: number;
}

export class ConnectionManager {
  readonly #key = Buffer.from(randomBytes(32));
  readonly #connections = new Map<WebSocket, SocketConnection>();
  readonly #bound = new Map<string, WebSocket>();
  readonly #queues = new Map<WebSocket, Promise<void>>();
  readonly #eventSequences = new Map<RoomId, number>();

  #hash(token: string): Buffer {
    return createHmac("sha256", this.#key).update(token, "utf8").digest();
  }

  add(socket: WebSocket, identity: SocketIdentity, headerToken: string): void {
    this.#connections.set(socket, {
      ...identity,
      state: "pending_bootstrap",
      headerTokenHash: this.#hash(headerToken),
      roomRevision: 0,
    });
  }

  get(socket: WebSocket): SocketConnection | undefined {
    return this.#connections.get(socket);
  }

  matchesHeaderToken(socket: WebSocket, token: unknown): boolean {
    const connection = this.#connections.get(socket);
    if (!connection) return false;
    const actual = this.#hash(typeof token === "string" ? token : "");
    return timingSafeEqual(actual, connection.headerTokenHash);
  }

  bind(socket: WebSocket, roomRevision: number): boolean {
    const connection = this.#connections.get(socket);
    if (!connection || connection.state !== "pending_bootstrap" || socket.readyState !== socket.OPEN) return false;
    const key = `${connection.roomId}:${connection.participantId}`;
    const previous = this.#bound.get(key);
    this.#bound.set(key, socket);
    connection.state = "connected";
    connection.roomRevision = roomRevision;
    if (previous && previous !== socket) previous.close(1008, "Connection replaced");
    return true;
  }

  nextEventSequence(roomId: RoomId, floor: number): number {
    const next = Math.max(this.#eventSequences.get(roomId) ?? 0, floor) + 1;
    this.#eventSequences.set(roomId, next);
    return next;
  }

  enqueue(socket: WebSocket, work: () => Promise<void>): void {
    const previous = this.#queues.get(socket) ?? Promise.resolve();
    const next = previous.then(work).catch(() => undefined);
    this.#queues.set(socket, next);
    void next.finally(() => {
      if (this.#queues.get(socket) === next) this.#queues.delete(socket);
    });
  }

  async close(socket: WebSocket, rooms: RoomStore): Promise<void> {
    const connection = this.#connections.get(socket);
    this.#connections.delete(socket);
    this.#queues.delete(socket);
    if (!connection || connection.state !== "connected") return;
    const key = `${connection.roomId}:${connection.participantId}`;
    if (this.#bound.get(key) !== socket) return;
    this.#bound.delete(key);
    try {
      await rooms.markDisconnected(connection.roomId, connection.participantId, connection.generation);
    } catch {
      // Room cleanup or a newer generation may have already removed this binding.
    }
  }
}
