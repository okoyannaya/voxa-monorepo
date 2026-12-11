import { createHmac, randomBytes } from "node:crypto";
import { ApiError } from "../errors/api-error.js";
import { DEFAULT_RATE_LIMIT_CONFIG, type RateLimitConfig, type RateLimitRule } from "../config/types.js";

export type RateLimitDimension = keyof typeof DEFAULT_RATE_LIMIT_CONFIG;
export interface RateLimitContext {
  roomId?: string;
  participantId?: string;
  sourceIp?: string;
  inviteCredential?: string;
}

const dimensions = Object.keys(DEFAULT_RATE_LIMIT_CONFIG) as RateLimitDimension[];

export function validateRateLimitConfig(value: unknown): RateLimitConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("rate limit config must be an object");
  }
  const config = value as Record<string, unknown>;
  if (Object.keys(config).length !== dimensions.length ||
      Object.keys(config).some((name) => !dimensions.includes(name as RateLimitDimension))) {
    throw new TypeError("rate limit config has unknown or missing dimensions");
  }
  for (const dimension of dimensions) {
    const rule = config[dimension];
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new TypeError(`${dimension} must be a token bucket`);
    }
    const candidate = rule as Record<string, unknown>;
    if (Object.keys(candidate).some((name) =>
        !["capacity", "refillPerSecond", "key"].includes(name)) ||
        !Number.isSafeInteger(candidate.capacity) || (candidate.capacity as number) <= 0 ||
        typeof candidate.refillPerSecond !== "number" ||
        !Number.isFinite(candidate.refillPerSecond) || candidate.refillPerSecond <= 0 ||
        candidate.key !== DEFAULT_RATE_LIMIT_CONFIG[dimension].key) {
      throw new TypeError(`${dimension} has invalid capacity, refillPerSecond or key`);
    }
  }
  return structuredClone(config) as RateLimitConfig;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
  dimension: RateLimitDimension;
  roomId?: string;
}

export class TokenBucketRateLimiter {
  readonly #config: RateLimitConfig;
  readonly #buckets = new Map<string, Bucket>();
  readonly #credentialHashKey: Buffer;
  #consumptions = 0;

  constructor(config: unknown = DEFAULT_RATE_LIMIT_CONFIG,
              private readonly now: () => number = Date.now,
              credentialHashKey: Buffer = randomBytes(32)) {
    this.#config = validateRateLimitConfig(config);
    if (credentialHashKey.length !== 32) throw new RangeError("credential hash key must be 32 bytes");
    this.#credentialHashKey = Buffer.from(credentialHashKey);
  }

  #key(dimension: RateLimitDimension, context: RateLimitContext): string {
    const required = (value: string | undefined, field: string): string => {
      if (!value) throw new TypeError(`${dimension} requires ${field}`);
      return value;
    };
    const roomId = context.roomId;
    const participantId = context.participantId;
    const sourceIp = context.sourceIp;
    switch (dimension) {
      case "create": return JSON.stringify([dimension, required(sourceIp, "sourceIp")]);
      case "join": {
        const digest = createHmac("sha256", this.#credentialHashKey)
          .update(required(context.inviteCredential, "inviteCredential"), "utf8").digest("hex");
        return JSON.stringify([dimension, required(roomId, "roomId"),
          required(sourceIp, "sourceIp"), digest]);
      }
      default: return JSON.stringify([dimension, required(roomId, "roomId"),
        required(participantId, "participantId")]);
    }
  }

  consume(dimension: RateLimitDimension, context: RateLimitContext): void {
    const rule: RateLimitRule = this.#config[dimension];
    const key = this.#key(dimension, context);
    const now = this.now();
    if (++this.#consumptions % 256 === 0) {
      for (const [storedKey, bucket] of this.#buckets) {
        const storedRule = this.#config[bucket.dimension];
        const refilled = bucket.tokens + Math.max(0, now - bucket.updatedAt) / 1000 *
          storedRule.refillPerSecond;
        if (refilled >= storedRule.capacity) this.#buckets.delete(storedKey);
      }
    }
    const previous = this.#buckets.get(key);
    const tokens = previous
      ? Math.min(rule.capacity, previous.tokens + Math.max(0, now - previous.updatedAt) / 1000 * rule.refillPerSecond)
      : rule.capacity;
    if (tokens < 1) {
      this.#buckets.set(key, { tokens, updatedAt: now, dimension, roomId: context.roomId });
      const delay = Math.ceil((1 - tokens) / rule.refillPerSecond * 1000);
      throw new ApiError("RATE_LIMITED", Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, delay)));
    }
    this.#buckets.set(key, { tokens: tokens - 1, updatedAt: now, dimension, roomId: context.roomId });
  }

  forgetRoom(roomId: string): void {
    for (const [key, bucket] of this.#buckets) {
      if (bucket.roomId === roomId) this.#buckets.delete(key);
    }
  }
}
