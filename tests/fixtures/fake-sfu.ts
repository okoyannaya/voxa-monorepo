import type { ParticipantId, RoomId } from "../../packages/contracts/src/ids.js";
import type { MediaBootstrapPayload } from "../../packages/contracts/src/events.js";
import type { FakeMediaTrack } from "./fake-media.js";

export type FakeSfuOperation = "createSession" | "publish" | "subscribe" | "closeSession";
export type FakeSfuOutcome =
  | "success" | "partial_success" | "stale_session" | "unauthorized" | "rate_limited" | "server_error";

export interface FakeSfuIdentity {
  roomId: RoomId;
  participantId: ParticipantId;
  generation: number;
}

export interface FakeSfuSession extends FakeSfuIdentity {
  sessionId: string;
}

export interface FakeSfuBatchResult {
  accepted: string[];
  rejected: Array<{ id: string; code: "PROVIDER_PARTIAL_FAILURE" }>;
}

export interface FakeSfuCall {
  operation: FakeSfuOperation;
  sessionId?: string;
  itemIds?: string[];
}

export class FakeSfuError extends Error {
  constructor(
    readonly code: "STALE_SESSION" | "UNAUTHORIZED" | "RATE_LIMITED" | "PROVIDER_UNAVAILABLE",
    readonly status: 409 | 401 | 429 | 503,
    readonly retryAfterMs?: number,
  ) {
    super(code);
    this.name = "FakeSfuError";
  }
}

/** State and scripted failures are private to each instance; calls never record credentials. */
export class FakeSfuConnectionApi {
  readonly #sessions = new Map<string, FakeSfuSession>();
  readonly #publications = new Map<string, { roomId: RoomId; sessionId: string }>();
  readonly #outcomes = new Map<FakeSfuOperation, FakeSfuOutcome[]>();
  readonly #calls: FakeSfuCall[] = [];
  #nextSession = 0;

  get calls(): FakeSfuCall[] {
    return this.#calls.map((call) => ({ ...call, itemIds: call.itemIds && [...call.itemIds] }));
  }

  enqueue(operation: FakeSfuOperation, outcome: FakeSfuOutcome): void {
    if (outcome === "partial_success" && operation !== "publish" && operation !== "subscribe") {
      throw new RangeError("Partial success applies only to publish and subscribe");
    }
    const queue = this.#outcomes.get(operation) ?? [];
    queue.push(outcome);
    this.#outcomes.set(operation, queue);
  }

  #outcome(operation: FakeSfuOperation): FakeSfuOutcome {
    return this.#outcomes.get(operation)?.shift() ?? "success";
  }

  #check(outcome: FakeSfuOutcome): void {
    switch (outcome) {
      case "stale_session": throw new FakeSfuError("STALE_SESSION", 409);
      case "unauthorized": throw new FakeSfuError("UNAUTHORIZED", 401);
      case "rate_limited": throw new FakeSfuError("RATE_LIMITED", 429, 1_000);
      case "server_error": throw new FakeSfuError("PROVIDER_UNAVAILABLE", 503);
    }
  }

  #session(sessionId: string): FakeSfuSession {
    const session = this.#sessions.get(sessionId);
    if (!session) throw new FakeSfuError("STALE_SESSION", 409);
    return session;
  }

  async createSession(identity: FakeSfuIdentity): Promise<FakeSfuSession> {
    this.#calls.push({ operation: "createSession" });
    const outcome = this.#outcome("createSession");
    this.#check(outcome);
    const session = { ...identity, sessionId: `fake-session-${++this.#nextSession}` };
    this.#sessions.set(session.sessionId, session);
    return { ...session };
  }

  async publish(sessionId: string, tracks: readonly FakeMediaTrack[]): Promise<FakeSfuBatchResult> {
    this.#calls.push({ operation: "publish", sessionId, itemIds: tracks.map((track) => track.id) });
    const outcome = this.#outcome("publish");
    this.#check(outcome);
    const session = this.#session(sessionId);
    if (outcome === "partial_success" && tracks.length < 2) {
      throw new RangeError("Partial success requires at least two tracks");
    }
    const accepted = tracks.slice(0, outcome === "partial_success" ? 1 : undefined).map((track) => track.id);
    for (const id of accepted) this.#publications.set(id, { roomId: session.roomId, sessionId });
    return {
      accepted,
      rejected: tracks.slice(accepted.length).map((track) => ({
        id: track.id, code: "PROVIDER_PARTIAL_FAILURE" as const,
      })),
    };
  }

  async subscribe(sessionId: string, publicationIds: readonly string[]): Promise<FakeSfuBatchResult> {
    this.#calls.push({ operation: "subscribe", sessionId, itemIds: [...publicationIds] });
    const outcome = this.#outcome("subscribe");
    this.#check(outcome);
    const session = this.#session(sessionId);
    if (outcome === "partial_success" && publicationIds.length < 2) {
      throw new RangeError("Partial success requires at least two publications");
    }
    const available = publicationIds.filter((id) => {
      const publication = this.#publications.get(id);
      return publication?.roomId === session.roomId && this.#sessions.has(publication.sessionId);
    });
    const accepted = available.slice(0, outcome === "partial_success" ? 1 : undefined);
    return {
      accepted,
      rejected: publicationIds.filter((id) => !accepted.includes(id)).map((id) => ({
        id, code: "PROVIDER_PARTIAL_FAILURE" as const,
      })),
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    this.#calls.push({ operation: "closeSession", sessionId });
    const outcome = this.#outcome("closeSession");
    this.#check(outcome);
    this.#session(sessionId);
    this.#sessions.delete(sessionId);
    for (const [id, publication] of this.#publications) {
      if (publication.sessionId === sessionId) this.#publications.delete(id);
    }
  }

  /** Compatible with SocketServerOptions.getMediaBootstrap; all fields are synthetic. */
  readonly bootstrap = async (identity: FakeSfuIdentity): Promise<MediaBootstrapPayload> => {
    const session = await this.createSession(identity);
    return {
      iceServers: [],
      appId: "fake-sfu",
      publishSessionData: { sessionId: session.sessionId },
      receiveSessionData: { sessionId: session.sessionId },
    };
  };
}
