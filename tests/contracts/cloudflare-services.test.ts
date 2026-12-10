import assert from "node:assert/strict";
import test from "node:test";
import { generateParticipantId, generateRoomId } from "../../packages/contracts/src/ids.js";
import { PublicationService } from "../../apps/api/src/sfu/publication-service.js";
import { SessionService } from "../../apps/api/src/sfu/session-service.js";
import { SfuProviderError } from "../../apps/api/src/sfu/sfu-connection-api.js";
import { FakeSfuConnectionApi } from "../fixtures/fake-sfu.js";

const identity = () => ({ roomId: generateRoomId(), participantId: generateParticipantId(), mediaGeneration: 1 });

test("session pairs are stable per generation, bootstrap is minimal, and cleanup can be retried", async () => {
  const fake = new FakeSfuConnectionApi();
  const sessions = new SessionService(fake, "public-app-id");
  const member = identity();
  const [first, repeated] = await Promise.all([
    sessions.ensureSessions(member), sessions.ensureSessions(member),
  ]);
  assert.deepEqual(first, repeated);
  assert.notEqual(first.publishSessionId, first.receiveSessionId);
  assert.deepEqual(sessions.findBySessionId(first.publishSessionId), first);
  const next = await sessions.ensureSessions({ ...member, mediaGeneration: 2 });
  assert.notEqual(next.publishSessionId, first.publishSessionId);
  const bootstrap = await sessions.mediaBootstrap(member, [{ urls: "stun:fixture" }]);
  assert.deepEqual(bootstrap.publishSessionData, { sessionId: first.publishSessionId });
  assert.deepEqual(bootstrap.receiveSessionData, { sessionId: first.receiveSessionId });
  assert.deepEqual(Object.keys(bootstrap).sort(),
    ["appId", "iceServers", "publishSessionData", "receiveSessionData"].sort());

  fake.enqueue("closeSession", "server_error");
  await assert.rejects(() => sessions.closeParticipant(member), /cleanup failed/);
  assert.deepEqual(sessions.findBySessionId(first.publishSessionId), first);
  await sessions.closeParticipant(member);
  assert.equal(sessions.findBySessionId(first.publishSessionId), null);
  await sessions.closeRoom(member.roomId);
  await sessions.closeRoom(member.roomId);
  assert.equal(fake.activeSessionCount, 0);
});

test("partial publication retains successful track and retries only the failed entry", async () => {
  const fake = new FakeSfuConnectionApi();
  const sessions = new SessionService(fake, "public-app-id");
  const publications = new PublicationService(fake, sessions);
  const publisher = identity();
  fake.enqueue("publishTracks", "partial_success");
  const first = await publications.publish(publisher, ["camera", "microphone"]);
  assert.deepEqual(first.results.map((result) => result.status), ["accepted", "failed"]);
  assert.equal(publications.publicationsForRoom(publisher.roomId).length, 1);
  const pair = sessions.get(publisher)!;
  await fake.renegotiate({ sessionId: pair.publishSessionId, offerSdp: "fixture-offer" });
  const repeated = await publications.publish(publisher, ["camera", "microphone"]);
  assert.deepEqual(repeated.results.map((result) => result.status), ["accepted", "accepted"]);
  assert.deepEqual(fake.calls.filter((call) => call.operation === "publishTracks")
    .map((call) => call.trackNames), [["camera", "microphone"], ["microphone"]]);
  await fake.renegotiate({ sessionId: pair.publishSessionId, offerSdp: "fixture-offer" });
  const camera = { ...publisher, trackName: "camera" as const };
  const update = await publications.updatePublication(camera, false);
  assert.equal(update.status, "accepted");
  assert.equal(publications.getPublication(camera)?.enabled, false);

  const receiver = { ...identity(), roomId: publisher.roomId };
  const subscribed = await publications.subscribe(receiver, [camera]);
  assert.equal(subscribed.results[0]?.status, "accepted");
  assert.equal(publications.subscriptionsForParticipant(receiver).length, 1);
  await fake.renegotiate({ sessionId: sessions.get(receiver)!.receiveSessionId, offerSdp: "fixture-offer" });
  await publications.closePublication(camera);
  assert.equal(publications.getPublication(camera), null);
  assert.equal(publications.subscriptionsForParticipant(receiver).length, 0);
  await publications.closeRoom(publisher.roomId);
  await publications.closeRoom(publisher.roomId);
  assert.equal(fake.activeSessionCount, 0);
  assert.equal(fake.activeTrackCount, 0);
});

test("cross-room subscription is rejected before creating a provider session", async () => {
  const fake = new FakeSfuConnectionApi();
  const sessions = new SessionService(fake, "public-app-id");
  const publications = new PublicationService(fake, sessions);
  const publisher = identity();
  await publications.publish(publisher, ["camera"]);
  const receiver = identity();
  const before = fake.activeSessionCount;
  await assert.rejects(() => publications.subscribe(receiver, [
    { ...publisher, trackName: "camera" },
  ]), (error: unknown) => error instanceof SfuProviderError && error.status === 403);
  assert.equal(fake.activeSessionCount, before);
  assert.equal(sessions.get(receiver), null);
});
