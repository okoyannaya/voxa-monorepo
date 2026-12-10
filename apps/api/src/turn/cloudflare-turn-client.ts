import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { IceServer } from "@voxa/contracts/events";
import { ApiError } from "../errors/api-error.js";

const BASE_URL = "https://rtc.live.cloudflare.com/v1";
const CREDENTIAL_TTL_SECONDS = 86_400;
const REFRESH_BEFORE_EXPIRY_MS = 5 * 60_000;

export type TurnCredentialFlow = "media_bootstrap" | "media_recovery";

export interface TurnCredentialContext {
  roomId: RoomId;
  participantId: ParticipantId;
  mediaGeneration: number;
  flow: TurnCredentialFlow;
}

export interface CloudflareTurnClientOptions {
  keyId: string;
  apiToken: string;
  /** Must check current room membership and media generation for the requested flow. */
  authorize: (context: TurnCredentialContext) => boolean | Promise<boolean>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
}

interface CachedCredentials {
  iceServers: IceServer[];
  expiresAt: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validIceUrl(value: unknown): value is string {
  return nonempty(value) && /^(stun|stuns|turn|turns):\S+$/i.test(value);
}

function copyIceServers(servers: readonly IceServer[]): IceServer[] {
  return servers.map((server) => ({
    urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
    ...(server.username !== undefined ? { username: server.username } : {}),
    ...(server.credential !== undefined ? { credential: server.credential } : {}),
  }));
}

function filteredIceServers(value: unknown): IceServer[] {
  if (!Array.isArray(value) || value.length === 0) throw new ApiError("SFU_UNAVAILABLE");
  return value.map((candidate): IceServer => {
    if (!record(candidate)) throw new ApiError("SFU_UNAVAILABLE");
    const urls = candidate.urls;
    const urlList = typeof urls === "string" ? [urls] : urls;
    if (!Array.isArray(urlList) || urlList.length === 0 || !urlList.every(validIceUrl)) {
      throw new ApiError("SFU_UNAVAILABLE");
    }
    const hasTurn = urlList.some((url) => /^turns?:/i.test(url));
    if (hasTurn && (!nonempty(candidate.username) || !nonempty(candidate.credential))) {
      throw new ApiError("SFU_UNAVAILABLE");
    }
    if (candidate.username !== undefined && typeof candidate.username !== "string") {
      throw new ApiError("SFU_UNAVAILABLE");
    }
    if (candidate.credential !== undefined && typeof candidate.credential !== "string") {
      throw new ApiError("SFU_UNAVAILABLE");
    }
    return {
      urls: typeof urls === "string" ? urls : [...urlList],
      ...(candidate.username !== undefined ? { username: candidate.username } : {}),
      ...(candidate.credential !== undefined ? { credential: candidate.credential } : {}),
    };
  });
}

function cacheKey(context: TurnCredentialContext): string {
  return `${context.roomId}:${context.participantId}:${context.mediaGeneration}`;
}

/** Backend-only TURN credentials. No provider body or secret is attached to errors. */
export class CloudflareTurnClient {
  readonly #keyId: string;
  readonly #apiToken: string;
  readonly #authorize: CloudflareTurnClientOptions["authorize"];
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #cache = new Map<string, CachedCredentials>();
  readonly #inflight = new Map<string, Promise<CachedCredentials>>();
  readonly #cancelled = new WeakSet<Promise<CachedCredentials>>();

  constructor(options: CloudflareTurnClientOptions) {
    if (!nonempty(options.keyId) || !nonempty(options.apiToken) ||
        typeof options.authorize !== "function") {
      throw new RangeError("TURN backend credentials and authorization are required");
    }
    this.#keyId = options.keyId;
    this.#apiToken = options.apiToken;
    this.#authorize = options.authorize;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.requestTimeoutMs ?? 10_000;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0) {
      throw new RangeError("TURN request timeout must be a positive integer");
    }
  }

  async getIceServers(context: TurnCredentialContext): Promise<IceServer[]> {
    if (!context || !nonempty(context.roomId) || !nonempty(context.participantId) ||
        !Number.isSafeInteger(context.mediaGeneration) || context.mediaGeneration < 0 ||
        (context.flow !== "media_bootstrap" && context.flow !== "media_recovery")) {
      throw new ApiError("INVALID_REQUEST");
    }
    await this.#checkAuthorization(context);
    const key = cacheKey(context);
    const current = this.#cache.get(key);
    if (current && current.expiresAt - this.#now() > REFRESH_BEFORE_EXPIRY_MS) {
      return copyIceServers(current.iceServers);
    }
    let pending = this.#inflight.get(key);
    if (!pending) {
      pending = this.#generate();
      this.#inflight.set(key, pending);
    }
    try {
      const credentials = await pending;
      if (this.#cancelled.has(pending)) throw new ApiError("INVALID_TOKEN");
      await this.#checkAuthorization(context);
      this.#cache.set(key, credentials);
      return copyIceServers(credentials.iceServers);
    } finally {
      if (this.#inflight.get(key) === pending) this.#inflight.delete(key);
    }
  }

  /** Called after participant removal or room close; never triggers a provider request. */
  forgetParticipant(roomId: RoomId, participantId: ParticipantId): void {
    const prefix = `${roomId}:${participantId}:`;
    for (const key of this.#cache.keys()) {
      if (key.startsWith(prefix)) this.#cache.delete(key);
    }
    for (const [key, request] of this.#inflight) {
      if (key.startsWith(prefix)) this.#cancelled.add(request);
    }
  }

  async #checkAuthorization(context: TurnCredentialContext): Promise<void> {
    try {
      if (await this.#authorize(context)) return;
    } catch { /* Authorization details must not reach the caller. */ }
    throw new ApiError("INVALID_TOKEN");
  }

  async #generate(): Promise<CachedCredentials> {
    const startedAt = this.#now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
    timeout.unref();
    try {
      const response = await this.#fetch(
        `${BASE_URL}/turn/keys/${encodeURIComponent(this.#keyId)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.#apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: CREDENTIAL_TTL_SECONDS }),
          signal: controller.signal,
        },
      );
      if (!response.ok) throw new ApiError("SFU_UNAVAILABLE");
      const body: unknown = await response.json();
      if (!record(body) || body.success === false || body.error != null ||
          (Array.isArray(body.errors) && body.errors.length > 0)) {
        throw new ApiError("SFU_UNAVAILABLE");
      }
      const iceServers = filteredIceServers(body.iceServers);
      const browserPayload = JSON.stringify(iceServers);
      if (browserPayload.includes(this.#keyId) || browserPayload.includes(this.#apiToken)) {
        throw new ApiError("SFU_UNAVAILABLE");
      }
      return {
        iceServers,
        expiresAt: startedAt + CREDENTIAL_TTL_SECONDS * 1_000,
      };
    } catch {
      throw new ApiError("SFU_UNAVAILABLE");
    } finally {
      clearTimeout(timeout);
    }
  }
}
