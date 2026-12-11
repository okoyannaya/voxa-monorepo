import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RATE_LIMIT_CONFIG } from "../config/types.js";
import { ApiError } from "../errors/api-error.js";
import { TokenBucketRateLimiter, validateRateLimitConfig } from "./token-bucket.js";

test("configuration requires every dimension and the explicit trusted key", () => {
  assert.equal(Object.keys(validateRateLimitConfig(DEFAULT_RATE_LIMIT_CONFIG)).length, 7);
  assert.throws(() => validateRateLimitConfig({ ...DEFAULT_RATE_LIMIT_CONFIG,
    join: { ...DEFAULT_RATE_LIMIT_CONFIG.join, key: "sourceIp" } }), TypeError);
  assert.throws(() => validateRateLimitConfig({ ...DEFAULT_RATE_LIMIT_CONFIG,
    extra: { capacity: 1, refillPerSecond: 1, key: "sourceIp" } }), TypeError);
  assert.throws(() => validateRateLimitConfig({ ...DEFAULT_RATE_LIMIT_CONFIG,
    chat: { ...DEFAULT_RATE_LIMIT_CONFIG.chat, refillPerSecond: 0 } }), TypeError);
});

test("join key binds room, source IP and a hashed credential; refill returns retryAfterMs", () => {
  let now = 0;
  const limiter = new TokenBucketRateLimiter(DEFAULT_RATE_LIMIT_CONFIG,
    () => now, Buffer.alloc(32, 7));
  const key = { roomId: "room-a", sourceIp: "192.0.2.1", inviteCredential: "secret-a" };
  for (let i = 0; i < 3; i++) limiter.consume("join", key);
  assert.throws(() => limiter.consume("join", key), (error: unknown) =>
    error instanceof ApiError && error.code === "RATE_LIMITED" && error.retryAfterMs === 20_000);
  limiter.consume("join", { ...key, roomId: "room-b" });
  limiter.consume("join", { ...key, sourceIp: "192.0.2.2" });
  limiter.consume("join", { ...key, inviteCredential: "secret-b" });
  now += 20_000;
  limiter.consume("join", key);
});

test("chat and reaction buckets are independent and room cleanup resets room keys", () => {
  const limiter = new TokenBucketRateLimiter();
  const context = { roomId: "room", participantId: "participant" };
  for (let i = 0; i < 10; i++) limiter.consume("chat", context);
  assert.throws(() => limiter.consume("chat", context), (error: unknown) =>
    error instanceof ApiError && error.retryAfterMs === 2_000);
  limiter.consume("reaction", context);
  limiter.forgetRoom("room");
  limiter.consume("chat", context);
});
