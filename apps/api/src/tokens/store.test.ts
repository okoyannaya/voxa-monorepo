import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  generateCommandId,
  generateEventId,
  generateMessageId,
  generateParticipantId,
  generateRoomId,
  isUuidV4,
} from "@voxa/contracts/ids";
import { CREDENTIAL_LENGTH } from "@voxa/contracts/tokens";
import { ApiError } from "../errors/api-error.js";
import { TokenStore } from "./store.js";

const key = Buffer.alloc(32, 7);

function fixture() {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    store: new TokenStore({ hmacKey: key, now: () => now }),
    advance: (milliseconds: number) => { now += milliseconds; },
  };
}

function rejectsCode(operation: () => unknown, code: string): void {
  assert.throws(operation, (error: unknown) =>
    error instanceof ApiError && error.code === code);
}

test("entity IDs are UUIDv4 and credentials have 32 random bytes", () => {
  for (const id of [generateRoomId(), generateParticipantId(), generateMessageId(),
    generateEventId(), generateCommandId()]) assert.ok(isUuidV4(id));
  const { store } = fixture();
  const roomId = generateRoomId();
  const participantId = generateParticipantId();
  const invite = store.issueInvite(roomId);
  const session = store.issueSession(roomId, participantId, 0);
  for (const credential of [invite.inviteCredential, session.participantToken,
    session.reconnectToken]) {
    assert.equal(credential.length, CREDENTIAL_LENGTH);
    assert.equal(Buffer.from(credential, "base64url").length, 32);
  }
  assert.equal(new Set([invite.inviteCredential, session.participantToken,
    session.reconnectToken]).size, 3);
  assert.equal(createHmac("sha256", key).update(invite.inviteCredential).digest("hex").length, 64);
});

test("invite is reusable only in its room and before its 24-hour expiry", () => {
  const { store, advance } = fixture();
  const roomId = generateRoomId();
  const invite = store.issueInvite(roomId).inviteCredential;
  store.verifyInvite(roomId, invite);
  store.verifyInvite(roomId, invite);
  rejectsCode(() => store.verifyInvite(generateRoomId(), invite), "TOKEN_CROSS_ROOM");
  rejectsCode(() => store.verifyInvite(roomId, "not-a-credential"), "INVITE_INVALID");
  advance(86_400_000);
  rejectsCode(() => store.verifyInvite(roomId, invite), "INVITE_EXPIRED");
});

test("participant bootstrap is bound to room, identity and generation and cannot replay", () => {
  const { store, advance } = fixture();
  const roomId = generateRoomId();
  const participantId = generateParticipantId();
  const token = store.issueSession(roomId, participantId, 2).participantToken;
  rejectsCode(() => store.verifyParticipant(generateRoomId(), participantId, 2, token), "TOKEN_CROSS_ROOM");
  rejectsCode(() => store.verifyParticipant(roomId, generateParticipantId(), 2, token), "INVALID_TOKEN");
  rejectsCode(() => store.verifyParticipant(roomId, participantId, 1, token), "TOKEN_REPLAYED");
  store.verifyParticipant(roomId, participantId, 2, token);
  store.consumeParticipant(roomId, participantId, 2, token);
  rejectsCode(() => store.consumeParticipant(roomId, participantId, 2, token), "TOKEN_REPLAYED");
  const otherParticipant = generateParticipantId();
  const expiring = store.issueSession(roomId, otherParticipant, 0).participantToken;
  advance(300_000);
  rejectsCode(() => store.verifyParticipant(roomId, otherParticipant, 0, expiring), "TOKEN_EXPIRED");
});

test("reconnect rotates credentials and generation atomically within the disconnect window", () => {
  const { store, advance } = fixture();
  const roomId = generateRoomId();
  const participantId = generateParticipantId();
  const initial = store.issueSession(roomId, participantId, 0);
  rejectsCode(() => store.reconnect(roomId, participantId, initial.reconnectToken), "TOKEN_REPLAYED");
  store.markDisconnected(roomId, participantId, 0);
  advance(59_999);
  rejectsCode(() => store.reconnect(generateRoomId(), participantId, initial.reconnectToken), "TOKEN_CROSS_ROOM");
  const rotated = store.reconnect(roomId, participantId, initial.reconnectToken);
  assert.equal(rotated.connectionGeneration, 1);
  assert.notEqual(rotated.reconnectToken, initial.reconnectToken);
  rejectsCode(() => store.reconnect(roomId, participantId, initial.reconnectToken), "TOKEN_REPLAYED");
  rejectsCode(() => store.verifyParticipant(roomId, participantId, 0, initial.participantToken), "TOKEN_REPLAYED");
  rejectsCode(() => store.verifyParticipant(roomId, participantId, 0, rotated.participantToken), "TOKEN_REPLAYED");
  store.verifyParticipant(roomId, participantId, 1, rotated.participantToken);
  // A stale socket cannot mark the new generation as disconnected.
  rejectsCode(() => store.markDisconnected(roomId, participantId, 0), "TOKEN_REPLAYED");
});

test("reconnect grace period and cryptographic TTL are independent", () => {
  const first = fixture();
  const roomId = generateRoomId();
  const participantId = generateParticipantId();
  const token = first.store.issueSession(roomId, participantId, 0).reconnectToken;
  first.store.markDisconnected(roomId, participantId, 0);
  first.advance(60_000);
  rejectsCode(() => first.store.reconnect(roomId, participantId, token), "RECONNECT_EXPIRED");

  const second = fixture();
  const otherRoom = generateRoomId();
  const otherParticipant = generateParticipantId();
  const expired = second.store.issueSession(otherRoom, otherParticipant, 0).reconnectToken;
  second.advance(1_800_000);
  second.store.markDisconnected(otherRoom, otherParticipant, 0);
  rejectsCode(() => second.store.reconnect(otherRoom, otherParticipant, expired), "TOKEN_EXPIRED");
});

test("closeRoom revokes every invite, participant and reconnect hash", () => {
  const { store } = fixture();
  const roomId = generateRoomId();
  const participantId = generateParticipantId();
  const invite = store.issueInvite(roomId).inviteCredential;
  const session = store.issueSession(roomId, participantId, 0);
  store.markDisconnected(roomId, participantId, 0);
  store.revokeRoom(roomId);
  store.revokeRoom(roomId);
  rejectsCode(() => store.verifyInvite(roomId, invite), "INVITE_INVALID");
  rejectsCode(() => store.verifyParticipant(roomId, participantId, 0, session.participantToken), "INVALID_TOKEN");
  rejectsCode(() => store.reconnect(roomId, participantId, session.reconnectToken), "INVALID_TOKEN");
});
