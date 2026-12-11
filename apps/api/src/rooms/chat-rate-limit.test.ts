import assert from "node:assert/strict";
import test from "node:test";
import { generateCommandId } from "@voxa/contracts/ids";
import type { CommandEnvelope } from "@voxa/contracts/commands";
import { ApiError } from "../errors/api-error.js";
import { RoomStore, type AdmissionResult } from "./store.js";

function chat(admission: AdmissionResult, clientMessageId: string, text: string): CommandEnvelope<"chat:send"> {
  return { commandId: generateCommandId(), type: "chat:send",
    roomId: admission.roomId, participantId: admission.participantId,
    clientMessageId, payload: { text } };
}

async function connected(rooms: RoomStore, admission: AdmissionResult): Promise<void> {
  await rooms.consumeReservation(admission.roomId, admission.participantId,
    admission.reservationId, admission.connectionGeneration, admission.participantToken);
}

test("duplicate clientMessageId returns original ack without another message or rate charge", async () => {
  const rooms = new RoomStore();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connected(rooms, host);
    const first = await rooms.applyCommand(chat(host, "same", "<b>hello</b>"), 0);
    for (let i = 0; i < 9; i++) await rooms.applyCommand(chat(host, String(i), "other"), 0);
    const duplicate = await rooms.applyCommand(chat(host, "same", "changed"), 0);
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(duplicate.ack, first.ack);
    assert.equal((await rooms.readSnapshot(host.roomId)).chat.messages.length, 10);
    assert.equal((await rooms.readSnapshot(host.roomId)).chat.messages[0]?.text, "<b>hello</b>");
    await assert.rejects(() => rooms.applyCommand(chat(host, "overflow", "more"), 0),
      (error: unknown) => error instanceof ApiError && error.code === "RATE_LIMITED" &&
        error.retryAfterMs !== undefined && error.retryAfterMs > 0 && error.retryAfterMs <= 2_000);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("reactions broadcast only and invalid or over-limit reactions do not enter snapshot", async () => {
  const rooms = new RoomStore();
  const host = await rooms.createRoom("Host", 2);
  try {
    await connected(rooms, host);
    const reaction = (value: string): CommandEnvelope<"reaction:send"> => ({
      commandId: generateCommandId(), type: "reaction:send",
      roomId: host.roomId, participantId: host.participantId,
      payload: { reaction: value as "heart" },
    });
    await assert.rejects(() => rooms.applyCommand(reaction("invalid"), 0),
      (error: unknown) => error instanceof ApiError && error.code === "INVALID_REQUEST");
    for (let i = 0; i < 20; i++) {
      const applied = await rooms.applyCommand(reaction("heart"), 0);
      assert.equal(applied.broadcasts[0]?.type, "reaction:received");
    }
    await assert.rejects(() => rooms.applyCommand(reaction("heart"), 0),
      (error: unknown) => error instanceof ApiError && error.code === "RATE_LIMITED" &&
        error.retryAfterMs !== undefined && error.retryAfterMs > 0 && error.retryAfterMs <= 500);
    assert.deepEqual((await rooms.readSnapshot(host.roomId)).chat.messages, []);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});

test("join admission uses a three-token bucket keyed by room, IP and invite", async () => {
  const rooms = new RoomStore();
  const host = await rooms.createRoom("Host", 2, "192.0.2.1");
  try {
    await connected(rooms, host);
    for (let i = 0; i < 3; i++) {
      const guest = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential, "192.0.2.2");
      await connected(rooms, guest);
      await rooms.applyCommand({ commandId: generateCommandId(), type: "room:leave",
        roomId: guest.roomId, participantId: guest.participantId, payload: {} }, 0);
    }
    await assert.rejects(() => rooms.joinRoom(host.roomId, "Guest", host.inviteCredential, "192.0.2.2"),
      (error: unknown) => error instanceof ApiError && error.code === "RATE_LIMITED" &&
        error.retryAfterMs !== undefined && error.retryAfterMs > 0);
    const otherIp = await rooms.joinRoom(host.roomId, "Guest", host.inviteCredential, "192.0.2.3");
    assert.ok(otherIp.reservationId);
  } finally {
    await rooms.closeRoom(host.roomId, "host_end");
  }
});
