import assert from "node:assert/strict";
import test from "node:test";
import { generateRoomId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";
import { TokenStore } from "../tokens/store.js";
import { RoomStore } from "./store.js";

function fixture() {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const clock = () => now;
  const tokens = new TokenStore({ now: clock, hmacKey: Buffer.alloc(32, 4) });
  const rooms = new RoomStore({ now: clock, tokens, maxActiveRooms: 10 });
  return { rooms, tokens, advance: (ms: number) => { now += ms; } };
}

async function rejectsCode(work: () => unknown | Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(async () => work(), (error: unknown) =>
    error instanceof ApiError && error.code === code);
}

test("create produces a provisional host that occupies one place", async () => {
  const { rooms } = fixture();
  const created = await rooms.createRoom("  Host  ", 3);
  const view = await rooms.getRoom(created.roomId);
  assert.equal(created.role, "host");
  assert.equal(view.hostParticipantId, created.participantId);
  assert.deepEqual(view.occupancy, {
    joining: 1, connected: 0, temporarilyDisconnected: 0, occupied: 1,
  });
  assert.equal(view.participants[0]?.displayName, "Host");
  assert.equal(view.participants[0]?.state, "joining");
  assert.equal(Date.parse(created.reservationExpiresAt) - Date.parse("2026-01-01T00:00:00.000Z"), 30_000);
  await rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId,
    created.connectionGeneration, created.participantToken,
  );
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.connected, 1);
  await rejectsCode(() => rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId,
    created.connectionGeneration, created.participantToken,
  ), "TOKEN_REPLAYED");
  await rooms.closeRoom(created.roomId, "host_end");
});

test("concurrent N+1 joins reject one request without changing occupancy", async () => {
  const { rooms } = fixture();
  const created = await rooms.createRoom("Host", 2);
  const attempts = await Promise.allSettled([
    rooms.joinRoom(created.roomId, "First", created.inviteCredential),
    rooms.joinRoom(created.roomId, "Second", created.inviteCredential),
  ]);
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = attempts.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.ok(rejected.reason instanceof ApiError && rejected.reason.code === "ROOM_FULL");
  const before = await rooms.getRoom(created.roomId);
  assert.equal(before.occupancy.occupied, 2);
  await rejectsCode(() => rooms.joinRoom(created.roomId, "Third", created.inviteCredential), "ROOM_FULL");
  const after = await rooms.getRoom(created.roomId);
  assert.deepEqual(after.occupancy, before.occupancy);
  assert.equal(after.roomRevision, before.roomRevision);
  await rooms.closeRoom(created.roomId, "host_end");
});

test("expired joining reservation releases capacity and invalidates bootstrap token", async () => {
  const { rooms, tokens, advance } = fixture();
  const created = await rooms.createRoom("Host", 2);
  await rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId, 0, created.participantToken,
  );
  const guest = await rooms.joinRoom(created.roomId, "Guest", created.inviteCredential);
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.occupied, 2);
  advance(30_000);
  await rooms.sweepExpired(created.roomId);
  assert.deepEqual((await rooms.getRoom(created.roomId)).occupancy, {
    joining: 0, connected: 1, temporarilyDisconnected: 0, occupied: 1,
  });
  await rejectsCode(() => rooms.consumeReservation(
    created.roomId, guest.participantId, guest.reservationId, 0, guest.participantToken,
  ), "TOKEN_REPLAYED");
  assert.throws(() => tokens.verifyParticipant(created.roomId, guest.participantId, 0, guest.participantToken),
    (error: unknown) => error instanceof ApiError && error.code === "TOKEN_REPLAYED");
  const replacement = await rooms.joinRoom(created.roomId, "Replacement", created.inviteCredential);
  assert.equal(replacement.role, "participant");
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.occupied, 2);
  await rooms.closeRoom(created.roomId, "host_end");
});

test("disconnected participant keeps occupancy; reconnect rotates identity generation", async () => {
  const { rooms } = fixture();
  const created = await rooms.createRoom("Host", 2);
  await rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId, 0, created.participantToken,
  );
  const guest = await rooms.joinRoom(created.roomId, "Guest", created.inviteCredential);
  await rooms.consumeReservation(
    guest.roomId, guest.participantId, guest.reservationId, 0, guest.participantToken,
  );
  await rooms.markDisconnected(created.roomId, guest.participantId, 0);
  const disconnected = await rooms.getRoom(created.roomId);
  assert.equal(disconnected.occupancy.temporarilyDisconnected, 1);
  assert.equal(disconnected.occupancy.occupied, 2);
  await rejectsCode(() => rooms.joinRoom(created.roomId, "Third", created.inviteCredential), "ROOM_FULL");
  const reconnected = await rooms.reconnectRoom(created.roomId, guest.participantId, guest.reconnectToken);
  assert.equal(reconnected.connectionGeneration, 1);
  await rejectsCode(() => rooms.reconnectRoom(created.roomId, guest.participantId, guest.reconnectToken),
    "ALREADY_BOOTSTRAPPED");
  await rooms.consumeReservation(
    created.roomId, guest.participantId, reconnected.reservationId, 1, reconnected.participantToken,
  );
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.connected, 2);
  await rejectsCode(() => rooms.markDisconnected(created.roomId, guest.participantId, 0), "TOKEN_REPLAYED");
  await rooms.closeRoom(created.roomId, "host_end");
});

test("host reservation expiry closes an empty room; deleted and unknown IDs look the same", async () => {
  const { rooms, advance } = fixture();
  const created = await rooms.createRoom("Host", 2);
  advance(30_000);
  await rooms.sweepExpired(created.roomId);
  const unknown = generateRoomId();
  for (const roomId of [created.roomId, unknown]) {
    await rejectsCode(() => rooms.getRoom(roomId), "ROOM_NOT_FOUND");
    await rejectsCode(() => rooms.joinRoom(roomId, "Guest", created.inviteCredential), "ROOM_NOT_FOUND");
  }
  assert.equal(await rooms.closeRoom(created.roomId, "host_end"), false);
});

test("explicit cleanup revokes room and grace expiry frees a participant place", async () => {
  const { rooms, tokens, advance } = fixture();
  const created = await rooms.createRoom("Host", 2);
  await rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId, 0, created.participantToken,
  );
  const guest = await rooms.joinRoom(created.roomId, "Guest", created.inviteCredential);
  await rooms.consumeReservation(
    guest.roomId, guest.participantId, guest.reservationId, 0, guest.participantToken,
  );
  await rooms.markDisconnected(created.roomId, guest.participantId, 0);
  advance(60_000);
  await rooms.sweepExpired(created.roomId);
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.occupied, 1);
  assert.equal(await rooms.closeRoom(created.roomId, "host_end"), true);
  await rejectsCode(() => rooms.reconnectRoom(created.roomId, guest.participantId, guest.reconnectToken),
    "ROOM_NOT_FOUND");
  assert.throws(() => tokens.verifyInvite(created.roomId, created.inviteCredential),
    (error: unknown) => error instanceof ApiError && error.code === "INVITE_INVALID");
  assert.equal(await rooms.closeRoom(created.roomId, "host_end"), false);
});

test("failed invitation and bootstrap checks leave room counters unchanged", async () => {
  const { rooms } = fixture();
  const created = await rooms.createRoom("Host", 3);
  const before = await rooms.getRoom(created.roomId);
  await rejectsCode(() => rooms.joinRoom(created.roomId, "Guest", "wrong"), "INVITE_INVALID");
  await rejectsCode(() => rooms.joinRoom(created.roomId, "   ", created.inviteCredential), "INVALID_REQUEST");
  assert.deepEqual((await rooms.getRoom(created.roomId)).occupancy, before.occupancy);
  const guest = await rooms.joinRoom(created.roomId, "Guest", created.inviteCredential);
  await rejectsCode(() => rooms.consumeReservation(
    created.roomId, guest.participantId, guest.reservationId, 0, created.participantToken,
  ), "INVALID_TOKEN");
  assert.equal((await rooms.getRoom(created.roomId)).occupancy.joining, 2);
  await rooms.closeRoom(created.roomId, "host_end");
});

test("host removal elects the earliest connected participant", async () => {
  const { rooms, advance } = fixture();
  const created = await rooms.createRoom("Host", 3);
  await rooms.consumeReservation(
    created.roomId, created.participantId, created.reservationId, 0, created.participantToken,
  );
  const first = await rooms.joinRoom(created.roomId, "First", created.inviteCredential);
  advance(1);
  const second = await rooms.joinRoom(created.roomId, "Second", created.inviteCredential);
  await rooms.consumeReservation(first.roomId, first.participantId, first.reservationId, 0, first.participantToken);
  await rooms.consumeReservation(second.roomId, second.participantId, second.reservationId, 0, second.participantToken);
  await rooms.leaveParticipant(created.roomId, created.participantId);
  const view = await rooms.getRoom(created.roomId);
  assert.equal(view.occupancy.occupied, 2);
  assert.equal(view.hostParticipantId, first.participantId);
  assert.equal(view.participants.find((participant) => participant.participantId === first.participantId)?.role, "host");
  await rooms.closeRoom(created.roomId, "host_end");
});
