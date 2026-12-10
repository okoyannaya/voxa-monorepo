import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { generateParticipantId, generateRoomId } from "@voxa/contracts/ids";
import { serializeError } from "../errors/serialize.js";
import { CloudflareTurnClient, type TurnCredentialContext } from "./cloudflare-turn-client.js";

const context = (): TurnCredentialContext => ({
  roomId: generateRoomId(), participantId: generateParticipantId(),
  mediaGeneration: 1, flow: "media_bootstrap",
});

function response(iceServers: unknown, extra: Record<string, unknown> = {}, status = 200): Response {
  return new Response(JSON.stringify({ iceServers, ...extra }), {
    status, headers: { "content-type": "application/json" },
  });
}

test("posts fixed TTL and returns only STUN, UDP, TCP and TLS/443 ICE fields", async () => {
  const keyId = randomUUID();
  const apiToken = randomUUID();
  const diagnostics = randomUUID();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const providerIce = [
    { urls: "stun:stun.cloudflare.com:3478", region: diagnostics },
    { urls: ["turn:turn.cloudflare.com:3478?transport=udp",
      "turn:turn.cloudflare.com:3478?transport=tcp"],
    username: "user-1", credential: "pass-1", providerDiagnostics: diagnostics },
    { urls: "turns:turn.cloudflare.com:443?transport=tcp",
      username: "user-2", credential: "pass-2", keyId, apiToken },
  ];
  const client = new CloudflareTurnClient({
    keyId, apiToken, authorize: () => true,
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return response(providerIce, { diagnostics, keyId, apiToken });
    },
  });
  const iceServers = await client.getIceServers(context());
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url,
    `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`);
  assert.equal(calls[0]?.init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { ttl: 86_400 });
  assert.equal(new Headers(calls[0]?.init.headers).get("authorization"), `Bearer ${apiToken}`);
  assert.deepEqual(iceServers, [
    { urls: "stun:stun.cloudflare.com:3478" },
    { urls: ["turn:turn.cloudflare.com:3478?transport=udp",
      "turn:turn.cloudflare.com:3478?transport=tcp"],
    username: "user-1", credential: "pass-1" },
    { urls: "turns:turn.cloudflare.com:443?transport=tcp",
      username: "user-2", credential: "pass-2" },
  ]);
  const payload = JSON.stringify(iceServers);
  for (const secret of [keyId, apiToken, diagnostics]) assert.equal(payload.includes(secret), false);
});

test("refresh is authorized, near-expiry only, coalesced and isolated by generation", async () => {
  let time = 0;
  let allowed = true;
  let requests = 0;
  const client = new CloudflareTurnClient({
    keyId: "test-key", apiToken: "test-token", now: () => time,
    authorize: () => allowed,
    fetchImpl: async () => {
      requests++;
      return response([{ urls: "turns:turn.cloudflare.com:443?transport=tcp",
        username: `user-${requests}`, credential: `pass-${requests}` }]);
    },
  });
  const member = context();
  const [first, concurrent] = await Promise.all([
    client.getIceServers(member), client.getIceServers(member),
  ]);
  assert.deepEqual(first, concurrent);
  assert.equal(requests, 1);
  first[0]!.urls = "stun:mutated.invalid";
  assert.notDeepEqual(await client.getIceServers(member), first);
  assert.equal(requests, 1);
  time = 86_400_000 - 300_000;
  const refreshed = await client.getIceServers({ ...member, flow: "media_recovery" });
  assert.equal(refreshed[0]?.username, "user-2");
  assert.equal(requests, 2);
  allowed = false;
  await assert.rejects(() => client.getIceServers(member),
    (error: unknown) => serializeError(error).error.code === "INVALID_TOKEN");
  assert.equal(requests, 2);
  allowed = true;
  await client.getIceServers({ ...member, mediaGeneration: 2, flow: "media_recovery" });
  assert.equal(requests, 3);
  client.forgetParticipant(member.roomId, member.participantId);
  await client.getIceServers(member);
  assert.equal(requests, 4);
});

test("provider failures become safe SFU_UNAVAILABLE without room mutation", async () => {
  const keyId = randomUUID();
  const apiToken = randomUUID();
  const member = context();
  const room = { status: "active", participants: 2 };
  const cases: Array<() => Promise<Response>> = [
    async () => response([], { error: { message: apiToken } }, 503),
    async () => response([], { errors: [{ message: keyId }] }),
    async () => response([{ urls: "turn:turn.cloudflare.com:3478?transport=udp" }]),
    async () => response([{ urls: "turns:turn.cloudflare.com:443?transport=tcp",
      username: "user", credential: apiToken }]),
    async () => { throw new Error(`provider failure ${apiToken}`); },
  ];
  for (const makeResponse of cases) {
    const client = new CloudflareTurnClient({
      keyId, apiToken, authorize: () => room.status === "active",
      fetchImpl: makeResponse,
    });
    const failure = await client.getIceServers(member).then(() => null, (error: unknown) => error);
    assert.deepEqual(serializeError(failure), {
      error: { code: "SFU_UNAVAILABLE", message: "Media service unavailable" },
    });
    assert.equal(String(failure).includes(apiToken), false);
    assert.equal(String(failure).includes(keyId), false);
    assert.deepEqual(room, { status: "active", participants: 2 });
  }
});

test("participant removal invalidates an in-flight credential response", async () => {
  let release!: (response: Response) => void;
  let started!: () => void;
  const called = new Promise<void>((resolve) => { started = resolve; });
  let requests = 0;
  const client = new CloudflareTurnClient({
    keyId: "test-key", apiToken: "test-token", authorize: () => true,
    fetchImpl: async () => {
      requests++;
      if (requests > 1) return response([{ urls: "stun:stun.cloudflare.com:3478" }]);
      return new Promise<Response>((resolve) => { release = resolve; started(); });
    },
  });
  const member = context();
  const pending = client.getIceServers(member);
  await called;
  client.forgetParticipant(member.roomId, member.participantId);
  release(response([{ urls: "stun:stun.cloudflare.com:3478" }]));
  await assert.rejects(() => pending,
    (error: unknown) => serializeError(error).error.code === "INVALID_TOKEN");
  await client.getIceServers(member);
  assert.equal(requests, 2);
});
