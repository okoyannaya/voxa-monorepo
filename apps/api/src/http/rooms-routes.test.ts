import assert from "node:assert/strict";
import test from "node:test";
import { generateRoomId } from "@voxa/contracts/ids";
import { buildApp } from "../app.js";
import type { ApiConfig } from "../config/types.js";
import { RoomStore } from "../rooms/store.js";
import { TokenStore } from "../tokens/store.js";
import { ApiError } from "../errors/api-error.js";

function fixture(ready = true, maxRoomParticipants = 4) {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const clock = () => now;
  const rooms = new RoomStore({
    now: clock,
    tokens: new TokenStore({ now: clock, hmacKey: Buffer.alloc(32, 3) }),
    maxActiveRooms: 10,
  });
  const config = {
    publicAppUrl: "https://app.example/",
    maxActiveRooms: 10,
    maxRoomDurationMs: 7_200_000,
    maxRoomParticipants,
  } as ApiConfig;
  const app = buildApp(config, {
    roomStore: rooms,
    providerReadinessCheck: () => ready,
    getHealthCounters: () => ({ activeRooms: 0, activeParticipants: 0 }),
  });
  return { app, rooms, advance: (ms: number) => { now += ms; } };
}

test("create and public status return only the documented fields", async () => {
  const { app } = fixture();
  try {
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    assert.equal(ready.statusCode, 200);
    assert.deepEqual(ready.json(), { status: "ready", service: "signaling" });
    const create = await app.inject({
      method: "POST", url: "/api/rooms", payload: { displayName: "Private Host", maxParticipants: 2 },
    });
    assert.equal(create.statusCode, 201);
    assert.equal(create.headers["cache-control"], "no-store");
    const body = create.json();
    assert.deepEqual(Object.keys(body).sort(), [
      "roomId", "joinUrl", "participantId", "participantToken", "reconnectToken", "role",
      "expiresAt", "reconnectExpiresAt", "reservationExpiresAt",
    ].sort());
    assert.equal(body.role, "host");
    assert.equal(new URL(body.joinUrl).searchParams.get("invite")?.length, 43);
    assert.doesNotMatch(create.body, /iceServers|appSecret|turnKey|publishSessionData|receiveSessionData/);

    const status = await app.inject({ method: "GET", url: `/api/rooms/${body.roomId}` });
    assert.equal(status.statusCode, 200);
    assert.equal(status.headers["cache-control"], "no-store");
    assert.deepEqual(status.json(), {
      roomId: body.roomId,
      status: "active",
      capacity: { maxParticipants: 2, occupied: 1, available: 1 },
    });
    for (const secret of ["Private Host", body.participantId, body.participantToken,
      body.reconnectToken, new URL(body.joinUrl).searchParams.get("invite")]) {
      if (secret) assert.ok(!status.body.includes(secret));
    }
  } finally {
    await app.close();
  }
});

test("shared HTTP error serializer maps permission, reconnect and rate-limit failures", async () => {
  const { app } = fixture();
  app.get<{ Params: { kind: string } }>("/test/error/:kind", async (request) => {
    if (request.params.kind === "permission") throw new ApiError("NOT_HOST");
    if (request.params.kind === "reconnect") throw new ApiError("RECONNECT_EXPIRED");
    throw new ApiError("RATE_LIMITED", 1200);
  });
  try {
    for (const [kind, status, code] of [
      ["permission", 403, "NOT_HOST"],
      ["reconnect", 410, "RECONNECT_EXPIRED"],
      ["rate", 429, "RATE_LIMITED"],
    ] as const) {
      const response = await app.inject({ method: "GET", url: `/test/error/${kind}` });
      assert.equal(response.statusCode, status);
      assert.equal(response.json().error.code, code);
      assert.equal(typeof response.json().error.message, "string");
      if (status === 429) assert.equal(response.json().error.retryAfterMs, 1200);
      else assert.equal(response.json().error.retryAfterMs, undefined);
    }
  } finally {
    await app.close();
  }
});

test("create route applies source-IP limit and returns nested retryAfterMs", async () => {
  const { app } = fixture();
  try {
    for (let i = 0; i < 5; i++) {
      const response = await app.inject({ method: "POST", url: "/api/rooms",
        payload: { displayName: "Host", maxParticipants: 2 } });
      assert.equal(response.statusCode, 201);
    }
    const limited = await app.inject({ method: "POST", url: "/api/rooms",
      payload: { displayName: "Host", maxParticipants: 2 } });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error.code, "RATE_LIMITED");
    assert.equal(limited.json().error.retryAfterMs, 120_000);
    assert.doesNotMatch(limited.body, /inviteCredential|participantToken|reconnectToken/);
  } finally {
    await app.close();
  }
});

test("join returns bootstrap data, rejects full and invalid requests, and exposes no mutation routes", async () => {
  const { app } = fixture();
  try {
    const created = (await app.inject({ method: "POST", url: "/api/rooms",
      payload: { displayName: "Host", maxParticipants: 2 } })).json();
    const inviteCredential = new URL(created.joinUrl).searchParams.get("invite");
    const joinUrl = `/api/rooms/${created.roomId}/join`;
    const malformed = await app.inject({ method: "POST", url: joinUrl, payload: { displayName: "Guest" } });
    assert.equal(malformed.statusCode, 400);
    assert.deepEqual(malformed.json().error.code, "INVALID_REQUEST");
    const invalid = await app.inject({ method: "POST", url: joinUrl,
      payload: { displayName: "Guest", inviteCredential: "wrong" } });
    assert.equal(invalid.statusCode, 401);
    assert.equal(invalid.json().error.code, "INVITE_INVALID");
    const joined = await app.inject({ method: "POST", url: joinUrl,
      payload: { displayName: "Guest", inviteCredential } });
    assert.equal(joined.statusCode, 200);
    assert.deepEqual(Object.keys(joined.json()).sort(), [
      "participantId", "participantToken", "reconnectToken", "role", "expiresAt",
      "reconnectExpiresAt", "reservationExpiresAt",
    ].sort());
    assert.equal(joined.json().role, "participant");
    assert.doesNotMatch(joined.body, /snapshot|iceServers|publishSessionData|receiveSessionData|inviteCredential/);
    const full = await app.inject({ method: "POST", url: joinUrl,
      payload: { displayName: "Third", inviteCredential } });
    assert.equal(full.statusCode, 409);
    assert.deepEqual(full.json().error.code, "ROOM_FULL");
    const status = await app.inject({ method: "GET", url: `/api/rooms/${created.roomId}` });
    assert.deepEqual(status.json().capacity, { maxParticipants: 2, occupied: 2, available: 0 });
    const mutation = await app.inject({ method: "POST", url: `/api/rooms/${created.roomId}/end` });
    assert.equal(mutation.statusCode, 404);
    assert.deepEqual(mutation.json().error.code, "ROOM_NOT_FOUND");
    const missing = await app.inject({ method: "GET", url: `/api/rooms/${generateRoomId()}` });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "ROOM_NOT_FOUND");
  } finally {
    await app.close();
  }
});

test("reconnect returns rotated session credentials without WSS data", async () => {
  const { app, rooms } = fixture();
  try {
    const created = await rooms.createRoom("Host", 2);
    await rooms.consumeReservation(
      created.roomId, created.participantId, created.reservationId, 0, created.participantToken,
    );
    const guest = await rooms.joinRoom(created.roomId, "Guest", created.inviteCredential);
    await rooms.consumeReservation(
      guest.roomId, guest.participantId, guest.reservationId, 0, guest.participantToken,
    );
    await rooms.markDisconnected(created.roomId, guest.participantId, 0);
    const response = await app.inject({ method: "POST", url: `/api/rooms/${created.roomId}/reconnect`,
      payload: { participantId: guest.participantId, reconnectToken: guest.reconnectToken } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(Object.keys(response.json()).sort(), [
      "participantId", "participantToken", "reconnectToken", "role", "expiresAt",
      "reconnectExpiresAt", "reservationExpiresAt", "connectionGeneration",
    ].sort());
    assert.equal(response.json().connectionGeneration, 1);
    assert.notEqual(response.json().reconnectToken, guest.reconnectToken);
    assert.doesNotMatch(response.body, /snapshot|iceServers|publishSessionData|receiveSessionData/);
  } finally {
    await app.close();
  }
});

test("health is safe and unready bootstrap returns nested 503", async () => {
  const { app } = fixture(false);
  try {
    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 200);
    assert.deepEqual(Object.keys(health.json()).sort(), [
      "status", "service", "version", "uptimeSeconds", "activeRooms", "activeParticipants",
    ].sort());
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    assert.equal(ready.statusCode, 503);
    assert.deepEqual(ready.json(), {
      error: { code: "SFU_UNAVAILABLE", message: "Media service unavailable" },
    });
    const create = await app.inject({ method: "POST", url: "/api/rooms",
      payload: { displayName: "Host", maxParticipants: 2 } });
    assert.equal(create.statusCode, 503);
    assert.deepEqual(create.json(), ready.json());
  } finally {
    await app.close();
  }
});

test("configured room capacity limit rejects larger create requests with 400", async () => {
  const { app } = fixture(true, 3);
  try {
    const response = await app.inject({ method: "POST", url: "/api/rooms",
      payload: { displayName: "Host", maxParticipants: 4 } });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { error: { code: "INVALID_REQUEST", message: "Invalid request" } });
  } finally {
    await app.close();
  }
});
