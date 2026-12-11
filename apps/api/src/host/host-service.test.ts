import assert from "node:assert/strict";
import test from "node:test";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import { generateCommandId, generateParticipantId, type ParticipantId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";
import { createParticipant, transitionParticipant } from "../participants/state.js";
import { RoomStore, type AdmissionResult } from "../rooms/store.js";
import { TokenStore } from "../tokens/store.js";
import { electConnectedHost } from "./host-election.js";

function fixture() {
  let time = Date.parse("2026-01-01T00:00:00.000Z");
  const now = () => time;
  const tokens = new TokenStore({ now, hmacKey: Buffer.alloc(32, 7) });
  const rooms = new RoomStore({ now, tokens, maxActiveRooms: 10 });
  return { rooms, advance: (milliseconds: number) => { time += milliseconds; } };
}

async function connect(rooms: RoomStore, admission: AdmissionResult): Promise<void> {
  await rooms.consumeReservation(admission.roomId, admission.participantId,
    admission.reservationId, admission.connectionGeneration, admission.participantToken);
}

function transfer(
  actor: AdmissionResult, targetParticipantId: ParticipantId, expectedRoomRevision?: number,
): CommandEnvelope<"host:transfer-request"> {
  return {
    commandId: generateCommandId(), type: "host:transfer-request",
    roomId: actor.roomId, participantId: actor.participantId,
    ...(expectedRoomRevision === undefined ? {} : { expectedRoomRevision }),
    payload: { targetParticipantId },
  };
}

async function rejectsCode(work: () => Promise<unknown>, code: string): Promise<ApiError> {
  const error = await work().then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof ApiError);
  assert.equal(error.code, code);
  return error;
}

test("election uses joinedAt then participantId and excludes disconnected members", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  const first = createParticipant(generateParticipantId(), "First", "participant", now);
  const second = createParticipant(generateParticipantId(), "Second", "participant", now);
  const earlier = createParticipant(generateParticipantId(), "Earlier", "participant", now - 1);
  for (const member of [first, second, earlier]) transitionParticipant(member, "connected", now);
  transitionParticipant(earlier, "temporarily_disconnected", now);
  const selected = [first, second].sort((a, b) =>
    a.participantId.localeCompare(b.participantId))[0]!;
  assert.equal(electConnectedHost([second, earlier, first])?.participantId, selected.participantId);
  assert.equal(electConnectedHost([earlier]), null);
});

test("manual transfer checks host, target and revision inside the command boundary", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const before = await rooms.getRoom(host.roomId);
    await rejectsCode(() => rooms.applyCommand(transfer(guest, host.participantId), 0), "NOT_HOST");
    await rejectsCode(() => rooms.applyCommand(transfer(host, guest.participantId,
      before.roomRevision - 1), 0), "REVISION_CONFLICT");
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, host.participantId);
    const command = transfer(host, guest.participantId, before.roomRevision);
    const applied = await rooms.applyCommand(command, 0);
    assert.equal(applied.broadcasts.filter((event) => event.type === "host:changed").length, 1);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, guest.participantId);
    const view = await rooms.getRoom(host.roomId);
    assert.equal(view.participants.find((item) => item.participantId === host.participantId)?.role, "participant");
    assert.equal(view.participants.find((item) => item.participantId === guest.participantId)?.role, "host");
    const duplicate = await rooms.applyCommand(command, 0);
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(duplicate.ack, applied.ack);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("transfer token bucket has burst three and refills one token after 20 seconds", async () => {
  const { rooms, advance } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    for (let attempt = 0; attempt < 3; attempt++) {
      await rejectsCode(() => rooms.applyCommand(transfer(host, generateParticipantId()), 0),
        "TARGET_NOT_CONNECTED");
    }
    const limited = await rejectsCode(() => rooms.applyCommand(transfer(host, guest.participantId), 0),
      "RATE_LIMITED");
    assert.equal(limited.retryAfterMs, 20_000);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, host.participantId);
    advance(20_000);
    await rooms.applyCommand(transfer(host, guest.participantId), 0);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, guest.participantId);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("returning host keeps its role, while expiry and leave serialize with election", async () => {
  const { rooms, advance } = fixture();
  const host = await rooms.createRoom("Host", 3);
  try {
    await connect(rooms, host);
    const a = await rooms.joinRoom(host.roomId, "A", host.inviteCredential);
    const b = await rooms.joinRoom(host.roomId, "B", host.inviteCredential);
    await connect(rooms, a);
    await connect(rooms, b);
    await rooms.markDisconnected(host.roomId, host.participantId, 0);
    advance(59_999);
    const returning = await rooms.reconnectRoom(host.roomId, host.participantId, host.reconnectToken);
    await connect(rooms, returning);
    advance(1);
    await rooms.sweepExpired(host.roomId);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, host.participantId);

    await rooms.markDisconnected(host.roomId, host.participantId, 1);
    advance(60_000);
    const outcomes = await Promise.allSettled([
      rooms.reconnectRoom(host.roomId, host.participantId, returning.reconnectToken),
      rooms.sweepExpired(host.roomId),
    ]);
    assert.ok(outcomes.some((result) => result.status === "rejected" &&
      result.reason instanceof ApiError && result.reason.code === "RECONNECT_EXPIRED"));
    const elected = [a.participantId, b.participantId].sort()[0]!;
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, elected);
    assert.equal((await rooms.getRoom(host.roomId)).occupancy.occupied, 2);
    await rooms.leaveParticipant(host.roomId, elected);
    const other = [a.participantId, b.participantId].find((id) => id !== elected)!;
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, other);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("delayed election announces the first connected successor", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const events: string[] = [];
    rooms.setLifecycleHandlers({ onEvents: async (batch) => {
      events.push(...batch.map((event) => event.type));
    } });
    await rooms.markDisconnected(host.roomId, guest.participantId, 0);
    await rooms.leaveParticipant(host.roomId, host.participantId);
    assert.equal((await rooms.getRoom(host.roomId)).status, "active");
    assert.equal(events.filter((type) => type === "host:changed").length, 0);
    const returning = await rooms.reconnectRoom(host.roomId, guest.participantId, guest.reconnectToken);
    await connect(rooms, returning);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, guest.participantId);
    assert.equal(events.filter((type) => type === "host:changed").length, 1);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("concurrent transfer and target leave cannot retain a departed host", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const outcomes = await Promise.allSettled([
      rooms.applyCommand(transfer(host, guest.participantId), 0),
      rooms.leaveParticipant(host.roomId, guest.participantId),
    ]);
    assert.equal(outcomes[1]?.status, "fulfilled");
    const view = await rooms.getRoom(host.roomId);
    assert.equal(view.hostParticipantId, host.participantId);
    assert.equal(view.participants.length, 1);
    assert.equal(view.participants[0]?.role, "host");
    assert.equal(view.occupancy.connected, 1);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});
