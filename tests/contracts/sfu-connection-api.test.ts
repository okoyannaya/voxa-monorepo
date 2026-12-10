import assert from "node:assert/strict";
import test from "node:test";
import { generateRoomId } from "../../packages/contracts/src/ids.js";
import {
  providerRetryDecision, SfuProviderError, type SfuConnectionApi,
  type SfuTrackFailure,
} from "../../apps/api/src/sfu/sfu-connection-api.js";
import { FakeSfuConnectionApi, FakeSfuError } from "../fixtures/fake-sfu.js";
import { fixtureParticipantId } from "../fixtures/room-fixture.js";
import type { SocketServerOptions } from "../../apps/api/src/ws/socket-server.js";

function identity(roomIndex = 1, participantIndex = 1) {
  return {
    roomId: generateRoomId(),
    participantId: fixtureParticipantId(roomIndex, participantIndex),
    mediaGeneration: 0,
  };
}

test("fake implements the provider-neutral interface with distinct session roles", async () => {
  const provider: SfuConnectionApi = new FakeSfuConnectionApi();
  const member = identity();
  const publisher = await provider.createSession({ ...member, role: "publish" });
  const receiver = await provider.createSession({ ...member, role: "receive" });
  assert.notEqual(publisher.sessionId, receiver.sessionId);
  assert.equal(publisher.correlationId, `${member.roomId}:${member.participantId}:0`);

  const published = await provider.publishTracks({ sessionId: publisher.sessionId,
    tracks: [{ trackName: "camera" }, { trackName: "microphone" }] });
  assert.deepEqual(published.results.map((result) => result.status), ["accepted", "accepted"]);
  assert.equal(published.negotiationRequired, true);
  await assert.rejects(() => provider.publishTracks({ sessionId: publisher.sessionId,
    tracks: [{ trackName: "screen" }] }),
  (error: unknown) => error instanceof SfuProviderError && error.status === 409);
  const negotiated = await provider.renegotiate({ sessionId: publisher.sessionId, offerSdp: "fixture-offer" });
  assert.match(negotiated.answerSdp, /^fake-answer-/);
  const restarted = await provider.renegotiate({
    sessionId: publisher.sessionId, offerSdp: "fixture-ice-restart", iceRestart: true,
  });
  assert.match(restarted.answerSdp, /^fake-answer-/);

  const subscriptions = await provider.subscribeTracks({ sessionId: receiver.sessionId,
    tracks: [{ publisherSessionId: publisher.sessionId, trackName: "camera" }] });
  assert.equal(subscriptions.results[0]?.status, "accepted");
  assert.equal(subscriptions.results[0]?.publisherSessionId, publisher.sessionId);
  await provider.renegotiate({ sessionId: receiver.sessionId, offerSdp: "fixture-offer" });
  assert.equal((await provider.inspectSession(receiver.sessionId)).tracks.length, 1);
  await assert.rejects(() => provider.publishTracks({ sessionId: receiver.sessionId,
    tracks: [{ trackName: "camera" }] }),
  (error: unknown) => error instanceof SfuProviderError && error.status === 409);
});

test("partial results preserve accepted resources and retry only failed track", async () => {
  const fake = new FakeSfuConnectionApi();
  const member = identity();
  const publisher = await fake.createSession({ ...member, role: "publish" });
  fake.enqueue("publishTracks", "partial_success");
  const first = await fake.publishTracks({ sessionId: publisher.sessionId,
    tracks: [{ trackName: "camera" }, { trackName: "microphone" }] });
  assert.equal(first.results[0]?.status, "accepted");
  assert.equal(first.results[1]?.status, "failed");
  assert.equal(first.results[1]?.failure?.retryable, true);
  await fake.renegotiate({ sessionId: publisher.sessionId, offerSdp: "fixture-offer" });
  const retried = await fake.publishTracks({ sessionId: publisher.sessionId,
    tracks: [{ trackName: "microphone" }] });
  assert.equal(retried.results[0]?.status, "accepted");
  assert.equal((await fake.inspectSession(publisher.sessionId)).tracks.length, 2);

  const receiver = await fake.createSession({ ...member, role: "receive" });
  fake.enqueue("subscribeTracks", "partial_success");
  const subscribed = await fake.subscribeTracks({ sessionId: receiver.sessionId,
    tracks: ["camera", "microphone"].map((trackName) => ({
      publisherSessionId: publisher.sessionId,
      trackName: trackName as "camera" | "microphone",
    })) });
  assert.deepEqual(subscribed.results.map((result) => result.status), ["accepted", "failed"]);
  await fake.renegotiate({ sessionId: receiver.sessionId, offerSdp: "fixture-offer" });
  await fake.subscribeTracks({ sessionId: receiver.sessionId,
    tracks: [{ publisherSessionId: publisher.sessionId, trackName: "microphone" }] });
  assert.equal((await fake.inspectSession(receiver.sessionId)).tracks.length, 2);
});

test("same-session mutations wait for the required negotiation", async () => {
  const fake = new FakeSfuConnectionApi();
  const publisher = await fake.createSession({ ...identity(), role: "publish" });
  const [published, negotiated] = await Promise.all([
    fake.publishTracks({ sessionId: publisher.sessionId, tracks: [{ trackName: "camera" }] }),
    fake.renegotiate({ sessionId: publisher.sessionId, offerSdp: "fixture-offer" }),
  ]);
  assert.equal(published.negotiationRequired, true);
  assert.match(negotiated.answerSdp, /^fake-answer-/);
  assert.equal((await fake.inspectSession(publisher.sessionId)).negotiationRequired, false);
  assert.deepEqual(fake.calls.slice(1, 3).map((call) => call.operation),
    ["publishTracks", "renegotiate"]);
});

test("retry policy separates credentials, stale sessions and transient failures", async () => {
  const cases = [
    ["unauthorized", 401, "terminal"],
    ["forbidden", 403, "terminal"],
    ["stale_session", 409, "replace_session"],
    ["timeout", 408, "retry"],
    ["rate_limited", 429, "retry"],
    ["server_error", 503, "retry"],
    ["network_error", undefined, "retry"],
  ] as const;
  for (const [mode, status, action] of cases) {
    const fake = new FakeSfuConnectionApi();
    fake.enqueue("createSession", mode);
    const failure = await fake.createSession({ ...identity(), role: "publish" }).then(
      () => null, (error: unknown) => error,
    );
    assert.ok(failure instanceof FakeSfuError);
    assert.equal(failure.status, status);
    assert.equal(providerRetryDecision(failure, "createSession", 1).action, action);
    assert.equal(providerRetryDecision(failure, "closeTracks", 1).action, "terminal");
  }
  assert.deepEqual(providerRetryDecision(new SfuProviderError("rate_limited", 429, 50_000),
    "publishTracks", 1), { action: "retry", delayMs: 30_000 });
  assert.deepEqual(providerRetryDecision(new SfuProviderError("server_error", 500),
    "publishTracks", 3), { action: "terminal" });
  const failedTrack: SfuTrackFailure = { code: "TRACK_FAILED", retryable: true };
  assert.deepEqual(providerRetryDecision(failedTrack, "publishTracks", 2),
    { action: "retry", delayMs: 1_000 });
  assert.deepEqual(providerRetryDecision(failedTrack, "createSession", 1), { action: "terminal" });
  assert.deepEqual(providerRetryDecision({ code: "TRACK_NOT_FOUND", retryable: false },
    "subscribeTracks", 1), { action: "terminal" });
});

test("close tracks and sessions are idempotent and remove remote subscriptions", async () => {
  const fake = new FakeSfuConnectionApi();
  const member = identity();
  const publisher = await fake.createSession({ ...member, role: "publish" });
  const receiver = await fake.createSession({ ...member, role: "receive" });
  const published = await fake.publishTracks({ sessionId: publisher.sessionId,
    tracks: [{ trackName: "camera" }] });
  await fake.renegotiate({ sessionId: publisher.sessionId, offerSdp: "fixture-offer" });
  await fake.subscribeTracks({ sessionId: receiver.sessionId,
    tracks: [{ publisherSessionId: publisher.sessionId, trackName: "camera" }] });
  await fake.renegotiate({ sessionId: receiver.sessionId, offerSdp: "fixture-offer" });
  const trackId = published.results[0]?.trackId;
  assert.ok(trackId);
  await fake.closeTracks({ sessionId: publisher.sessionId, trackIds: [trackId] });
  await fake.closeTracks({ sessionId: publisher.sessionId, trackIds: [trackId] });
  assert.equal((await fake.inspectSession(receiver.sessionId)).tracks.length, 0);
  await fake.closeSession(publisher.sessionId);
  await fake.closeSession(publisher.sessionId);
  await fake.closeSession(receiver.sessionId);
  assert.equal(fake.activeTrackCount, 0);
  assert.equal(fake.activeSessionCount, 0);
  assert.equal((await fake.inspectSession(publisher.sessionId)).state, "closed");
  assert.equal(fake.calls.some((call) => "offerSdp" in call || "secret" in call), false);
});

test("cross-room subscribe is denied and partial bootstrap rolls back its first session", async () => {
  const fake = new FakeSfuConnectionApi();
  const first = identity(1, 1);
  const other = identity(2, 1);
  const publisher = await fake.createSession({ ...first, role: "publish" });
  const receiver = await fake.createSession({ ...other, role: "receive" });
  await fake.publishTracks({ sessionId: publisher.sessionId, tracks: [{ trackName: "camera" }] });
  await assert.rejects(() => fake.subscribeTracks({ sessionId: receiver.sessionId,
    tracks: [{ publisherSessionId: publisher.sessionId, trackName: "camera" }] }),
  (error: unknown) => error instanceof FakeSfuError && error.status === 403);
  await fake.closeSession(publisher.sessionId);
  await fake.closeSession(receiver.sessionId);

  const rollback = new FakeSfuConnectionApi();
  rollback.enqueue("createSession", "success");
  rollback.enqueue("createSession", "unauthorized");
  await assert.rejects(() => rollback.bootstrap({
    roomId: first.roomId, participantId: first.participantId, generation: first.mediaGeneration,
  }),
    (error: unknown) => error instanceof FakeSfuError && error.status === 401);
  assert.equal(rollback.activeSessionCount, 0);
});

test("fake bootstrap is assignable to the WSS media callback", async () => {
  const fake = new FakeSfuConnectionApi();
  const member = identity();
  const callback: NonNullable<SocketServerOptions["getMediaBootstrap"]> = fake.bootstrap;
  const media = await callback({
    roomId: member.roomId, participantId: member.participantId, generation: 2,
  });
  const publishId = media.publishSessionData.sessionId as string;
  const receiveId = media.receiveSessionData.sessionId as string;
  assert.notEqual(publishId, receiveId);
  assert.equal((await fake.inspectSession(publishId)).mediaGeneration, 2);
  assert.equal((await fake.inspectSession(receiveId)).role, "receive");
});
