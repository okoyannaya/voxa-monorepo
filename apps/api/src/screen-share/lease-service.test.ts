import assert from "node:assert/strict";
import test from "node:test";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import type { ScreenShareLease } from "@voxa/contracts/room";
import { generateCommandId, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";
import { RoomStore, type AdmissionResult } from "../rooms/store.js";
import { TokenStore } from "../tokens/store.js";
import { leaseFence } from "./lease-service.js";
import type { LeaseCleanupReason } from "./lease-cleanup.js";

function fixture() {
  let time = Date.parse("2026-01-01T00:00:00.000Z");
  const now = () => time;
  const tokens = new TokenStore({ now, hmacKey: Buffer.alloc(32, 9) });
  const rooms = new RoomStore({ now, tokens, maxActiveRooms: 10 });
  return { rooms, advance: (milliseconds: number) => { time += milliseconds; } };
}

async function connect(rooms: RoomStore, admission: AdmissionResult): Promise<void> {
  await rooms.consumeReservation(admission.roomId, admission.participantId,
    admission.reservationId, admission.connectionGeneration, admission.participantToken);
}

function claim(roomId: RoomId, participantId: ParticipantId, trackNames?: ["screen", "screen_audio"]):
  CommandEnvelope<"screen-share:claim"> {
  return { commandId: generateCommandId(), type: "screen-share:claim", roomId, participantId,
    payload: trackNames ? { trackNames } : {} };
}

function release(roomId: RoomId, participantId: ParticipantId, lease: ScreenShareLease):
  CommandEnvelope<"screen-share:release"> {
  return { commandId: generateCommandId(), type: "screen-share:release", roomId, participantId,
    payload: leaseFence(lease) };
}

async function reserved(rooms: RoomStore, roomId: RoomId, participantId: ParticipantId,
  generation = 0, trackNames?: ["screen", "screen_audio"]): Promise<ScreenShareLease> {
  const applied = await rooms.applyCommand(claim(roomId, participantId, trackNames), generation);
  assert.equal(applied.ack.payload.ok, true);
  return applied.ack.payload.result as ScreenShareLease;
}

test("claim reserves 15 seconds, requires provider ack within 10 seconds, and rejects a second claim", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const baselineTimers = rooms.activeTimerCount();
    const lease = await reserved(rooms, host.roomId, host.participantId, 0,
      ["screen", "screen_audio"]);
    assert.equal(lease.state, "reserved");
    assert.equal(lease.connectionGeneration, 0);
    assert.equal(lease.generation, 1);
    assert.deepEqual(lease.trackNames, ["screen", "screen_audio"]);
    assert.equal(Date.parse(lease.reservationExpiresAt) - Date.parse(lease.reservedAt), 15_000);
    assert.equal(Date.parse(lease.publicationAckDeadline) - Date.parse(lease.reservedAt), 10_000);
    assert.equal(rooms.activeTimerCount(), baselineTimers + 1);
    const before = await rooms.getRoom(host.roomId);
    await assert.rejects(() => rooms.applyCommand(claim(host.roomId, guest.participantId), 0),
      (error: unknown) => error instanceof ApiError && error.code === "SCREEN_SHARE_BUSY");
    assert.equal((await rooms.getRoom(host.roomId)).roomRevision, before.roomRevision);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(lease), ["screen"]), true);
    assert.equal(rooms.activeTimerCount(), baselineTimers);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(lease), ["screen"]), false);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("stale release and stale provider ack cannot clear or activate a newer generation", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const first = await reserved(rooms, host.roomId, host.participantId);
    const foreign = await rooms.applyCommand(release(host.roomId, guest.participantId, first), 0);
    assert.equal(foreign.ack.payload.ok, true);
    if (!foreign.ack.payload.ok) throw new Error("Expected successful foreign release ack");
    assert.equal((foreign.ack.payload.result as { released: boolean }).released, false);
    const stopped = await rooms.applyCommand(release(host.roomId, host.participantId, first), 0);
    assert.equal(stopped.ack.payload.ok, true);
    if (!stopped.ack.payload.ok) throw new Error("Expected successful release ack");
    assert.equal((stopped.ack.payload.result as { released: boolean }).released, true);
    const second = await reserved(rooms, host.roomId, host.participantId);
    assert.equal(second.generation, first.generation + 1);
    const before = await rooms.getRoom(host.roomId);
    const stale = await rooms.applyCommand(release(host.roomId, host.participantId, first), 0);
    assert.equal(stale.ack.payload.ok, true);
    if (!stale.ack.payload.ok) throw new Error("Expected successful stale release ack");
    assert.equal((stale.ack.payload.result as { released: boolean }).released, false);
    assert.equal((await rooms.getRoom(host.roomId)).roomRevision, before.roomRevision);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(first), ["screen"]), false);
    await assert.rejects(() => rooms.applyCommand(claim(host.roomId, host.participantId), 0),
      (error: unknown) => error instanceof ApiError && error.code === "SCREEN_SHARE_BUSY");
    assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
      leaseFence(second), "publish_failure"), true);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("publication deadline is inclusive and timeout frees the lease without real sleep", async () => {
  const { rooms, advance } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const events: string[] = [];
    rooms.setLifecycleHandlers({ onEvents: async (batch) => {
      events.push(...batch.map((event) => event.type));
    } });
    const first = await reserved(rooms, host.roomId, host.participantId);
    advance(10_000);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(first), ["screen"]), true);
    assert.equal(events.filter((type) => type === "screen-share:started").length, 1);
    assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
      leaseFence(first), "track_ended"), true);
    const second = await reserved(rooms, host.roomId, host.participantId);
    advance(10_001);
    await rooms.sweepExpired(host.roomId);
    assert.equal(events.filter((type) => type === "screen-share:stopped").length, 2);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(second), ["screen"]), false);
    const next = await reserved(rooms, host.roomId, host.participantId);
    assert.equal(next.generation, second.generation + 1);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
    assert.equal(rooms.activeTimerCount(), 0);
  }
});

test("picker cancel, denial, publish failure, track end and explicit stop release matching claims", async () => {
  const { rooms, advance } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const reasons: LeaseCleanupReason[] = [
      "picker_cancel", "permission_denied", "publish_failure", "track_ended", "explicit_stop",
    ];
    for (const [index, reason] of reasons.entries()) {
      if (index >= 3) advance(20_000);
      const lease = await reserved(rooms, host.roomId, host.participantId);
      if (reason === "track_ended" || reason === "explicit_stop") {
        assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
          leaseFence(lease), ["screen"]), true);
      }
      assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
        leaseFence(lease), reason), true);
      assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
        leaseFence(lease), reason), false);
    }
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("disconnect frees the lease and reconnect requires a new claim and generation", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const first = await reserved(rooms, host.roomId, host.participantId);
    await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(first), ["screen"]);
    await rooms.markDisconnected(host.roomId, host.participantId, 0);
    assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
      leaseFence(first), "track_ended"), false);
    const returning = await rooms.reconnectRoom(host.roomId, host.participantId, host.reconnectToken);
    await connect(rooms, returning);
    const second = await reserved(rooms, host.roomId, host.participantId, 1);
    assert.equal(second.generation, first.generation + 1);
    assert.equal(second.connectionGeneration, 1);
    assert.equal(await rooms.acknowledgeScreenPublication(host.roomId, host.participantId,
      leaseFence(first), ["screen"]), false);
    assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
      leaseFence(first), "track_ended"), false);
    await assert.rejects(() => rooms.applyCommand(claim(host.roomId, host.participantId), 1),
      (error: unknown) => error instanceof ApiError && error.code === "SCREEN_SHARE_BUSY");
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("participant leave releases the fenced lease for the remaining member", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const first = await reserved(rooms, host.roomId, host.participantId);
    await rooms.leaveParticipant(host.roomId, host.participantId);
    assert.equal((await rooms.getRoom(host.roomId)).hostParticipantId, guest.participantId);
    assert.equal(await rooms.releaseScreenShare(host.roomId, host.participantId,
      leaseFence(first), "participant_left"), false);
    const next = await reserved(rooms, host.roomId, guest.participantId);
    assert.equal(next.generation, first.generation + 1);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("concurrent claims serialize and only one reservation wins", async () => {
  const { rooms } = fixture();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connect(rooms, host);
    const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential);
    await connect(rooms, guest);
    const outcomes = await Promise.allSettled([
      rooms.applyCommand(claim(host.roomId, host.participantId), 0),
      rooms.applyCommand(claim(host.roomId, guest.participantId), 0),
    ]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.ok(outcomes.some((result) => result.status === "rejected" &&
      result.reason instanceof ApiError && result.reason.code === "SCREEN_SHARE_BUSY"));
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});
