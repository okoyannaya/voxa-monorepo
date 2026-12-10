import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { generateCommandId } from "@voxa/contracts/ids";
import type { EventEnvelope, IceServer, MediaBootstrapPayload } from "@voxa/contracts/events";
import type { NestedError } from "@voxa/contracts/errors";
import type { WebSocket } from "ws";
import { serializeError } from "../errors/serialize.js";
import { RoomStore } from "../rooms/store.js";
import { SnapshotService } from "../rooms/snapshot-service.js";
import { TokenStore } from "../tokens/store.js";
import { BootstrapGate } from "../ws/bootstrap-gate.js";
import { ConnectionManager } from "../ws/connection-manager.js";
import { EventPublisher } from "../ws/event-publisher.js";
import { CloudflareConnectionApi } from "./cloudflare-connection-api.js";
import { MediaBootstrapService } from "./media-bootstrap-service.js";
import { SessionService } from "./session-service.js";

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly sent: EventEnvelope[] = [];

  send(value: string): void { this.sent.push(JSON.parse(value) as EventEnvelope); }
  close(): void { this.readyState = 3; this.emit("close"); }
  asWebSocket(): WebSocket { return this as unknown as WebSocket; }
}

function bootstrapCommand(type: string, roomId: string, participantId: string, token: string): string {
  return JSON.stringify({
    commandId: generateCommandId(), type, roomId, participantId,
    payload: { bootstrapToken: token },
  });
}

function fixture() {
  const tokens = new TokenStore();
  const rooms = new RoomStore({ tokens, maxActiveRooms: 10 });
  const appSecret = randomUUID();
  const turnApiToken = randomUUID();
  const providerDiagnostic = randomUUID();
  let sfuCalls = 0;
  let turnCalls = 0;
  const api = new CloudflareConnectionApi({
    appId: "public-app", appSecret,
    fetchImpl: async () => new Response(JSON.stringify({ sessionId: `sfu-session-${++sfuCalls}` }), {
      headers: { "content-type": "application/json" },
    }),
  });
  const sessions = new SessionService(api, api.appId);
  const turn = {
    getIceServers: async () => {
      turnCalls++;
      return [{ urls: ["stun:stun.example:3478", "turns:turn.example:443?transport=tcp"],
        username: "turn-user", credential: "turn-password",
        apiToken: turnApiToken, diagnostic: providerDiagnostic }] as unknown as IceServer[];
    },
  };
  const media = new MediaBootstrapService({ rooms, sessions, turn });
  return { tokens, rooms, sessions, media, appSecret, turnApiToken, providerDiagnostic,
    sfuCalls: () => sfuCalls, turnCalls: () => turnCalls };
}

test("only an active connected participant with matching generation can build media payload", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const identity = { roomId: admission.roomId, participantId: admission.participantId,
    generation: admission.connectionGeneration };
  try {
    await assert.rejects(() => f.media.getMediaBootstrap(identity),
      (error: unknown) => serializeError(error).error.code === "INVALID_TOKEN");
    assert.equal(f.sfuCalls(), 0);
    assert.equal(f.turnCalls(), 0);
    await f.rooms.completeBootstrap(admission.roomId, admission.participantId,
      admission.connectionGeneration, admission.participantToken, "room:join");
    await assert.rejects(() => f.media.getMediaBootstrap({ ...identity, generation: 1 }),
      (error: unknown) => serializeError(error).error.code === "INVALID_TOKEN");
    assert.equal(f.sfuCalls(), 0);
    const payload = await f.media.getMediaBootstrap(identity);
    assert.deepEqual(Object.keys(payload).sort(),
      ["appId", "iceServers", "publishSessionData", "receiveSessionData"].sort());
    assert.equal(payload.appId, "public-app");
    assert.deepEqual(payload.publishSessionData, { sessionId: "sfu-session-1" });
    assert.deepEqual(payload.receiveSessionData, { sessionId: "sfu-session-2" });
    assert.deepEqual(payload.iceServers, [{
      urls: ["stun:stun.example:3478", "turns:turn.example:443?transport=tcp"],
      username: "turn-user", credential: "turn-password",
    }]);
    const serialized = JSON.stringify(payload);
    for (const secret of [f.appSecret, f.turnApiToken, f.providerDiagnostic,
      admission.inviteCredential, admission.participantToken]) {
      assert.equal(serialized.includes(secret), false);
    }
  } finally {
    await f.rooms.closeRoom(admission.roomId, "host_end");
  }
});

test("authorization is checked again after TURN finishes", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const identity = { roomId: admission.roomId, participantId: admission.participantId,
    generation: admission.connectionGeneration };
  await f.rooms.completeBootstrap(admission.roomId, admission.participantId,
    admission.connectionGeneration, admission.participantToken, "room:join");
  let release!: (servers: IceServer[]) => void;
  let started!: () => void;
  const called = new Promise<void>((resolve) => { started = resolve; });
  const media = new MediaBootstrapService({
    rooms: f.rooms, sessions: f.sessions,
    turn: { getIceServers: () => new Promise<IceServer[]>((resolve) => {
      release = resolve;
      started();
    }) },
  });
  try {
    const pending = media.getMediaBootstrap(identity);
    await called;
    await f.rooms.markDisconnected(admission.roomId, admission.participantId,
      admission.connectionGeneration);
    release([{ urls: "stun:stun.example:3478" }]);
    await assert.rejects(() => pending,
      (error: unknown) => serializeError(error).error.code === "INVALID_TOKEN");
    assert.equal(f.sfuCalls(), 0);
  } finally {
    await f.rooms.closeRoom(admission.roomId, "host_end");
  }
});

test("WSS sends one private media event after the snapshot and none on invalid bootstrap", async () => {
  const f = fixture();
  const connections = new ConnectionManager();
  const publisher = new EventPublisher(connections, new SnapshotService(f.rooms));
  const gate = new BootstrapGate({
    rooms: f.rooms, connections, publisher,
    getMediaBootstrap: f.media.getMediaBootstrap,
  });
  const admission = await f.rooms.createRoom("Host", 2);
  const identity = { roomId: admission.roomId, participantId: admission.participantId,
    generation: admission.connectionGeneration };
  const unauthorized = new FakeSocket();
  const unauthorizedWs = unauthorized.asWebSocket();
  connections.add(unauthorizedWs, identity, admission.inviteCredential);
  const socket = new FakeSocket();
  const ws = socket.asWebSocket();
  connections.add(ws, identity, admission.participantToken);
  try {
    await gate.handle(unauthorizedWs, Buffer.from(bootstrapCommand("room:join",
      admission.roomId, admission.participantId, admission.participantToken)));
    assert.equal(unauthorized.sent[0]?.type, "error");
    assert.equal(unauthorized.sent.some((event) => event.type === "media:bootstrap"), false);
    assert.equal(f.turnCalls(), 0);
    assert.equal(f.sfuCalls(), 0);
    await gate.handle(ws, Buffer.from(bootstrapCommand("room:join",
      admission.roomId, admission.participantId, "wrong")));
    assert.equal((socket.sent[0]?.payload as NestedError).error.code, "INVALID_TOKEN");
    assert.equal(f.turnCalls(), 0);
    assert.equal(f.sfuCalls(), 0);
    await gate.handle(ws, Buffer.from(bootstrapCommand("room:join",
      admission.roomId, admission.participantId, admission.participantToken)));
    const snapshot = socket.sent[1]!;
    const media = socket.sent[2]!;
    assert.equal(snapshot.type, "room:snapshot");
    assert.equal(media.type, "media:bootstrap");
    assert.ok(media.eventSequence > snapshot.eventSequence);
    assert.equal((media.payload as MediaBootstrapPayload).appId, "public-app");
    assert.equal(f.turnCalls(), 1);
    assert.equal(f.sfuCalls(), 2);
    await gate.handle(ws, Buffer.from(bootstrapCommand("room:join",
      admission.roomId, admission.participantId, admission.participantToken)));
    const repeated = socket.sent[3]!;
    assert.equal(repeated.type, "error");
    assert.equal((repeated.payload as NestedError).error.code, "ALREADY_BOOTSTRAPPED");
    assert.equal(socket.sent.filter((event) => event.type === "media:bootstrap").length, 1);
    const serialized = JSON.stringify(media);
    for (const secret of [f.appSecret, f.turnApiToken, f.providerDiagnostic,
      admission.inviteCredential, admission.participantToken]) {
      assert.equal(serialized.includes(secret), false);
    }
  } finally {
    unauthorized.close();
    socket.close();
    await f.rooms.closeRoom(admission.roomId, "host_end");
  }
});

test("TURN or SFU preparation failure is SFU_UNAVAILABLE without closing the room", async () => {
  const f = fixture();
  const admission = await f.rooms.createRoom("Host", 2);
  const identity = { roomId: admission.roomId, participantId: admission.participantId,
    generation: admission.connectionGeneration };
  await f.rooms.completeBootstrap(admission.roomId, admission.participantId,
    admission.connectionGeneration, admission.participantToken, "room:join");
  const failed = new MediaBootstrapService({
    rooms: f.rooms, sessions: f.sessions,
    turn: { getIceServers: async () => { throw new Error(f.turnApiToken); } },
  });
  try {
    const error = await failed.getMediaBootstrap(identity).then(() => null, (reason: unknown) => reason);
    assert.deepEqual(serializeError(error), {
      error: { code: "SFU_UNAVAILABLE", message: "Media service unavailable" },
    });
    assert.equal(JSON.stringify(error).includes(f.turnApiToken), false);
    const room = await f.rooms.getRoom(admission.roomId);
    assert.equal(room.status, "active");
    assert.equal(room.hostParticipantId, admission.participantId);
    assert.equal(room.participants[0]?.state, "connected");
    assert.equal(f.sfuCalls(), 0);

    const unavailableApi = new CloudflareConnectionApi({
      appId: "public-app", appSecret: f.appSecret,
      fetchImpl: async () => new Response(JSON.stringify({ error: f.appSecret }), { status: 503 }),
      sleep: async () => undefined,
    });
    const unavailable = new MediaBootstrapService({
      rooms: f.rooms,
      sessions: new SessionService(unavailableApi, unavailableApi.appId),
      turn: { getIceServers: async () => [{ urls: "stun:stun.example:3478" }] },
    });
    const sfuError = await unavailable.getMediaBootstrap(identity).then(
      () => null, (reason: unknown) => reason,
    );
    assert.equal(serializeError(sfuError).error.code, "SFU_UNAVAILABLE");
    assert.equal(JSON.stringify(sfuError).includes(f.appSecret), false);
    assert.equal((await f.rooms.getRoom(admission.roomId)).status, "active");
  } finally {
    await f.rooms.closeRoom(admission.roomId, "host_end");
  }
});
