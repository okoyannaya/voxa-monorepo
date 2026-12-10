import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../app.js";
import type { ApiConfig } from "../config/types.js";
import { ApiError } from "./api-error.js";
import { errorHttpStatus, normalizeHttpError, serializeError } from "./serialize.js";

test("nested errors include only public code, message and valid retry delay", () => {
  const error = new ApiError("TOKEN_REPLAYED");
  Object.assign(error, { hash: "secret-hash", comparison: "not equal" });
  const response = serializeError(error);
  assert.deepEqual(response, {
    error: { code: "TOKEN_REPLAYED", message: "Credential already used" },
  });
  assert.equal(errorHttpStatus(error), 401);
  assert.doesNotMatch(JSON.stringify(response), /secret-hash|comparison|stack|not equal/);
  assert.deepEqual(serializeError(new ApiError("RATE_LIMITED", 1200)), {
    error: { code: "RATE_LIMITED", message: "Too many requests", retryAfterMs: 1200 },
  });
  assert.equal(errorHttpStatus(new ApiError("ROOM_ENDED")), 409);
});

test("unknown failures and validation failures use safe envelopes", () => {
  const internal = new Error("hash comparison failed for secret-hash");
  assert.deepEqual(serializeError(internal), {
    error: { code: "INTERNAL_ERROR", message: "Internal server error" },
  });
  assert.equal(errorHttpStatus(internal), 500);
  const validation = normalizeHttpError({ statusCode: 400, message: "private payload" });
  assert.deepEqual(serializeError(validation), {
    error: { code: "INVALID_REQUEST", message: "Invalid request" },
  });
  assert.equal(errorHttpStatus(validation), 400);
});

test("HTTP handler never sends internal hash diagnostics", async () => {
  const app = buildApp({} as ApiConfig, { providerReadinessCheck: () => true });
  app.get("/test/private", async () => {
    throw new Error("hash comparison failed for secret-hash");
  });
  app.post("/test/validated", {
    schema: { body: { type: "object", required: ["name"], properties: { name: { type: "string" } } } },
  }, async () => ({ ok: true }));
  try {
    const internal = await app.inject({ method: "GET", url: "/test/private" });
    assert.equal(internal.statusCode, 500);
    assert.deepEqual(internal.json(), {
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
    assert.doesNotMatch(internal.body, /hash|secret|comparison|stack/);
    const invalid = await app.inject({ method: "POST", url: "/test/validated", payload: {} });
    assert.equal(invalid.statusCode, 400);
    assert.deepEqual(invalid.json(), {
      error: { code: "INVALID_REQUEST", message: "Invalid request" },
    });
  } finally {
    await app.close();
  }
});
