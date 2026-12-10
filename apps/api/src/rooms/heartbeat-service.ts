import type { WebSocket } from "ws";
import type { RoomId } from "@voxa/contracts/ids";
import type { RoomStore } from "./store.js";
import { ConnectionManager, type SocketIdentity } from "../ws/connection-manager.js";

export const HEARTBEAT_TIMEOUT_MS = 30_000;

interface HeartbeatEntry {
  identity: SocketIdentity;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
}

/** Times out only the current socket generation; the RoomStore owns the grace timer. */
export class HeartbeatService {
  readonly #entries = new Map<WebSocket, HeartbeatEntry>();

  constructor(
    private readonly rooms: RoomStore,
    private readonly connections: ConnectionManager,
    private readonly now: () => number = Date.now,
    readonly timeoutMs: number = HEARTBEAT_TIMEOUT_MS,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("Heartbeat timeout must be a positive integer");
    }
  }

  get activeTimers(): number { return this.#entries.size; }

  #schedule(socket: WebSocket, identity: SocketIdentity): void {
    this.stop(socket);
    if (!this.connections.isBoundCurrent(socket, identity)) return;
    const deadline = this.now() + this.timeoutMs;
    const timer = setTimeout(() => { void this.#expire(socket); }, this.timeoutMs);
    timer.unref();
    this.#entries.set(socket, { identity, deadline, timer });
  }

  start(socket: WebSocket, identity: SocketIdentity): void { this.#schedule(socket, identity); }

  beat(socket: WebSocket, identity: SocketIdentity): void { this.#schedule(socket, identity); }

  stop(socket: WebSocket): void {
    const entry = this.#entries.get(socket);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#entries.delete(socket);
  }

  stopRoom(roomId: RoomId): void {
    for (const [socket, entry] of this.#entries) {
      if (entry.identity.roomId === roomId) this.stop(socket);
    }
  }

  async #expire(socket: WebSocket): Promise<void> {
    const entry = this.#entries.get(socket);
    if (!entry) return;
    if (this.now() < entry.deadline) {
      const delay = entry.deadline - this.now();
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => { void this.#expire(socket); }, delay);
      entry.timer.unref();
      return;
    }
    this.stop(socket);
    if (!this.connections.isBoundCurrent(socket, entry.identity)) return;
    await this.connections.close(socket, this.rooms);
    if (socket.readyState === socket.OPEN) socket.close(4000, "Heartbeat timeout");
  }

  async sweep(): Promise<void> {
    for (const [socket, entry] of [...this.#entries]) {
      if (this.now() >= entry.deadline) await this.#expire(socket);
    }
  }
}
