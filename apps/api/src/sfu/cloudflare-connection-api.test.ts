import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { generateParticipantId, generateRoomId } from "@voxa/contracts/ids";
import { SfuProviderError } from "./sfu-connection-api.js";
import { CloudflareConnectionApi } from "./cloudflare-connection-api.js";

type Reply = Response | Error;

function fixture(replies: Reply[]) {
  const secret = randomUUID();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const delays: number[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const reply = replies.shift();
    if (!reply) throw new Error("Unscripted fetch");
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const api = new CloudflareConnectionApi({
    appId: "fixture-app", appSecret: secret, fetchImpl,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  return { api, calls, delays, secret };
}

function json(value: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json", ...headers },
  });
}

const identity = () => ({ roomId: generateRoomId(), participantId: generateParticipantId(), mediaGeneration: 2 });

test("native fetch adapter calls every pinned v1 operation and stores role-specific IDs", async () => {
  const f = fixture([
    json({ sessionId: "publish-1" }),
    json({ sessionId: "receive-1" }),
    json({ tracks: [{ trackName: "camera", mid: "mid-0" },
      { trackName: "microphone", mid: "mid-1" }] }),
    json({ sessionDescription: { type: "answer", sdp: "fixture-answer-publish" } }),
    json({ tracks: [{ trackName: "camera", mid: "remote-mid-0" }] }),
    json({ sessionDescription: { type: "answer", sdp: "fixture-answer-receive" } }),
    json({ tracks: [{ trackName: "camera", trackId: "mid-0", status: "active" }] }),
    json({ sessionId: "publish-1" }),
    new Response(null, { status: 204 }),
  ]);
  const member = identity();
  const publish = await f.api.createSession({ ...member, role: "publish" });
  const receive = await f.api.createSession({ ...member, role: "receive" });
  assert.notEqual(publish.sessionId, receive.sessionId);
  assert.equal(publish.mediaGeneration, 2);
  const tracks = await f.api.publishTracks({ sessionId: publish.sessionId,
    tracks: [{ trackName: "camera" }, { trackName: "microphone" }] });
  assert.deepEqual(tracks.results.map((item) => item.trackId), ["mid-0", "mid-1"]);
  assert.equal((await f.api.renegotiate({ sessionId: publish.sessionId,
    offerSdp: "fixture-offer" })).answerSdp, "fixture-answer-publish");
  const subscribed = await f.api.subscribeTracks({ sessionId: receive.sessionId,
    tracks: [{ publisherSessionId: publish.sessionId, trackName: "camera" }] });
  assert.equal(subscribed.results[0]?.trackId, "remote-mid-0");
  await f.api.renegotiate({ sessionId: receive.sessionId, offerSdp: "fixture-offer" });
  const updated = await f.api.updateTracks({ sessionId: publish.sessionId,
    tracks: [{ trackId: "mid-0", trackName: "camera", enabled: false }] });
  assert.equal(updated.results[0]?.status, "accepted");
  assert.equal((await f.api.inspectSession(publish.sessionId)).tracks.length, 2);
  await f.api.closeTracks({ sessionId: publish.sessionId, trackIds: ["mid-0"] });
  await f.api.closeTracks({ sessionId: publish.sessionId, trackIds: ["mid-0"] });
  assert.equal(f.calls.length, 9);
  assert.deepEqual(f.calls.map((call) => [call.init.method,
    new URL(call.url).pathname]), [
    ["POST", "/v1/apps/fixture-app/sessions/new"],
    ["POST", "/v1/apps/fixture-app/sessions/new"],
    ["POST", "/v1/apps/fixture-app/sessions/publish-1/tracks/new"],
    ["PUT", "/v1/apps/fixture-app/sessions/publish-1/renegotiate"],
    ["POST", "/v1/apps/fixture-app/sessions/receive-1/tracks/new"],
    ["PUT", "/v1/apps/fixture-app/sessions/receive-1/renegotiate"],
    ["PUT", "/v1/apps/fixture-app/sessions/publish-1/tracks/update"],
    ["GET", "/v1/apps/fixture-app/sessions/publish-1"],
    ["PUT", "/v1/apps/fixture-app/sessions/publish-1/tracks/close"],
  ]);
  for (const call of f.calls) {
    assert.equal(new Headers(call.init.headers).get("authorization"), `Bearer ${f.secret}`);
    assert.equal(new Headers(call.init.headers).get("content-type"), "application/json");
  }
  assert.equal(JSON.stringify({ publish, receive, tracks, subscribed, updated }).includes(f.secret), false);
});

test("partial track response preserves success and rejects top-level errors safely", async () => {
  const secret = randomUUID();
  const f = fixture([
    json({ sessionId: "publish-2" }),
    json({ errors: [{ message: secret }], tracks: [
      { trackName: "camera", trackId: "camera-id" },
      { trackName: "microphone", status: "failed", error: { status: 429, message: secret } },
    ] }),
    json({ sessionDescription: { sdp: "answer" } }),
    json({ error: { message: secret } }),
  ]);
  const session = await f.api.createSession({ ...identity(), role: "publish" });
  const partial = await f.api.publishTracks({ sessionId: session.sessionId,
    tracks: [{ trackName: "camera" }, { trackName: "microphone" }] });
  assert.deepEqual(partial.results.map((item) => item.status), ["accepted", "failed"]);
  assert.equal(partial.results[1]?.failure?.retryable, true);
  await f.api.renegotiate({ sessionId: session.sessionId, offerSdp: "offer" });
  const failure = await f.api.publishTracks({ sessionId: session.sessionId,
    tracks: [{ trackName: "microphone" }] }).then(() => null, (error: unknown) => error);
  assert.ok(failure instanceof SfuProviderError);
  assert.equal(failure.kind, "invalid_request");
  assert.equal(JSON.stringify(failure).includes(secret), false);
  assert.equal(JSON.stringify(partial).includes(secret), false);
});

test("retries only transient transport failures and never retries close or credentials", async () => {
  const transient = fixture([
    new Error("network detail must not escape"),
    json({ error: "server detail" }, 503),
    json({ sessionId: "recovered" }),
  ]);
  const session = await transient.api.createSession({ ...identity(), role: "publish" });
  assert.equal(session.sessionId, "recovered");
  assert.deepEqual(transient.delays, [500, 1_000]);
  assert.equal(transient.calls.length, 3);

  const rate = fixture([
    json({ error: "rate" }, 429, { "retry-after": "2" }),
    json({ sessionId: "after-rate" }),
  ]);
  await rate.api.createSession({ ...identity(), role: "publish" });
  assert.deepEqual(rate.delays, [2_000]);

  for (const status of [401, 403]) {
    const f = fixture([json({ error: `secret ${randomUUID()}` }, status)]);
    await assert.rejects(() => f.api.createSession({ ...identity(), role: "publish" }),
      (error: unknown) => error instanceof SfuProviderError && error.status === status &&
        !error.message.includes(f.secret));
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.delays, []);
  }

  const close = fixture([
    json({ sessionId: "close-1" }),
    json({ tracks: [{ trackName: "camera", trackId: "track-1" }] }),
    json({ error: "unavailable" }, 503),
  ]);
  const created = await close.api.createSession({ ...identity(), role: "publish" });
  await close.api.publishTracks({ sessionId: created.sessionId, tracks: [{ trackName: "camera" }] });
  await assert.rejects(() => close.api.closeTracks({ sessionId: created.sessionId,
    trackIds: ["track-1"] }), (error: unknown) => error instanceof SfuProviderError && error.status === 503);
  assert.equal(close.calls.length, 3);
  assert.deepEqual(close.delays, []);
});

test("initial offer, numeric per-track failure and failed close preserve local resources", async () => {
  const f = fixture([
    json({ sessionId: "publish-3" }),
    json({ sessionDescription: { type: "answer", sdp: "initial-answer" } }),
    json({ tracks: [
      { trackName: "camera", trackId: "camera-id" },
      { trackName: "microphone", status: 429 },
    ] }),
    json({ tracks: [{ trackId: "camera-id", status: 503 }] }),
    json({ sessionId: "publish-3" }),
    new Response(null, { status: 204 }),
  ]);
  const session = await f.api.createSession({ ...identity(), role: "publish" });
  assert.equal((await f.api.renegotiate({ sessionId: session.sessionId,
    offerSdp: "initial-offer" })).answerSdp, "initial-answer");
  const batch = await f.api.publishTracks({ sessionId: session.sessionId,
    tracks: [{ trackName: "camera" }, { trackName: "microphone" }] });
  assert.deepEqual(batch.results.map((result) => result.status), ["accepted", "failed"]);
  assert.equal(batch.results[1]?.failure?.retryable, true);
  await assert.rejects(() => f.api.closeSession(session.sessionId),
    (error: unknown) => error instanceof SfuProviderError);
  assert.equal((await f.api.inspectSession(session.sessionId)).tracks.length, 1);
  await f.api.closeSession(session.sessionId);
  await f.api.closeSession(session.sessionId);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/tracks/close")).length, 2);
});
