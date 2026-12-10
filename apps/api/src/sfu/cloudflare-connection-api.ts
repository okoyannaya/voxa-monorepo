import type { TrackName } from "@voxa/contracts/room";
import {
  SfuProviderError, providerRetryDecision,
  type CloseTracksInput, type CreateSessionInput, type PublishTracksInput,
  type RenegotiateInput, type RenegotiateResult, type SfuConnectionApi,
  type SfuOperation, type SfuSession, type SfuSessionSnapshot,
  type SfuTrackBatchResult, type SfuTrackResult, type SubscribeTracksInput,
  type UpdateTracksInput,
} from "./sfu-connection-api.js";

const BASE_URL = "https://rtc.live.cloudflare.com/v1";
const TRACK_NAMES = new Set<TrackName>(["camera", "microphone", "screen", "screen_audio"]);

type Json = Record<string, unknown>;
type Method = "GET" | "POST" | "PUT";

interface SessionRecord extends SfuSession {
  state: "open" | "closed";
  negotiated: boolean;
  negotiationRequired: boolean;
  tracks: Map<string, { trackId: string; trackName: TrackName; publisherSessionId?: string }>;
}

export interface CloudflareConnectionApiOptions {
  appId: string;
  appSecret: string;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  requestTimeoutMs?: number;
}

function object(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function providerFailure(status: number, retryAfterMs?: number): SfuProviderError {
  if (status === 401) return new SfuProviderError("unauthorized", status);
  if (status === 403) return new SfuProviderError("forbidden", status);
  if (status === 404 || status === 410) return new SfuProviderError("stale_session", status);
  if (status === 408) return new SfuProviderError("timeout", status);
  if (status === 429) return new SfuProviderError("rate_limited", status, retryAfterMs);
  if (status >= 500 && status <= 599) return new SfuProviderError("server_error", status);
  return new SfuProviderError("invalid_request", status);
}

function retryAfter(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function trackFailed(item: Json): boolean {
  const status = typeof item.status === "number" ? item.status : Number(item.status);
  return item.error != null || item.success === false ||
    (Number.isInteger(status) && status >= 400) ||
    ["failed", "error", "closed"].includes(String(item.status ?? "").toLowerCase());
}

/** Native-fetch Connection API v1 boundary. Never includes provider bodies in errors. */
export class CloudflareConnectionApi implements SfuConnectionApi {
  readonly #appId: string;
  readonly #appSecret: string;
  readonly #fetch: typeof fetch;
  readonly #sleep: (milliseconds: number) => Promise<void>;
  readonly #timeoutMs: number;
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #tails = new Map<string, Promise<void>>();

  constructor(options: CloudflareConnectionApiOptions) {
    if (!/^[A-Za-z0-9_-]+$/.test(options.appId) || !options.appSecret) {
      throw new RangeError("SFU app credentials are required");
    }
    this.#appId = options.appId;
    this.#appSecret = options.appSecret;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#sleep = options.sleep ?? ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.#timeoutMs = options.requestTimeoutMs ?? 10_000;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0) {
      throw new RangeError("SFU request timeout must be a positive integer");
    }
  }

  get appId(): string { return this.#appId; }

  #path(sessionId?: string, suffix = ""): string {
    return `/apps/${encodeURIComponent(this.#appId)}/sessions/` +
      (sessionId ? `${encodeURIComponent(sessionId)}${suffix}` : "new");
  }

  async #request(
    operation: SfuOperation, method: Method, path: string, body?: Json,
    allowNotFound = false,
  ): Promise<Json> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
      timeout.unref();
      let response: Response;
      try {
        response = await this.#fetch(`${BASE_URL}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.#appSecret}`,
            "Content-Type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
        });
      } catch {
        const failure = new SfuProviderError(controller.signal.aborted ? "timeout" : "network_error");
        const decision = providerRetryDecision(failure, operation, attempt);
        if (decision.action !== "retry") throw failure;
        await this.#sleep(decision.delayMs);
        continue;
      } finally {
        clearTimeout(timeout);
      }
      if (allowNotFound && (response.status === 404 || response.status === 410)) return { __noContent: true };
      if (!response.ok) {
        const failure = providerFailure(response.status, retryAfter(response));
        const decision = providerRetryDecision(failure, operation, attempt);
        if (decision.action !== "retry") throw failure;
        await this.#sleep(decision.delayMs);
        continue;
      }
      if (response.status === 204) return { __noContent: true };
      let parsed: unknown;
      try { parsed = await response.json(); }
      catch { throw new SfuProviderError("invalid_request", response.status); }
      if (!object(parsed)) throw new SfuProviderError("invalid_request", response.status);
      if (parsed.error != null || parsed.success === false ||
          (Array.isArray(parsed.errors) && parsed.errors.length > 0 && !Array.isArray(parsed.tracks))) {
        throw new SfuProviderError("invalid_request", response.status);
      }
      return parsed;
    }
    throw new SfuProviderError("network_error");
  }

  async #serialize<T>(sessionId: string, work: () => T | Promise<T>): Promise<T> {
    const previous = this.#tails.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    this.#tails.set(sessionId, tail);
    await previous;
    try { return await work(); }
    finally {
      release();
      if (this.#tails.get(sessionId) === tail) this.#tails.delete(sessionId);
    }
  }

  #session(sessionId: string): SessionRecord {
    const session = this.#sessions.get(sessionId);
    if (!session || session.state !== "open") throw new SfuProviderError("stale_session", 404);
    return session;
  }

  #requireRole(session: SessionRecord, role: "publish" | "receive"): void {
    if (session.role !== role || session.negotiationRequired) {
      throw new SfuProviderError("invalid_request", 409);
    }
  }

  #batch(
    response: Json,
    expected: readonly { trackName: TrackName; publisherSessionId?: string; trackId?: string }[],
  ): SfuTrackBatchResult {
    if (!Array.isArray(response.tracks)) throw new SfuProviderError("invalid_request", 200);
    const items = response.tracks;
    const results: SfuTrackResult[] = expected.map((track, index) => {
      const raw = items[index];
      if (!object(raw) || (raw.trackName !== undefined && raw.trackName !== track.trackName)) {
        return { trackName: track.trackName, status: "failed",
          ...(track.publisherSessionId && { publisherSessionId: track.publisherSessionId }),
          failure: { code: "TRACK_FAILED", retryable: false } };
      }
      const status = typeof raw.status === "number" ? raw.status :
        object(raw.error) && typeof raw.error.status === "number" ? raw.error.status : undefined;
      const retryable = status === 408 || status === 429 ||
        (status !== undefined && status >= 500 && status <= 599);
      if (trackFailed(raw)) {
        return { trackName: track.trackName, status: "failed",
          ...(track.publisherSessionId && { publisherSessionId: track.publisherSessionId }),
          failure: { code: "TRACK_FAILED", retryable } };
      }
      const id = raw.trackId ?? raw.mid ?? raw.id ?? track.trackId;
      if (!nonempty(id)) {
        return { trackName: track.trackName, status: "failed",
          ...(track.publisherSessionId && { publisherSessionId: track.publisherSessionId }),
          failure: { code: "TRACK_FAILED", retryable: false } };
      }
      return { trackName: track.trackName, status: "accepted", trackId: id,
        ...(track.publisherSessionId && { publisherSessionId: track.publisherSessionId }) };
    });
    if (Array.isArray(response.errors) && response.errors.length > 0 &&
        results.every((result) => result.status === "accepted")) {
      throw new SfuProviderError("invalid_request", 200);
    }
    return { results, negotiationRequired: results.some((result) => result.status === "accepted") };
  }

  async createSession(input: CreateSessionInput): Promise<SfuSession> {
    if (!Number.isSafeInteger(input.mediaGeneration) || input.mediaGeneration < 0) {
      throw new SfuProviderError("invalid_request", 400);
    }
    const response = await this.#request("createSession", "POST", this.#path(), {});
    if (!nonempty(response.sessionId)) throw new SfuProviderError("invalid_request", 200);
    const session: SessionRecord = {
      ...input, sessionId: response.sessionId,
      correlationId: `${input.roomId}:${input.participantId}:${input.mediaGeneration}`,
      state: "open", negotiated: false, negotiationRequired: false, tracks: new Map(),
    };
    if (this.#sessions.has(session.sessionId)) throw new SfuProviderError("invalid_request", 200);
    this.#sessions.set(session.sessionId, session);
    return this.#copySession(session);
  }

  #copySession(session: SessionRecord): SfuSession {
    return {
      roomId: session.roomId, participantId: session.participantId,
      mediaGeneration: session.mediaGeneration, role: session.role,
      sessionId: session.sessionId, correlationId: session.correlationId,
    };
  }

  async publishTracks(input: PublishTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, async () => {
      const session = this.#session(input.sessionId);
      this.#requireRole(session, "publish");
      for (const track of input.tracks) {
        if (!TRACK_NAMES.has(track.trackName)) throw new SfuProviderError("invalid_request", 400);
      }
      const response = await this.#request("publishTracks", "POST", this.#path(input.sessionId, "/tracks/new"), {
        tracks: input.tracks.map((track) => ({ location: "local", trackName: track.trackName })),
      });
      const batch = this.#batch(response, input.tracks);
      for (const result of batch.results) {
        if (result.status === "accepted" && result.trackId) {
          session.tracks.set(result.trackId, { trackId: result.trackId, trackName: result.trackName });
        }
      }
      session.negotiationRequired = batch.negotiationRequired;
      return batch;
    });
  }

  async subscribeTracks(input: SubscribeTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, async () => {
      const session = this.#session(input.sessionId);
      this.#requireRole(session, "receive");
      for (const track of input.tracks) {
        if (!TRACK_NAMES.has(track.trackName) || !nonempty(track.publisherSessionId)) {
          throw new SfuProviderError("invalid_request", 400);
        }
      }
      const response = await this.#request("subscribeTracks", "POST", this.#path(input.sessionId, "/tracks/new"), {
        tracks: input.tracks.map((track) => ({
          location: "remote", sessionId: track.publisherSessionId, trackName: track.trackName,
        })),
      });
      const batch = this.#batch(response, input.tracks);
      for (const result of batch.results) {
        if (result.status === "accepted" && result.trackId) {
          session.tracks.set(result.trackId, {
            trackId: result.trackId, trackName: result.trackName,
            publisherSessionId: result.publisherSessionId,
          });
        }
      }
      session.negotiationRequired = batch.negotiationRequired;
      return batch;
    });
  }

  async updateTracks(input: UpdateTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, async () => {
      const session = this.#session(input.sessionId);
      if (session.negotiationRequired) throw new SfuProviderError("invalid_request", 409);
      const response = await this.#request("updateTracks", "PUT", this.#path(input.sessionId, "/tracks/update"), {
        tracks: input.tracks.map((track) => ({
          trackId: track.trackId, trackName: track.trackName, enabled: track.enabled,
        })),
      });
      const batch = this.#batch(response, input.tracks);
      return { ...batch, negotiationRequired: false };
    });
  }

  async renegotiate(input: RenegotiateInput): Promise<RenegotiateResult> {
    return this.#serialize(input.sessionId, async () => {
      const session = this.#session(input.sessionId);
      if (!nonempty(input.offerSdp) ||
          (session.negotiated && !session.negotiationRequired && !input.iceRestart)) {
        throw new SfuProviderError("invalid_request", 409);
      }
      const response = await this.#request("renegotiate", "PUT", this.#path(input.sessionId, "/renegotiate"), {
        sessionDescription: { type: "offer", sdp: input.offerSdp },
        ...(input.iceRestart ? { iceRestart: true } : {}),
      });
      const description = object(response.sessionDescription) ? response.sessionDescription : null;
      const answerSdp = description?.sdp ?? response.answerSdp;
      if (!nonempty(answerSdp)) throw new SfuProviderError("invalid_request", 200);
      session.negotiated = true;
      session.negotiationRequired = false;
      return { answerSdp };
    });
  }

  async #closeTracksLocked(session: SessionRecord, trackIds: readonly string[]): Promise<void> {
    if (trackIds.length === 0) return;
    const response = await this.#request("closeTracks", "PUT", this.#path(session.sessionId, "/tracks/close"), {
      tracks: trackIds.map((trackId) => ({ trackId })),
    }, true);
    if (response.__noContent !== true) {
      if (!Array.isArray(response.tracks) || response.tracks.length !== trackIds.length ||
          (Array.isArray(response.errors) && response.errors.length > 0) ||
          response.tracks.some((item, index) => !object(item) || trackFailed(item) ||
            (item.trackId !== undefined && item.trackId !== trackIds[index]))) {
        throw new SfuProviderError("invalid_request", 200);
      }
    }
    for (const trackId of trackIds) session.tracks.delete(trackId);
  }

  async closeTracks(input: CloseTracksInput): Promise<void> {
    return this.#serialize(input.sessionId, async () => {
      const session = this.#sessions.get(input.sessionId);
      if (!session || session.state === "closed") return;
      const activeIds = input.trackIds.filter((trackId) => session.tracks.has(trackId));
      await this.#closeTracksLocked(session, activeIds);
    });
  }

  async inspectSession(sessionId: string): Promise<SfuSessionSnapshot> {
    return this.#serialize(sessionId, async () => {
      const session = this.#session(sessionId);
      const response = await this.#request("inspectSession", "GET", this.#path(sessionId));
      if (response.sessionId !== undefined && response.sessionId !== sessionId) {
        throw new SfuProviderError("invalid_request", 200);
      }
      return {
        ...this.#copySession(session), state: session.state,
        negotiationRequired: session.negotiationRequired,
        tracks: [...session.tracks.values()].map((track) => ({ ...track })),
      };
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    return this.#serialize(sessionId, async () => {
      const session = this.#sessions.get(sessionId);
      if (!session || session.state === "closed") return;
      await this.#closeTracksLocked(session, [...session.tracks.keys()]);
      session.state = "closed";
      session.negotiationRequired = false;
    });
  }
}
