import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { FakeMediaFixture } from "./fake-media.js";
import { FakeSfuError, type FakeSfuOperation } from "./fake-sfu.js";
import {
  createRoomFixture, fixtureParticipant, fixtureParticipantId, fixtureScreenLease,
} from "./room-fixture.js";
import { createRedactionFixture } from "./redaction-fixture.js";
import { TestClock, TEST_INTERVALS } from "./test-clock.js";

test("clock and screen lease have exact 15-second boundary without sleeping", () => {
  const clock = new TestClock();
  const participant = fixtureParticipant(clock, 1, 1, "Host", "host");
  const lease = fixtureScreenLease(clock, participant.participantId);
  assert.equal(participant.participantId, fixtureParticipantId(1, 1));
  assert.notEqual(participant.participantId, fixtureParticipantId(2, 1));
  assert.equal(Date.parse(lease.reservationExpiresAt) - clock.now(), TEST_INTERVALS.screenLeaseMs);
  clock.advanceBy(TEST_INTERVALS.screenLeaseMs - 1);
  assert.equal(clock.isDue(lease.reservationExpiresAt), false);
  clock.advanceBy(1);
  assert.equal(clock.isDue(lease.reservationExpiresAt), true);
  assert.throws(() => clock.advanceBy(-1), RangeError);
  assert.throws(() => clock.advanceTo(clock.now() - 1), RangeError);
});

test("reservation expires at 30 seconds in one room without affecting another fixture", async () => {
  const first = createRoomFixture();
  const second = createRoomFixture();
  try {
    const roomA = await first.create("Host A", 2);
    const roomB = await second.create("Host B", 2);
    await first.connect(roomA);
    await second.connect(roomB);
    const pending = await first.join(roomA.roomId, "Guest", roomA.inviteCredential);
    const other = await second.join(roomB.roomId, "Guest", roomB.inviteCredential);
    assert.equal(first.participantId(roomA.roomId, "Guest"), pending.participantId);
    assert.equal(second.participantId(roomB.roomId, "Guest"), other.participantId);
    await first.advanceBy(TEST_INTERVALS.reservationMs - 1);
    assert.equal((await first.rooms.getRoom(roomA.roomId)).occupancy.occupied, 2);
    await first.advanceBy(1);
    assert.equal((await first.rooms.getRoom(roomA.roomId)).occupancy.occupied, 1);
    assert.equal((await second.rooms.getRoom(roomB.roomId)).occupancy.occupied, 2);
    assert.equal(second.clock.now(), new TestClock().now());
  } finally {
    await first.close();
    await second.close();
  }
});

test("disconnected participant leaves at 60 seconds; room closes at two hours", async () => {
  const fixture = createRoomFixture();
  try {
    const room = await fixture.create("Host", 2);
    await fixture.connect(room);
    const guest = await fixture.join(room.roomId, "Guest", room.inviteCredential);
    await fixture.connect(guest);
    await fixture.disconnect(guest);
    await fixture.advanceBy(TEST_INTERVALS.reconnectGraceMs - 1);
    assert.equal((await fixture.rooms.getRoom(room.roomId)).occupancy.temporarilyDisconnected, 1);
    await fixture.advanceBy(1);
    assert.equal((await fixture.rooms.getRoom(room.roomId)).occupancy.occupied, 1);
    await fixture.advanceBy(TEST_INTERVALS.roomDurationMs - TEST_INTERVALS.reconnectGraceMs - 1);
    assert.equal((await fixture.rooms.getRoom(room.roomId)).status, "active");
    await fixture.advanceBy(1);
    await assert.rejects(() => fixture.rooms.getRoom(room.roomId),
      (error: unknown) => typeof error === "object" && error !== null &&
        "code" in error && error.code === "ROOM_NOT_FOUND");
  } finally {
    await fixture.close();
  }
});

test("media tracks stop independently and emit ended once", () => {
  const media = new FakeMediaFixture();
  const local = media.cameraAndMicrophone();
  const [camera, microphone] = local.getTracks();
  assert.ok(camera && microphone);
  let ended = 0;
  camera.addEventListener("ended", () => { ended++; });
  camera.stop();
  camera.stop();
  assert.equal(ended, 0);
  assert.equal(camera.readyState, "ended");
  assert.equal(microphone.readyState, "live");
  const screen = media.screen(true);
  assert.deepEqual(screen.getTracks().map((track) => track.source), ["screen", "screen_audio"]);
  const screenTrack = screen.getVideoTracks()[0];
  assert.ok(screenTrack);
  screenTrack.addEventListener("ended", () => { ended++; });
  screenTrack.endExternally();
  screenTrack.endExternally();
  assert.equal(ended, 1);
  media.stopAll();
  assert.equal(microphone.readyState, "ended");
  assert.equal(screen.getAudioTracks()[0]?.readyState, "ended");
});

test("fake SFU scripts success, partial success, stale, 401, 429 and 5xx", async () => {
  const fixture = createRoomFixture();
  try {
    const room = await fixture.create();
    const identity = { roomId: room.roomId, participantId: room.participantId, generation: 0 };
    const bootstrap = await fixture.sfu.bootstrap(identity);
    assert.equal(bootstrap.appId, "fake-sfu");
    assert.deepEqual(bootstrap.iceServers, []);
    const publishId = bootstrap.publishSessionData.sessionId as string;
    const receiveId = bootstrap.receiveSessionData.sessionId as string;
    assert.notEqual(publishId, receiveId);
    const tracks = [{ trackName: "camera" as const }, { trackName: "microphone" as const }];
    fixture.sfu.enqueue("publishTracks", "partial_success");
    const partial = await fixture.sfu.publishTracks({ sessionId: publishId, tracks });
    assert.deepEqual(partial.results.map((item) => item.status), ["accepted", "failed"]);
    await fixture.sfu.renegotiate({ sessionId: publishId, offerSdp: "fixture-offer" });
    const published = await fixture.sfu.publishTracks({ sessionId: publishId, tracks: [tracks[1]!] });
    assert.equal(published.results[0]?.status, "accepted");
    await fixture.sfu.renegotiate({ sessionId: publishId, offerSdp: "fixture-offer" });
    fixture.sfu.enqueue("subscribeTracks", "partial_success");
    const subscriptions = await fixture.sfu.subscribeTracks({ sessionId: receiveId,
      tracks: tracks.map((track) => ({ publisherSessionId: publishId, trackName: track.trackName })) });
    assert.deepEqual(subscriptions.results.map((item) => item.status), ["accepted", "failed"]);
    const anotherRoom = await fixture.create("Other host");
    const otherSession = await fixture.sfu.createSession({
      roomId: anotherRoom.roomId, participantId: anotherRoom.participantId,
      mediaGeneration: 0, role: "receive",
    });
    await assert.rejects(() => fixture.sfu.subscribeTracks({ sessionId: otherSession.sessionId,
      tracks: [{ publisherSessionId: publishId, trackName: "camera" }] }),
    (error: unknown) => error instanceof FakeSfuError && error.status === 403);
    for (const [mode, status] of [
      ["stale_session", 409], ["unauthorized", 401], ["rate_limited", 429], ["server_error", 503],
    ] as const) {
      const operation: FakeSfuOperation = "publishTracks";
      fixture.sfu.enqueue(operation, mode);
      await assert.rejects(() => fixture.sfu.publishTracks({ sessionId: publishId, tracks }),
        (error: unknown) => error instanceof FakeSfuError && error.status === status);
    }
    await fixture.sfu.closeSession(publishId);
    await assert.rejects(() => fixture.sfu.publishTracks({ sessionId: publishId, tracks }),
      (error: unknown) => error instanceof FakeSfuError && error.code === "STALE_SESSION");
    const replacement = await fixture.sfu.createSession({
      roomId: identity.roomId, participantId: identity.participantId,
      mediaGeneration: identity.generation, role: "publish",
    });
    assert.equal(replacement.role, "publish");
    assert.equal(fixture.sfu.calls.some((call) => "credential" in call), false);
  } finally {
    await fixture.close();
  }
});

test("redaction fixture rejects canaries and secret keys without echoing either", () => {
  const canary = randomUUID();
  const redaction = createRedactionFixture([canary]);
  redaction.assertArtifactSafe({ event: { type: "room:snapshot", roomRevision: 1 } });
  assert.throws(() => redaction.assertArtifactSafe({ error: `leaked ${canary}` }),
    (error: unknown) => error instanceof Error && !error.message.includes(canary));
  assert.throws(() => redaction.assertArtifactSafe({ participantToken: "redacted" }),
    (error: unknown) => error instanceof Error && !error.message.includes("participantToken"));
});
