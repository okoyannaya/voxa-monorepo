import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";
import { generateCommandId, generateRoomId } from "@voxa/contracts/ids";
import WebSocket from "ws";
import { RoomStore } from "../rooms/store.js";
import { TokenStore } from "../tokens/store.js";
import { attachSocketServer } from "./socket-server.js";

const origin = "https://app.example";

async function fixture(withMedia = true) {
  const tokens = new TokenStore();
  const rooms = new RoomStore({ tokens, maxActiveRooms: 10 });
  const server = createServer();
  let mediaCalls = 0;
  const wsServer = attachSocketServer(server, {
    appOrigin: origin,
    rooms,
    tokens,
    getMediaBootstrap: withMedia ? async () => {
      mediaCalls++;
      return { iceServers: [], appId: "test-app",
        publishSessionData: { sessionId: "fixture-publish" },
        receiveSessionData: { sessionId: "fixture-receive" } };
    } : undefined,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  return {
    rooms,
    mediaCalls: () => mediaCalls,
    url: (roomId: string, participantId: string, generation = 0) =>
      `ws://127.0.0.1:${port}/ws?roomId=${roomId}&participantId=${participantId}&generation=${generation}`,
    close: async () => {
      for (const client of wsServer.clients) client.terminate();
      await new Promise<void>((resolve) => wsServer.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function command(type: string, roomId: string, participantId: string, bootstrapToken?: string) {
  return JSON.stringify({
    commandId: generateCommandId(),
    type,
    roomId,
    participantId,
    payload: bootstrapToken ? { bootstrapToken } : {},
  });
}

async function open(url: string, token: string, requestOrigin = origin): Promise<WebSocket> {
  const socket = new WebSocket(url, ["voxa-bootstrap", `voxa-token.${token}`], { origin: requestOrigin });
  await once(socket, "open");
  return socket;
}

async function rejected(url: string, token: string, requestOrigin = origin): Promise<string> {
  const socket = new WebSocket(url, ["voxa-bootstrap", `voxa-token.${token}`], { origin: requestOrigin });
  return new Promise((resolve, reject) => {
    socket.once("open", () => { socket.terminate(); reject(new Error("Unexpected WSS upgrade")); });
    socket.once("error", (error) => resolve(error.message));
  });
}

function messageQueue(socket: WebSocket) {
  const queued: unknown[] = [];
  const waiters: Array<(message: any) => void> = [];
  socket.on("message", (data) => {
    const parsed: unknown = JSON.parse(data.toString());
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queued.push(parsed);
  });
  return {
    next: () => queued.length > 0 ? Promise.resolve(queued.shift() as any) :
      new Promise<any>((resolve) => waiters.push(resolve)),
  };
}

test("pending socket rejects an ordinary first command without changing room state", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const socket = await open(network.url(admission.roomId, admission.participantId), admission.participantToken);
    const messages = messageQueue(socket);
    const before = await network.rooms.getRoom(admission.roomId);
    socket.send(command("room:heartbeat", admission.roomId, admission.participantId));
    const error = await messages.next();
    assert.equal(error.type, "error");
    assert.deepEqual(error.payload.error.code, "BOOTSTRAP_REQUIRED");
    assert.deepEqual((await network.rooms.getRoom(admission.roomId)).occupancy, before.occupancy);
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision);
    assert.equal(network.mediaCalls(), 0);

    socket.send(command("room:join", admission.roomId, admission.participantId, admission.participantToken));
    const snapshot = await messages.next();
    const media = await messages.next();
    assert.equal(snapshot.type, "room:snapshot");
    assert.equal(snapshot.payload.participants[0].state, "connected");
    assert.equal(media.type, "media:bootstrap");
    assert.equal(media.payload.appId, "test-app");
    assert.equal(network.mediaCalls(), 1);
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.connected, 1);

    socket.send(command("room:join", admission.roomId, admission.participantId, admission.participantToken));
    const repeated = await messages.next();
    assert.equal(repeated.type, "error");
    assert.equal(repeated.payload.error.code, "ALREADY_BOOTSTRAPPED");
  } finally {
    await network.close();
  }
});

test("wrong bootstrap token, kind and IDs do not consume reservation", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const socket = await open(network.url(admission.roomId, admission.participantId), admission.participantToken);
    const messages = messageQueue(socket);
    const before = await network.rooms.getRoom(admission.roomId);
    socket.send(command("room:join", admission.roomId, admission.participantId, "wrong"));
    assert.equal((await messages.next()).payload.error.code, "INVALID_TOKEN");
    socket.send(command("room:reconnect", admission.roomId, admission.participantId, admission.participantToken));
    assert.equal((await messages.next()).payload.error.code, "TOKEN_REPLAYED");
    socket.send(command("room:join", generateRoomId(), admission.participantId, admission.participantToken));
    assert.equal((await messages.next()).payload.error.code, "INVALID_TOKEN");
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision);
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.joining, 1);
    assert.equal(network.mediaCalls(), 0);
  } finally {
    await network.close();
  }
});

test("upgrade rejects wrong origin, generation and room binding", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const otherRoom = await network.rooms.createRoom("Other host", 2);
    assert.match(await rejected(network.url(admission.roomId, admission.participantId),
      admission.participantToken, "https://evil.example"), /403/);
    assert.match(await rejected(network.url(admission.roomId, admission.participantId, 1),
      admission.participantToken), /401/);
    assert.match(await rejected(network.url(generateRoomId(), admission.participantId),
      admission.participantToken), /404/);
    assert.match(await rejected(network.url(otherRoom.roomId, admission.participantId),
      admission.participantToken), /401/);
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.joining, 1);
  } finally {
    await network.close();
  }
});

test("two pending sockets cannot consume one reservation twice", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const url = network.url(admission.roomId, admission.participantId);
    const first = await open(url, admission.participantToken);
    const second = await open(url, admission.participantToken);
    const firstMessages = messageQueue(first);
    const secondMessages = messageQueue(second);
    const before = await network.rooms.getRoom(admission.roomId);
    const bootstrap = command("room:join", admission.roomId, admission.participantId, admission.participantToken);
    first.send(bootstrap);
    second.send(bootstrap);
    const replies = [await firstMessages.next(), await secondMessages.next()];
    assert.deepEqual(replies.map((reply) => reply.type).sort(), ["error", "room:snapshot"]);
    assert.equal(replies.find((reply) => reply.type === "error")?.payload.error.code, "TOKEN_REPLAYED");
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision + 1);
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.connected, 1);
    assert.equal(network.mediaCalls(), 1);
  } finally {
    await network.close();
  }
});

test("reconnect socket must use its rotated generation and reconnect command", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const first = await open(network.url(admission.roomId, admission.participantId), admission.participantToken);
    const firstMessages = messageQueue(first);
    first.send(command("room:join", admission.roomId, admission.participantId, admission.participantToken));
    assert.equal((await firstMessages.next()).type, "room:snapshot");
    assert.equal((await firstMessages.next()).type, "media:bootstrap");
    const closed = once(first, "close");
    first.close();
    await closed;
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await network.rooms.getRoom(admission.roomId)).occupancy.temporarilyDisconnected === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.temporarilyDisconnected, 1);
    const rotated = await network.rooms.reconnectRoom(
      admission.roomId, admission.participantId, admission.reconnectToken,
    );
    const second = await open(network.url(admission.roomId, admission.participantId, 1), rotated.participantToken);
    const secondMessages = messageQueue(second);
    second.send(command("room:join", admission.roomId, admission.participantId, rotated.participantToken));
    assert.equal((await secondMessages.next()).payload.error.code, "TOKEN_REPLAYED");
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.temporarilyDisconnected, 1);
    second.send(command("room:reconnect", admission.roomId, admission.participantId, rotated.participantToken));
    const snapshot = await secondMessages.next();
    assert.equal(snapshot.type, "room:snapshot");
    assert.equal(snapshot.payload.participants[0].connectionGeneration, 1);
    assert.equal((await secondMessages.next()).type, "media:bootstrap");
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.connected, 1);
  } finally {
    await network.close();
  }
});

test("missing media adapter rejects bootstrap without consuming reservation", async () => {
  const network = await fixture(false);
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const socket = await open(network.url(admission.roomId, admission.participantId), admission.participantToken);
    const messages = messageQueue(socket);
    const before = await network.rooms.getRoom(admission.roomId);
    socket.send(command("room:join", admission.roomId, admission.participantId, admission.participantToken));
    const error = await messages.next();
    assert.equal(error.type, "error");
    assert.equal(error.payload.error.code, "SFU_UNAVAILABLE");
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision);
    assert.equal((await network.rooms.getRoom(admission.roomId)).occupancy.joining, 1);
  } finally {
    await network.close();
  }
});

test("connected WSS command passes through dispatcher and duplicate keeps its ack", async () => {
  const network = await fixture();
  try {
    const admission = await network.rooms.createRoom("Host", 2);
    const socket = await open(network.url(admission.roomId, admission.participantId), admission.participantToken);
    const messages = messageQueue(socket);
    socket.send(command("room:join", admission.roomId, admission.participantId, admission.participantToken));
    assert.equal((await messages.next()).type, "room:snapshot");
    assert.equal((await messages.next()).type, "media:bootstrap");
    const before = await network.rooms.getRoom(admission.roomId);
    const heartbeat = command("room:heartbeat", admission.roomId, admission.participantId);
    socket.send(heartbeat);
    const first = await messages.next();
    assert.equal(first.type, "command:ack");
    assert.equal(first.payload.ok, true);
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision + 1);
    socket.send(heartbeat);
    const duplicate = await messages.next();
    assert.deepEqual(duplicate, first);
    assert.equal((await network.rooms.getRoom(admission.roomId)).roomRevision, before.roomRevision + 1);
  } finally {
    await network.close();
  }
});
