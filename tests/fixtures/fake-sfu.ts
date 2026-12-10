import type { MediaBootstrapPayload } from "../../packages/contracts/src/events.js";
import type { ParticipantId, RoomId } from "../../packages/contracts/src/ids.js";
import type { TrackName } from "../../packages/contracts/src/room.js";
import {
  SfuProviderError,
  type CloseTracksInput, type CreateSessionInput, type PublishTracksInput,
  type RenegotiateInput, type RenegotiateResult, type SfuConnectionApi,
  type SfuOperation, type SfuSession, type SfuSessionSnapshot,
  type SfuTrackBatchResult, type SfuTrackResult, type SubscribeTracksInput,
  type UpdateTracksInput,
} from "../../apps/api/src/sfu/sfu-connection-api.js";

export type FakeSfuOperation = SfuOperation;
export type FakeSfuOutcome =
  | "success" | "partial_success" | "stale_session" | "unauthorized" | "forbidden"
  | "timeout" | "rate_limited" | "server_error" | "network_error";

export interface FakeSfuCall {
  operation: SfuOperation;
  sessionId?: string;
  role?: "publish" | "receive";
  trackNames?: TrackName[];
  trackIds?: string[];
}

export interface FakeBootstrapIdentity {
  roomId: RoomId;
  participantId: ParticipantId;
  generation: number;
}

interface FakeTrack {
  trackId: string;
  trackName: TrackName;
  publisherSessionId?: string;
  publisherTrackId?: string;
  enabled: boolean;
}

interface FakeSession extends SfuSession {
  state: "open" | "closed";
  negotiationRequired: boolean;
  tracks: Map<string, FakeTrack>;
}

export class FakeSfuError extends SfuProviderError {
  readonly code: string;

  constructor(
    kind: ConstructorParameters<typeof SfuProviderError>[0],
    status?: number,
    retryAfterMs?: number,
  ) {
    super(kind, status, retryAfterMs);
    this.name = "FakeSfuError";
    this.code = kind.toUpperCase();
  }
}

const TRACK_NAMES = new Set<TrackName>(["camera", "microphone", "screen", "screen_audio"]);

/** Deterministic, instance-local provider with separate publish/receive sessions. */
export class FakeSfuConnectionApi implements SfuConnectionApi {
  readonly #sessions = new Map<string, FakeSession>();
  readonly #outcomes = new Map<SfuOperation, FakeSfuOutcome[]>();
  readonly #calls: FakeSfuCall[] = [];
  readonly #tails = new Map<string, Promise<void>>();
  #nextSession = 0;
  #nextTrack = 0;

  get calls(): FakeSfuCall[] {
    return this.#calls.map((call) => ({
      ...call,
      trackNames: call.trackNames && [...call.trackNames],
      trackIds: call.trackIds && [...call.trackIds],
    }));
  }

  get activeSessionCount(): number {
    return [...this.#sessions.values()].filter((session) => session.state === "open").length;
  }

  get activeTrackCount(): number {
    return [...this.#sessions.values()].reduce((count, session) => count + session.tracks.size, 0);
  }

  enqueue(operation: SfuOperation, outcome: FakeSfuOutcome): void {
    if (outcome === "partial_success" && operation !== "publishTracks" && operation !== "subscribeTracks") {
      throw new RangeError("Partial success applies only to track batches");
    }
    const queue = this.#outcomes.get(operation) ?? [];
    queue.push(outcome);
    this.#outcomes.set(operation, queue);
  }

  #nextOutcome(operation: SfuOperation): FakeSfuOutcome {
    return this.#outcomes.get(operation)?.shift() ?? "success";
  }

  #check(outcome: FakeSfuOutcome): void {
    switch (outcome) {
      case "stale_session": throw new FakeSfuError("stale_session", 409);
      case "unauthorized": throw new FakeSfuError("unauthorized", 401);
      case "forbidden": throw new FakeSfuError("forbidden", 403);
      case "timeout": throw new FakeSfuError("timeout", 408);
      case "rate_limited": throw new FakeSfuError("rate_limited", 429, 1_000);
      case "server_error": throw new FakeSfuError("server_error", 503);
      case "network_error": throw new FakeSfuError("network_error");
    }
  }

  #session(sessionId: string): FakeSession {
    const session = this.#sessions.get(sessionId);
    if (!session || session.state === "closed") throw new FakeSfuError("stale_session", 409);
    return session;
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

  #record(call: FakeSfuCall): void { this.#calls.push(call); }

  #copySession(session: FakeSession): SfuSession {
    return {
      sessionId: session.sessionId, roomId: session.roomId,
      participantId: session.participantId, mediaGeneration: session.mediaGeneration,
      role: session.role, correlationId: session.correlationId,
    };
  }

  async createSession(input: CreateSessionInput): Promise<SfuSession> {
    this.#record({ operation: "createSession", role: input.role });
    this.#check(this.#nextOutcome("createSession"));
    if (!Number.isSafeInteger(input.mediaGeneration) || input.mediaGeneration < 0) {
      throw new FakeSfuError("invalid_request", 400);
    }
    const session: FakeSession = {
      ...input,
      sessionId: `fake-session-${++this.#nextSession}`,
      correlationId: `${input.roomId}:${input.participantId}:${input.mediaGeneration}`,
      state: "open", negotiationRequired: false, tracks: new Map(),
    };
    this.#sessions.set(session.sessionId, session);
    return this.#copySession(session);
  }

  #assertTrackName(trackName: TrackName): void {
    if (!TRACK_NAMES.has(trackName)) throw new FakeSfuError("invalid_request", 400);
  }

  #assertReady(session: FakeSession, role: "publish" | "receive"): void {
    if (session.role !== role || session.negotiationRequired) {
      throw new FakeSfuError("invalid_request", 409);
    }
  }

  #accepted(trackName: TrackName, trackId: string, publisherSessionId?: string): SfuTrackResult {
    return { trackName, status: "accepted", trackId,
      ...(publisherSessionId && { publisherSessionId }) };
  }

  #failed(trackName: TrackName, code: "TRACK_FAILED" | "TRACK_NOT_FOUND",
    publisherSessionId?: string): SfuTrackResult {
    return {
      trackName, status: "failed",
      ...(publisherSessionId && { publisherSessionId }),
      failure: { code, retryable: code === "TRACK_FAILED" },
    };
  }

  async publishTracks(input: PublishTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, () => {
      this.#record({ operation: "publishTracks", sessionId: input.sessionId,
        trackNames: input.tracks.map((track) => track.trackName) });
      const session = this.#session(input.sessionId);
      this.#assertReady(session, "publish");
      for (const track of input.tracks) this.#assertTrackName(track.trackName);
      const outcome = this.#nextOutcome("publishTracks");
      this.#check(outcome);
      if (outcome === "partial_success" && input.tracks.length < 2) {
        throw new RangeError("Partial success requires at least two tracks");
      }
      const results: SfuTrackResult[] = [];
      let acceptedNew = false;
      input.tracks.forEach((track, index) => {
        if (outcome === "partial_success" && index > 0) {
          results.push(this.#failed(track.trackName, "TRACK_FAILED"));
          return;
        }
        const existing = [...session.tracks.values()].find((item) => item.trackName === track.trackName);
        if (existing) {
          results.push(this.#accepted(track.trackName, existing.trackId));
          return;
        }
        const trackId = `fake-track-${++this.#nextTrack}`;
        session.tracks.set(trackId, { trackId, trackName: track.trackName, enabled: true });
        results.push(this.#accepted(track.trackName, trackId));
        acceptedNew = true;
      });
      if (acceptedNew) session.negotiationRequired = true;
      return { results, negotiationRequired: session.negotiationRequired };
    });
  }

  async subscribeTracks(input: SubscribeTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, () => {
      this.#record({ operation: "subscribeTracks", sessionId: input.sessionId,
        trackNames: input.tracks.map((track) => track.trackName) });
      const session = this.#session(input.sessionId);
      this.#assertReady(session, "receive");
      for (const track of input.tracks) {
        this.#assertTrackName(track.trackName);
        const publisher = this.#sessions.get(track.publisherSessionId);
        if (publisher && publisher.roomId !== session.roomId) throw new FakeSfuError("forbidden", 403);
      }
      const outcome = this.#nextOutcome("subscribeTracks");
      this.#check(outcome);
      if (outcome === "partial_success" && input.tracks.length < 2) {
        throw new RangeError("Partial success requires at least two tracks");
      }
      const results: SfuTrackResult[] = [];
      let acceptedNew = false;
      input.tracks.forEach((track, index) => {
        const publisher = this.#sessions.get(track.publisherSessionId);
        const publication = publisher?.state === "open" && publisher.role === "publish"
          ? [...publisher.tracks.values()].find((item) => item.trackName === track.trackName)
          : undefined;
        if (!publication) {
          results.push(this.#failed(track.trackName, "TRACK_NOT_FOUND", track.publisherSessionId));
          return;
        }
        if (outcome === "partial_success" && index > 0) {
          results.push(this.#failed(track.trackName, "TRACK_FAILED", track.publisherSessionId));
          return;
        }
        const existing = [...session.tracks.values()].find((item) =>
          item.publisherTrackId === publication.trackId);
        if (existing) {
          results.push(this.#accepted(track.trackName, existing.trackId, track.publisherSessionId));
          return;
        }
        const trackId = `fake-track-${++this.#nextTrack}`;
        session.tracks.set(trackId, {
          trackId, trackName: track.trackName,
          publisherSessionId: track.publisherSessionId,
          publisherTrackId: publication.trackId,
          enabled: true,
        });
        results.push(this.#accepted(track.trackName, trackId, track.publisherSessionId));
        acceptedNew = true;
      });
      if (acceptedNew) session.negotiationRequired = true;
      return { results, negotiationRequired: session.negotiationRequired };
    });
  }

  async renegotiate(input: RenegotiateInput): Promise<RenegotiateResult> {
    return this.#serialize(input.sessionId, () => {
      this.#record({ operation: "renegotiate", sessionId: input.sessionId });
      const session = this.#session(input.sessionId);
      this.#check(this.#nextOutcome("renegotiate"));
      if (!input.offerSdp || (!session.negotiationRequired && !input.iceRestart)) {
        throw new FakeSfuError("invalid_request", 409);
      }
      session.negotiationRequired = false;
      return { answerSdp: `fake-answer-${session.sessionId}` };
    });
  }

  async updateTracks(input: UpdateTracksInput): Promise<SfuTrackBatchResult> {
    return this.#serialize(input.sessionId, () => {
      this.#record({ operation: "updateTracks", sessionId: input.sessionId,
        trackIds: input.tracks.map((track) => track.trackId) });
      const session = this.#session(input.sessionId);
      this.#check(this.#nextOutcome("updateTracks"));
      const results = input.tracks.map((track): SfuTrackResult => {
        const existing = session.tracks.get(track.trackId);
        if (!existing || existing.trackName !== track.trackName) {
          return this.#failed(track.trackName, "TRACK_NOT_FOUND");
        }
        existing.enabled = track.enabled;
        return this.#accepted(existing.trackName, existing.trackId, existing.publisherSessionId);
      });
      return { results, negotiationRequired: false };
    });
  }

  #removeTrack(session: FakeSession, trackId: string): void {
    if (!session.tracks.delete(trackId)) return;
    if (session.role === "publish") {
      for (const receiver of this.#sessions.values()) {
        for (const [id, subscription] of receiver.tracks) {
          if (subscription.publisherTrackId === trackId) receiver.tracks.delete(id);
        }
      }
    }
  }

  async closeTracks(input: CloseTracksInput): Promise<void> {
    return this.#serialize(input.sessionId, () => {
      this.#record({ operation: "closeTracks", sessionId: input.sessionId,
        trackIds: [...input.trackIds] });
      const session = this.#sessions.get(input.sessionId);
      if (!session || session.state === "closed") return;
      this.#check(this.#nextOutcome("closeTracks"));
      for (const trackId of input.trackIds) this.#removeTrack(session, trackId);
    });
  }

  async inspectSession(sessionId: string): Promise<SfuSessionSnapshot> {
    return this.#serialize(sessionId, () => {
      this.#record({ operation: "inspectSession", sessionId });
      this.#check(this.#nextOutcome("inspectSession"));
      const session = this.#sessions.get(sessionId);
      if (!session) throw new FakeSfuError("stale_session", 409);
      return {
        ...this.#copySession(session), state: session.state,
        negotiationRequired: session.negotiationRequired,
        tracks: [...session.tracks.values()].map(({ trackId, trackName, publisherSessionId }) => ({
          trackId, trackName, ...(publisherSessionId && { publisherSessionId }),
        })),
      };
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    return this.#serialize(sessionId, () => {
      this.#record({ operation: "closeSession", sessionId });
      const session = this.#sessions.get(sessionId);
      if (!session || session.state === "closed") return;
      this.#check(this.#nextOutcome("closeSession"));
      for (const trackId of [...session.tracks.keys()]) this.#removeTrack(session, trackId);
      session.state = "closed";
      session.negotiationRequired = false;
    });
  }

  /** WSS test helper: synthetic public data for two independent sessions. */
  readonly bootstrap = async (identity: FakeBootstrapIdentity): Promise<MediaBootstrapPayload> => {
    const sessionIdentity = {
      roomId: identity.roomId,
      participantId: identity.participantId,
      mediaGeneration: identity.generation,
    };
    const publish = await this.createSession({ ...sessionIdentity, role: "publish" });
    try {
      const receive = await this.createSession({ ...sessionIdentity, role: "receive" });
      return {
        iceServers: [], appId: "fake-sfu",
        publishSessionData: { sessionId: publish.sessionId },
        receiveSessionData: { sessionId: receive.sessionId },
      };
    } catch (error) {
      try { await this.closeSession(publish.sessionId); }
      catch { /* The original bootstrap failure remains authoritative. */ }
      throw error;
    }
  };
}
