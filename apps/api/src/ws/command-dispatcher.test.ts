import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { generateCommandId, generateEventId, generateParticipantId, type RoomId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { EventEnvelope } from "@voxa/contracts/events";
import type { ScreenShareLease } from "@voxa/contracts/room";
import type { WebSocket } from "ws";
import { RoomStore, type AdmissionResult } from "../rooms/store.js";
import { SnapshotService } from "../rooms/snapshot-service.js";
import { TokenStore } from "../tokens/store.js";
import { CommandDispatcher } from "./command-dispatcher.js";
import { ConnectionManager, type SocketIdentity } from "./connection-manager.js";
import { EventPublisher } from "./event-publisher.js";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: EventEnvelope[] = [];

  send(value: string): void { this.sent.push(JSON.parse(value) as EventEnvelope); }
  close(): void { this.readyState = 3; this.emit("close"); }
  asWebSocket(): WebSocket { return this as unknown as WebSocket; }
}

function fixture(now: () => number = Date.now) {
  const tokens = new TokenStore({ now });
  const rooms = new RoomStore({ tokens, now, maxActiveRooms: 10 });
  const connections = new ConnectionManager();
  const publisher = new EventPublisher(connections, new SnapshotService(rooms));
  const dispatcher = new CommandDispatcher(rooms, connections, publisher);
  const media = { iceServers: [], appId: "test",
    publishSessionData: { sessionId: "fixture-publish" },
    receiveSessionData: { sessionId: "fixture-receive" } };

  async function connect(
    admission: AdmissionResult,
    kind: "room:join" | "room:reconnect" = "room:join",
  ) {
    const socket = new FakeSocket();
    const identity: SocketIdentity = {
      roomId: admission.roomId,
      participantId: admission.participantId,
      generation: admission.connectionGeneration,
    };
    const ws = socket.asWebSocket();
    connections.add(ws, identity, admission.participantToken);
    publisher.beginCutover(ws, admission.roomId);
    const completion = await rooms.completeBootstrap(
      admission.roomId, admission.participantId, admission.connectionGeneration,
      admission.participantToken, kind,
    );
    assert.equal(connections.bind(ws, completion.snapshot.roomRevision), true);
    await publisher.completeCutover(ws, completion, media, generateCommandId());
    socket.sent.length = 0;
    return { socket, identity, ws };
  }
  return { rooms, connections, publisher, dispatcher, connect };
}

function heartbeat(identity: SocketIdentity, expectedRoomRevision?: number): CommandEnvelope<"room:heartbeat"> {
  return {
    commandId: generateCommandId(),
    type: "room:heartbeat",
    roomId: identity.roomId,
    participantId: identity.participantId,
    ...(expectedRoomRevision === undefined ? {} : { expectedRoomRevision }),
    payload: {},
  };
}

test("concurrent commands serialize; stale expectedRoomRevision gets a conflict ack", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const { socket, identity, ws } = await f.connect(admission);
  const before = await f.rooms.getRoom(identity.roomId);
  const first = heartbeat(identity, before.roomRevision);
  const second = heartbeat(identity, before.roomRevision);
  await Promise.all([
    f.dispatcher.handle(ws, first, identity),
    f.dispatcher.handle(ws, second, identity),
  ]);
  const after = await f.rooms.getRoom(identity.roomId);
  assert.equal(after.roomRevision, before.roomRevision + 1);
  const acks = socket.sent.filter((event) => event.type === "command:ack");
  assert.equal(acks.length, 2);
  assert.equal((acks[0].payload as any).ok, true);
  assert.equal((acks[1].payload as any).ok, false);
  assert.equal((acks[1].payload as any).error.code, "REVISION_CONFLICT");
  assert.ok(acks[0].eventSequence < acks[1].eventSequence);
  socket.sent.length = 0;
  await f.dispatcher.handle(ws, second, identity);
  assert.deepEqual(socket.sent, [acks[1]]);
  assert.equal((await f.rooms.getRoom(identity.roomId)).roomRevision, after.roomRevision);
});

test("duplicate commandId and clientMessageId return original result without another mutation", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const { socket, identity, ws } = await f.connect(admission);
  const chat: CommandEnvelope<"chat:send"> = {
    commandId: generateCommandId(),
    type: "chat:send",
    roomId: identity.roomId,
    participantId: identity.participantId,
    clientMessageId: "client-1",
    payload: { text: "hello" },
  };
  await f.dispatcher.handle(ws, chat, identity);
  const firstAck = socket.sent.find((event) => event.type === "command:ack");
  assert.ok(firstAck);
  const revision = (await f.rooms.getRoom(identity.roomId)).roomRevision;
  socket.sent.length = 0;
  await f.dispatcher.handle(ws, chat, identity);
  assert.deepEqual(socket.sent, [firstAck]);
  assert.equal((await f.rooms.getRoom(identity.roomId)).roomRevision, revision);
  socket.sent.length = 0;
  await f.dispatcher.handle(ws, { ...chat, payload: { text: "changed" } }, identity);
  assert.deepEqual(socket.sent, [firstAck]);
  assert.equal((await f.rooms.getRoom(identity.roomId)).roomRevision, revision);
  socket.sent.length = 0;
  await f.dispatcher.handle(ws, { ...chat, commandId: generateCommandId() }, identity);
  assert.deepEqual(socket.sent, [firstAck]);
  assert.equal((await f.rooms.getRoom(identity.roomId)).roomRevision, revision);
  assert.equal((await f.rooms.readSnapshot(identity.roomId)).chat.messages.length, 1);
});

test("broadcast reaches current members of its room only", async () => {
  const f = fixture();
  const firstRoom = await f.rooms.createRoom("A", 2);
  const secondRoom = await f.rooms.createRoom("B", 2);
  const a = await f.connect(firstRoom);
  const b = await f.connect(secondRoom);
  const reaction: CommandEnvelope<"reaction:send"> = {
    commandId: generateCommandId(), type: "reaction:send",
    roomId: a.identity.roomId, participantId: a.identity.participantId,
    payload: { reaction: "heart" },
  };
  await f.dispatcher.handle(a.ws, reaction, a.identity);
  assert.ok(a.socket.sent.some((event) => event.type === "reaction:received"));
  assert.equal(b.socket.sent.length, 0);
  await f.dispatcher.handle(b.ws, reaction, a.identity);
  assert.equal(b.socket.sent.length, 0);
  assert.equal((await f.rooms.getRoom(secondRoom.roomId)).roomRevision, 2);
});

test("another room member receives public events after a private bootstrap cutover", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  assert.ok(host.socket.sent.some((event) => event.type === "room:snapshot"));
  assert.ok(!host.socket.sent.some((event) => event.type === "media:bootstrap"));
  host.socket.sent.length = 0;
  guest.socket.sent.length = 0;
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "reaction:send", roomId: room.roomId,
    participantId: host.identity.participantId, payload: { reaction: "heart" },
  }, host.identity);
  assert.deepEqual(guest.socket.sent.map((event) => event.type), ["command:ack", "reaction:received"]);
  assert.equal(guest.socket.sent[1].eventSequence, guest.socket.sent[0].eventSequence + 1);
});

test("participant loses event access immediately after leave", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  host.socket.sent.length = 0;
  guest.socket.sent.length = 0;
  await f.dispatcher.handle(guest.ws, {
    commandId: generateCommandId(), type: "room:leave", roomId: room.roomId,
    participantId: guest.identity.participantId, payload: {},
  }, guest.identity);
  assert.equal(guest.socket.readyState, 3);
  assert.equal((await f.rooms.getRoom(room.roomId)).occupancy.occupied, 1);
  const guestCount = guest.socket.sent.length;
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "reaction:send", roomId: room.roomId,
    participantId: host.identity.participantId, payload: { reaction: "like" },
  }, host.identity);
  assert.equal(guest.socket.sent.length, guestCount);
  assert.ok(host.socket.sent.some((event) => event.type === "reaction:received"));
});

test("another participant cannot replay a commandId to read its original result", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  host.socket.sent.length = 0;
  guest.socket.sent.length = 0;
  const commandId = generateCommandId();
  await f.dispatcher.handle(host.ws, {
    commandId, type: "room:heartbeat", roomId: room.roomId,
    participantId: host.identity.participantId, payload: {},
  }, host.identity);
  const revision = (await f.rooms.getRoom(room.roomId)).roomRevision;
  guest.socket.sent.length = 0;
  await f.dispatcher.handle(guest.ws, {
    commandId, type: "room:heartbeat", roomId: room.roomId,
    participantId: guest.identity.participantId, payload: {},
  }, guest.identity);
  assert.equal((guest.socket.sent.at(-1)?.payload as any).error.code, "INVALID_TOKEN");
  assert.equal((await f.rooms.getRoom(room.roomId)).roomRevision, revision);
});

test("host transfer is authorized inside the same command path", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  host.socket.sent.length = 0;
  guest.socket.sent.length = 0;
  const before = await f.rooms.getRoom(room.roomId);
  await f.dispatcher.handle(guest.ws, {
    commandId: generateCommandId(), type: "host:transfer-request", roomId: room.roomId,
    participantId: guest.identity.participantId,
    payload: { targetParticipantId: host.identity.participantId },
  }, guest.identity);
  assert.equal((guest.socket.sent.at(-1)?.payload as any).error.code, "NOT_HOST");
  assert.equal((await f.rooms.getRoom(room.roomId)).roomRevision, before.roomRevision);
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "host:transfer-request", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { targetParticipantId: guest.identity.participantId, role: "host" },
  } as unknown as CommandEnvelope, host.identity);
  assert.equal((host.socket.sent.at(-1)?.payload as any).error.code, "INVALID_REQUEST");
  assert.equal((await f.rooms.getRoom(room.roomId)).hostParticipantId, host.identity.participantId);
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "host:transfer-request", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { targetParticipantId: guest.identity.participantId },
  }, host.identity);
  assert.equal((await f.rooms.getRoom(room.roomId)).hostParticipantId, guest.identity.participantId);
  assert.ok(guest.socket.sent.some((event) => event.type === "host:changed"));
});

test("host transfer rate limit returns a nested WSS error", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  for (let attempt = 0; attempt < 3; attempt++) {
    await f.dispatcher.handle(host.ws, {
      commandId: generateCommandId(), type: "host:transfer-request", roomId: room.roomId,
      participantId: host.identity.participantId,
      payload: { targetParticipantId: generateParticipantId() },
    }, host.identity);
    assert.equal((host.socket.sent.at(-1)?.payload as any).error.code, "TARGET_NOT_CONNECTED");
  }
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "host:transfer-request", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { targetParticipantId: guest.identity.participantId },
  }, host.identity);
  const error = (host.socket.sent.at(-1)?.payload as any).error;
  assert.equal(error.code, "RATE_LIMITED");
  assert.ok(error.retryAfterMs > 0 && error.retryAfterMs <= 60_000);
  assert.equal((await f.rooms.getRoom(room.roomId)).hostParticipantId, host.identity.participantId);
});

test("rate-limited WSS command can retry with the same commandId after refill", async () => {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const f = fixture(() => now);
  const room = await f.rooms.createRoom("Host", 2);
  try {
    const host = await f.connect(room);
    const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
    const guest = await f.connect(guestAdmission);
    for (let i = 0; i < 10; i++) {
      await f.dispatcher.handle(host.ws, {
        commandId: generateCommandId(), type: "chat:send", roomId: room.roomId,
        participantId: host.identity.participantId, clientMessageId: String(i),
        payload: { text: "message" },
      }, host.identity);
    }
    const retry: CommandEnvelope<"chat:send"> = {
      commandId: generateCommandId(), type: "chat:send", roomId: room.roomId,
      participantId: host.identity.participantId, clientMessageId: "retry",
      payload: { text: "after refill" },
    };
    await f.dispatcher.handle(host.ws, retry, host.identity);
    assert.equal((host.socket.sent.at(-1)?.payload as any).error.code, "RATE_LIMITED");
    now += 2_000;
    await f.dispatcher.handle(host.ws, retry, host.identity);
    assert.equal((await f.rooms.readSnapshot(room.roomId)).chat.messages.length, 11);
    assert.ok(guest.socket.sent.some((event) => event.type === "chat:message" &&
      (event.payload as any).text === "after refill"));
  } finally {
    await f.rooms.closeRoom(room.roomId, "host_end");
  }
});

test("screen claim is private until provider ack and stale release cannot clear a newer claim", async () => {
  const f = fixture();
  const room = await f.rooms.createRoom("Host", 2);
  const host = await f.connect(room);
  const guestAdmission = await f.rooms.joinRoom(room.roomId, "Guest", room.inviteCredential);
  const guest = await f.connect(guestAdmission);
  host.socket.sent.length = 0;
  guest.socket.sent.length = 0;
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "screen-share:claim", roomId: room.roomId,
    participantId: host.identity.participantId, payload: { trackNames: ["screen", "screen_audio"] },
  }, host.identity);
  const claimAck = host.socket.sent.at(-1)!;
  assert.equal(claimAck.type, "command:ack");
  const first = (claimAck.payload as { result: ScreenShareLease }).result;
  assert.equal(first.state, "reserved");
  assert.equal(guest.socket.sent.some((event) => event.type === "screen-share:started"), false);
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "media:state", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { trackName: "screen", source: "screen", state: "published", enabled: true },
  }, host.identity);
  assert.equal((host.socket.sent.at(-1)?.payload as any).error.code, "INVALID_REQUEST");
  assert.equal(guest.socket.sent.some((event) => event.type === "screen-share:started"), false);
  await f.dispatcher.handle(guest.ws, {
    commandId: generateCommandId(), type: "screen-share:claim", roomId: room.roomId,
    participantId: guest.identity.participantId, payload: {},
  }, guest.identity);
  assert.equal((guest.socket.sent.at(-1)?.payload as any).error.code, "SCREEN_SHARE_BUSY");
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "screen-share:release", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { claimId: first.claimId, generation: first.generation,
      connectionGeneration: first.connectionGeneration },
  }, host.identity);
  assert.ok(guest.socket.sent.some((event) => event.type === "screen-share:stopped"));
  await f.dispatcher.handle(guest.ws, {
    commandId: generateCommandId(), type: "screen-share:claim", roomId: room.roomId,
    participantId: guest.identity.participantId, payload: {},
  }, guest.identity);
  const second = (guest.socket.sent.at(-1)?.payload as { result: ScreenShareLease }).result;
  assert.equal(second.generation, first.generation + 1);
  await f.dispatcher.handle(host.ws, {
    commandId: generateCommandId(), type: "screen-share:release", roomId: room.roomId,
    participantId: host.identity.participantId,
    payload: { claimId: first.claimId, generation: first.generation,
      connectionGeneration: first.connectionGeneration },
  }, host.identity);
  assert.equal(((host.socket.sent.at(-1)?.payload as { result: { released: boolean } }).result).released, false);
  await f.dispatcher.handle(guest.ws, {
    commandId: generateCommandId(), type: "screen-share:claim", roomId: room.roomId,
    participantId: guest.identity.participantId, payload: {},
  }, guest.identity);
  assert.equal((guest.socket.sent.at(-1)?.payload as any).error.code, "SCREEN_SHARE_BUSY");
});

test("sequence gap sends a fresh snapshot before the next room event", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const { socket, identity } = await f.connect(admission);
  await f.rooms.allocateEvent(identity.roomId);
  await f.rooms.allocateEvent(identity.roomId);
  const version = await f.rooms.allocateEvent(identity.roomId);
  const event: EventEnvelope<"reaction:received"> = {
    eventId: generateEventId(), eventSequence: version.eventSequence,
    roomRevision: version.roomRevision, type: "reaction:received",
    roomId: identity.roomId, createdAt: new Date().toISOString(),
    payload: { participantId: identity.participantId, reaction: "like" },
  };
  await f.publisher.broadcast([event]);
  assert.equal(socket.sent[0]?.type, "room:snapshot");
  assert.equal(socket.sent[0]?.payload && (socket.sent[0].payload as any).lastEventSequence,
    version.eventSequence);
});

test("snapshot cutover buffers newer events until snapshot and media bootstrap are sent", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const socket = new FakeSocket();
  const ws = socket.asWebSocket();
  const identity: SocketIdentity = {
    roomId: admission.roomId, participantId: admission.participantId, generation: 0,
  };
  f.connections.add(ws, identity, admission.participantToken);
  f.publisher.beginCutover(ws, admission.roomId);
  const completion = await f.rooms.completeBootstrap(
    admission.roomId, admission.participantId, 0, admission.participantToken, "room:join",
  );
  f.connections.bind(ws, completion.snapshot.roomRevision);
  const ackVersion = await f.rooms.allocateEvent(admission.roomId);
  await f.publisher.ack(ws, {
    eventId: generateEventId(), eventSequence: ackVersion.eventSequence,
    roomRevision: ackVersion.roomRevision, type: "command:ack",
    roomId: admission.roomId, commandId: generateCommandId(),
    createdAt: new Date().toISOString(), payload: { ok: true },
  }, true);
  const version = await f.rooms.allocateEvent(admission.roomId);
  await f.publisher.broadcast([{
    eventId: generateEventId(), eventSequence: version.eventSequence,
    roomRevision: version.roomRevision, type: "reaction:received",
    roomId: admission.roomId, createdAt: new Date().toISOString(),
    payload: { participantId: admission.participantId, reaction: "heart" },
  }]);
  assert.equal(socket.sent.length, 0);
  await f.publisher.completeCutover(ws, completion,
    { iceServers: [], appId: "test",
      publishSessionData: { sessionId: "fixture-publish" },
      receiveSessionData: { sessionId: "fixture-receive" } }, generateCommandId());
  assert.deepEqual(socket.sent.map((event) => event.type), [
    "room:snapshot", "media:bootstrap", "command:ack", "reaction:received",
  ]);
  assert.equal(socket.sent[3].eventSequence, socket.sent[2].eventSequence + 1);
});

test("snapshot read model excludes credentials and internal socket state", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  await f.connect(admission);
  const snapshot = await new SnapshotService(f.rooms).read(admission.roomId);
  assert.deepEqual(Object.keys(snapshot).sort(), [
    "schemaVersion", "roomRevision", "lastEventSequence", "room", "participants", "publications", "chat",
  ].sort());
  assert.equal(snapshot.participants[0].state, "connected");
  const serialized = JSON.stringify(snapshot);
  for (const secret of [admission.inviteCredential, admission.participantToken,
    admission.reconnectToken]) assert.ok(!serialized.includes(secret));
  assert.doesNotMatch(serialized, /tokenHash|socketBinding|App Secret|turnKey/);
});
