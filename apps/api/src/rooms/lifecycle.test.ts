import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { generateCommandId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { EventEnvelope } from "@voxa/contracts/events";
import type { WebSocket } from "ws";
import { ApiError } from "../errors/api-error.js";
import { TokenStore } from "../tokens/store.js";
import { ConnectionManager, type SocketIdentity } from "../ws/connection-manager.js";
import { EventPublisher } from "../ws/event-publisher.js";
import { CommandDispatcher } from "../ws/command-dispatcher.js";
import { SnapshotService } from "./snapshot-service.js";
import { RoomStore, type AdmissionResult, type RoomCloseNotice } from "./store.js";
import { HeartbeatService, HEARTBEAT_TIMEOUT_MS } from "./heartbeat-service.js";
import { RoomCloseService } from "./room-close-service.js";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: EventEnvelope[] = [];
  send(value: string): void { this.sent.push(JSON.parse(value) as EventEnvelope); }
  close(): void { this.readyState = 3; this.emit("close"); }
  asWebSocket(): WebSocket { return this as unknown as WebSocket; }
}

function fixture() {
  let time = Date.parse("2026-01-01T00:00:00.000Z");
  const now = () => time;
  const tokens = new TokenStore({ now });
  const rooms = new RoomStore({ now, tokens, maxActiveRooms: 10 });
  const connections = new ConnectionManager();
  const publisher = new EventPublisher(connections, new SnapshotService(rooms));
  const heartbeat = new HeartbeatService(rooms, connections, now);
  const closeService = new RoomCloseService(rooms, connections, publisher, heartbeat);
  const dispatcher = new CommandDispatcher(rooms, connections, publisher, heartbeat);

  async function connect(admission: AdmissionResult) {
    const socket = new FakeSocket();
    const ws = socket.asWebSocket();
    const identity: SocketIdentity = {
      roomId: admission.roomId, participantId: admission.participantId,
      generation: admission.connectionGeneration,
    };
    connections.add(ws, identity, admission.participantToken);
    publisher.beginCutover(ws, admission.roomId);
    const completion = await rooms.completeBootstrap(
      admission.roomId, admission.participantId, admission.connectionGeneration,
      admission.participantToken, "room:join",
    );
    assert.equal(connections.bind(ws, completion.snapshot.roomRevision), true);
    await publisher.completeCutover(ws, completion, {
      iceServers: [], appId: "fixture",
      publishSessionData: { sessionId: "fixture-publish" },
      receiveSessionData: { sessionId: "fixture-receive" },
    }, generateCommandId());
    heartbeat.start(ws, identity);
    return { socket, ws, identity };
  }

  return {
    now, rooms, tokens, connections, publisher, heartbeat, closeService, dispatcher, connect,
    advance: (milliseconds: number) => { time += milliseconds; },
  };
}

test("heartbeat timeout starts grace; host expires at 60 seconds and room stays active", async () => {
  const f = fixture();
  const host = await f.rooms.createRoom("Host", 2);
  const hostSocket = await f.connect(host);
  const guest = await f.rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
  const guestSocket = await f.connect(guest);
  hostSocket.socket.sent.length = 0;
  guestSocket.socket.sent.length = 0;

  f.advance(HEARTBEAT_TIMEOUT_MS - 1);
  await f.heartbeat.sweep();
  assert.equal((await f.rooms.getRoom(host.roomId)).occupancy.connected, 2);
  f.heartbeat.beat(guestSocket.ws, guestSocket.identity);
  f.advance(1);
  await f.heartbeat.sweep();
  let view = await f.rooms.getRoom(host.roomId);
  assert.equal(view.occupancy.temporarilyDisconnected, 1);
  assert.equal(view.occupancy.occupied, 2);
  assert.equal(view.hostParticipantId, host.participantId);
  assert.equal(hostSocket.socket.readyState, 3);
  assert.equal(f.heartbeat.activeTimers, 1);

  f.advance(59_999);
  await f.rooms.sweepExpired(host.roomId);
  assert.equal((await f.rooms.getRoom(host.roomId)).hostParticipantId, host.participantId);
  f.advance(1);
  await f.rooms.sweepExpired(host.roomId);
  view = await f.rooms.getRoom(host.roomId);
  assert.equal(view.hostParticipantId, guest.participantId);
  assert.equal(view.occupancy.occupied, 1);
  assert.ok(guestSocket.socket.sent.some((event) => event.type === "participant:left"));
  assert.ok(guestSocket.socket.sent.some((event) => event.type === "host:changed"));
  assert.equal(guestSocket.socket.sent.some((event) => event.type === "room:ended"), false);
  await assert.rejects(() => f.rooms.reconnectRoom(host.roomId, host.participantId, host.reconnectToken),
    (error: unknown) => error instanceof ApiError && error.code === "RECONNECT_EXPIRED");

  assert.equal(await f.closeService.closeRoom(host.roomId, "host_end"), true);
  assert.equal(guestSocket.socket.sent.at(-1)?.type, "room:ended");
  assert.equal(guestSocket.socket.readyState, 3);
  assert.equal(f.heartbeat.activeTimers, 0);
  assert.equal(f.rooms.activeTimerCount(), 0);
  assert.deepEqual(f.rooms.roomIds(), []);
});

test("accepted heartbeat command extends the socket deadline", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const bound = await f.connect(admission);
  f.advance(HEARTBEAT_TIMEOUT_MS - 1);
  const command: CommandEnvelope<"room:heartbeat"> = {
    commandId: generateCommandId(), type: "room:heartbeat",
    roomId: admission.roomId, participantId: admission.participantId, payload: {},
  };
  await f.dispatcher.handle(bound.ws, command, bound.identity);
  f.advance(1);
  await f.heartbeat.sweep();
  assert.equal((await f.rooms.getRoom(admission.roomId)).occupancy.connected, 1);
  f.advance(HEARTBEAT_TIMEOUT_MS - 1);
  await f.heartbeat.sweep();
  assert.equal((await f.rooms.getRoom(admission.roomId)).occupancy.temporarilyDisconnected, 1);
  await f.rooms.closeRoom(admission.roomId, "shutdown");
});

test("last participant grace expiry closes room once and revokes hashes", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  await f.connect(admission);
  f.advance(HEARTBEAT_TIMEOUT_MS);
  await f.heartbeat.sweep();
  assert.equal((await f.rooms.getRoom(admission.roomId)).occupancy.temporarilyDisconnected, 1);
  f.advance(60_000);
  await f.rooms.sweepExpired(admission.roomId);
  assert.deepEqual(f.rooms.roomIds(), []);
  assert.equal(f.rooms.activeTimerCount(), 0);
  assert.equal(f.heartbeat.activeTimers, 0);
  assert.equal(await f.closeService.closeRoom(admission.roomId, "last_participant_left"), false);
  await assert.rejects(() => f.rooms.getRoom(admission.roomId),
    (error: unknown) => error instanceof ApiError && error.code === "ROOM_NOT_FOUND");
  assert.throws(() => f.tokens.verifyInvite(admission.roomId, admission.inviteCredential),
    (error: unknown) => error instanceof ApiError && error.code === "INVITE_INVALID");
});

test("expired reconnect reservation does not shorten the 60-second grace window", async () => {
  const f = fixture();
  const host = await f.rooms.createRoom("Host", 2);
  await f.connect(host);
  const guest = await f.rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
  const bound = await f.connect(guest);
  await f.connections.close(bound.ws, f.rooms);
  bound.socket.close();
  const first = await f.rooms.reconnectRoom(host.roomId, guest.participantId, guest.reconnectToken);
  f.tokens.verifyParticipant(host.roomId, guest.participantId, 1, first.participantToken);
  f.advance(30_000);
  await f.rooms.sweepExpired(host.roomId);
  assert.equal((await f.rooms.getRoom(host.roomId)).occupancy.temporarilyDisconnected, 1);
  assert.throws(() => f.tokens.verifyParticipant(host.roomId, guest.participantId, 1, first.participantToken),
    (error: unknown) => error instanceof ApiError && error.code === "TOKEN_REPLAYED");
  const second = await f.rooms.reconnectRoom(host.roomId, guest.participantId, first.reconnectToken);
  assert.equal(second.connectionGeneration, 2);
  f.advance(30_000);
  await f.rooms.sweepExpired(host.roomId);
  assert.equal((await f.rooms.getRoom(host.roomId)).occupancy.occupied, 1);
  await assert.rejects(() => f.rooms.reconnectRoom(host.roomId, guest.participantId, second.reconnectToken),
    (error: unknown) => error instanceof ApiError && error.code === "RECONNECT_EXPIRED");
  await f.rooms.closeRoom(host.roomId, "shutdown");
});

test("host end command publishes room:ended before socket close and rejects later commands", async () => {
  const f = fixture();
  const host = await f.rooms.createRoom("Host", 2);
  const a = await f.connect(host);
  const guest = await f.rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
  const b = await f.connect(guest);
  a.socket.sent.length = 0;
  b.socket.sent.length = 0;
  const command: CommandEnvelope<"room:end-request"> = {
    commandId: generateCommandId(), type: "room:end-request",
    roomId: host.roomId, participantId: host.participantId, payload: {},
  };
  await f.dispatcher.handle(a.ws, command, a.identity);
  assert.equal(a.socket.sent.at(-1)?.type, "room:ended");
  assert.equal(b.socket.sent.at(-1)?.type, "room:ended");
  assert.equal(a.socket.readyState, 3);
  assert.equal(b.socket.readyState, 3);
  assert.equal(await f.closeService.closeRoom(host.roomId, "host_end"), false);
  assert.equal(f.rooms.activeTimerCount(), 0);
  assert.deepEqual(f.rooms.roomIds(), []);
  await assert.rejects(() => f.rooms.applyCommand(command, 0),
    (error: unknown) => error instanceof ApiError && error.code === "ROOM_NOT_FOUND");
});

test("last explicit leave closes the empty room with its own reason", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const bound = await f.connect(admission);
  bound.socket.sent.length = 0;
  const command: CommandEnvelope<"room:leave"> = {
    commandId: generateCommandId(), type: "room:leave",
    roomId: admission.roomId, participantId: admission.participantId, payload: {},
  };
  await f.dispatcher.handle(bound.ws, command, bound.identity);
  const ended = bound.socket.sent.find((event) => event.type === "room:ended");
  assert.deepEqual(ended?.payload, { reason: "last_participant_left" });
  assert.equal(bound.socket.readyState, 3);
  assert.deepEqual(f.rooms.roomIds(), []);
  assert.equal(f.rooms.activeTimerCount(), 0);
});

test("ending state rejects admission and commands while cleanup is in progress", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  await f.connect(admission);
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const entered = new Promise<void>((resolve) => { started = resolve; });
  f.rooms.setLifecycleHandlers({ onClosing: async () => { started(); await waiting; } });
  const closing = f.rooms.closeRoom(admission.roomId, "shutdown");
  await entered;
  await assert.rejects(() => f.rooms.joinRoom(admission.roomId, "Guest", admission.inviteCredential),
    (error: unknown) => error instanceof ApiError && error.code === "ROOM_ENDED");
  const command: CommandEnvelope<"room:heartbeat"> = {
    commandId: generateCommandId(), type: "room:heartbeat",
    roomId: admission.roomId, participantId: admission.participantId, payload: {},
  };
  await assert.rejects(() => f.rooms.applyCommand(command, 0),
    (error: unknown) => error instanceof ApiError && error.code === "ROOM_ENDED");
  release();
  assert.equal(await closing, true);
  assert.deepEqual(f.rooms.roomIds(), []);
  assert.equal(f.rooms.activeTimerCount(), 0);
  f.heartbeat.stopRoom(admission.roomId);
});

test("max duration broadcasts terminal reason and concurrent close is idempotent", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const bound = await f.connect(admission);
  bound.socket.sent.length = 0;
  f.advance(7_200_000);
  await f.rooms.sweepExpired(admission.roomId);
  const ended = bound.socket.sent.filter((event) => event.type === "room:ended");
  assert.equal(ended.length, 1);
  assert.deepEqual(ended[0]?.payload, { reason: "max_duration" });
  assert.equal(bound.socket.readyState, 3);
  assert.deepEqual(f.rooms.roomIds(), []);
  assert.equal(f.rooms.activeTimerCount(), 0);

  const next = await f.rooms.createRoom("Next", 2);
  const nextSocket = await f.connect(next);
  const results = await Promise.all([
    f.closeService.closeRoom(next.roomId, "shutdown"),
    f.closeService.closeRoom(next.roomId, "shutdown"),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(nextSocket.socket.sent.filter((event) => event.type === "room:ended").length, 1);
  assert.equal(f.rooms.activeTimerCount(), 0);
  assert.equal(f.heartbeat.activeTimers, 0);
});

test("provider cleanup settles failures, releases sockets and does not repeat", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const bound = await f.connect(room);
  const track = {
    publicationId: "publication-1", source: "camera" as const, trackName: "camera" as const,
    providerSessionId: "session-1", state: "published" as const, enabled: true, generation: 0,
  };
  const calls: string[] = [];
  let callback: ((notice: RoomCloseNotice) => Promise<void>) | undefined;
  const fakeRooms = {
    setLifecycleHandlers(handlers: { onClosing?: (notice: RoomCloseNotice) => Promise<void> }) {
      callback = handlers.onClosing;
    },
  } as unknown as RoomStore;
  new RoomCloseService(fakeRooms, f.connections, f.publisher, f.heartbeat, {
    closeTrack: async () => { calls.push("track"); throw new Error("provider failed"); },
    closeSession: async () => { calls.push("session"); },
  });
  assert.ok(callback);
  const originalError = console.error;
  console.error = () => undefined;
  try {
    await callback({
      roomId: room.roomId, reason: "provider_failure", deferred: true, event: null,
      tracks: [track], screenShareLease: null,
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(calls, ["track", "session"]);
  assert.equal(bound.socket.readyState, 3);
  await f.rooms.closeRoom(room.roomId, "shutdown");
});
