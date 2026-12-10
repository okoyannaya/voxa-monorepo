import { generateEventId, type CommandId, type RoomId } from "@voxa/contracts/ids";
import type { EventEnvelope, MediaBootstrapPayload } from "@voxa/contracts/events";
import type { WebSocket } from "ws";
import type { BootstrapCompletion } from "../rooms/store.js";
import { SnapshotService } from "../rooms/snapshot-service.js";
import { ConnectionManager } from "./connection-manager.js";

interface StreamState {
  roomId: RoomId;
  lastSequence: number;
  cutover: boolean;
  buffered: EventEnvelope[];
}

function send(socket: WebSocket, event: EventEnvelope): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
}

/** Publishes only to current room bindings and repairs sequence gaps with a snapshot. */
export class EventPublisher {
  readonly #states = new Map<WebSocket, StreamState>();
  readonly #queues = new Map<WebSocket, Promise<void>>();

  constructor(
    private readonly connections: ConnectionManager,
    private readonly snapshots: SnapshotService,
  ) {}

  beginCutover(socket: WebSocket, roomId: RoomId): void {
    this.#states.set(socket, { roomId, lastSequence: 0, cutover: true, buffered: [] });
    socket.once("close", () => {
      this.#states.delete(socket);
      this.#queues.delete(socket);
    });
  }

  abortCutover(socket: WebSocket): void {
    if (this.#states.get(socket)?.cutover) this.#states.delete(socket);
  }

  async completeCutover(
    socket: WebSocket,
    completion: BootstrapCompletion,
    media: MediaBootstrapPayload,
    commandId: CommandId,
  ): Promise<void> {
    const state = this.#states.get(socket);
    if (!state || !state.cutover) return;
    const base = {
      roomId: state.roomId,
      roomRevision: completion.snapshot.roomRevision,
      commandId,
      createdAt: new Date().toISOString(),
    };
    send(socket, {
      ...base,
      eventId: generateEventId(),
      eventSequence: completion.snapshotSequence,
      type: "room:snapshot",
      payload: completion.snapshot,
    });
    send(socket, {
      ...base,
      eventId: generateEventId(),
      eventSequence: completion.mediaSequence,
      type: "media:bootstrap",
      payload: media,
    });
    state.lastSequence = completion.mediaSequence;
    state.cutover = false;
    // Existing members did not receive this participant's private media event.
    // A public snapshot advances their cutover without exposing media credentials.
    for (const member of this.connections.socketsForRoom(state.roomId)) {
      if (member === socket) continue;
      const other = this.#states.get(member);
      if (!other || other.cutover || other.lastSequence >= completion.mediaSequence) continue;
      send(member, {
        eventId: generateEventId(),
        eventSequence: completion.mediaSequence,
        roomRevision: completion.snapshot.roomRevision,
        type: "room:snapshot",
        roomId: state.roomId,
        createdAt: new Date().toISOString(),
        payload: { ...completion.snapshot, lastEventSequence: completion.mediaSequence },
      });
      other.lastSequence = completion.mediaSequence;
    }
    const buffered = state.buffered.sort((a, b) => a.eventSequence - b.eventSequence);
    state.buffered = [];
    for (const event of buffered) await this.#deliver(socket, event);
  }

  async #recover(socket: WebSocket, state: StreamState): Promise<void> {
    try {
      const snapshot = await this.snapshots.read(state.roomId);
      send(socket, {
        eventId: generateEventId(),
        eventSequence: snapshot.lastEventSequence,
        roomRevision: snapshot.roomRevision,
        type: "room:snapshot",
        roomId: state.roomId,
        createdAt: new Date().toISOString(),
        payload: snapshot,
      });
      state.lastSequence = snapshot.lastEventSequence;
    } catch {
      // The room may have closed; its terminal event is still delivered below.
    }
  }

  async #deliver(socket: WebSocket, event: EventEnvelope): Promise<void> {
    const state = this.#states.get(socket);
    if (!state || state.roomId !== event.roomId || socket.readyState !== socket.OPEN) return;
    if (state.cutover) {
      state.buffered.push(event);
      return;
    }
    if (event.eventSequence <= state.lastSequence) return;
    if (event.eventSequence > state.lastSequence + 1) await this.#recover(socket, state);
    if (event.eventSequence <= state.lastSequence) return;
    send(socket, event);
    state.lastSequence = event.eventSequence;
  }

  async #enqueue(socket: WebSocket, event: EventEnvelope): Promise<void> {
    const previous = this.#queues.get(socket) ?? Promise.resolve();
    const next = previous.then(() => this.#deliver(socket, event));
    const settled = next.catch(() => undefined);
    this.#queues.set(socket, settled);
    await settled;
    if (this.#queues.get(socket) === settled) this.#queues.delete(socket);
  }

  async ack(socket: WebSocket, event: EventEnvelope<"command:ack">, broadcast = false): Promise<void> {
    const recipients = broadcast ? this.connections.socketsForRoom(event.roomId) : [socket];
    for (const recipient of recipients) {
      const state = this.#states.get(recipient);
      if (!state || state.roomId !== event.roomId) continue;
      if (state.cutover) {
        state.buffered.push(event);
        continue;
      }
      if (event.eventSequence > state.lastSequence + 1) await this.#recover(recipient, state);
      // Replays still return the original ack with its original sequence.
      send(recipient, event);
      state.lastSequence = Math.max(state.lastSequence, event.eventSequence);
    }
  }

  direct(socket: WebSocket, event: EventEnvelope): void {
    const state = this.#states.get(socket);
    if (!state) {
      send(socket, event);
      return;
    }
    if (state.roomId !== event.roomId) return;
    send(socket, event);
    state.lastSequence = Math.max(state.lastSequence, event.eventSequence);
  }

  async broadcast(events: EventEnvelope[]): Promise<void> {
    for (const event of events) {
      const recipients = new Set(this.connections.socketsForRoom(event.roomId));
      for (const [socket, state] of this.#states) {
        if (state.cutover && state.roomId === event.roomId) recipients.add(socket);
      }
      await Promise.all(Array.from(recipients, (socket) => this.#enqueue(socket, event)));
    }
  }
}
