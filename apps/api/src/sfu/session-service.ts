import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { IceServer, MediaBootstrapPayload } from "@voxa/contracts/events";
import type { CreateSessionInput, SfuConnectionApi } from "./sfu-connection-api.js";

export type SessionIdentity = Pick<CreateSessionInput, "roomId" | "participantId" | "mediaGeneration">;

export interface ParticipantSessions extends SessionIdentity {
  publishSessionId: string;
  receiveSessionId: string;
}

function identityKey(identity: SessionIdentity): string {
  return `${identity.roomId}:${identity.participantId}:${identity.mediaGeneration}`;
}

/** Authoritative application lookup uses provider session IDs, never correlation IDs. */
export class SessionService {
  readonly #pairs = new Map<string, ParticipantSessions>();
  readonly #bySessionId = new Map<string, ParticipantSessions>();
  readonly #tails = new Map<string, Promise<void>>();

  constructor(private readonly api: SfuConnectionApi, readonly appId: string) {
    if (!appId) throw new RangeError("SFU app ID is required");
  }

  async #serialize<T>(key: string, work: () => T | Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    this.#tails.set(key, tail);
    await previous;
    try { return await work(); }
    finally {
      release();
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }

  get(identity: SessionIdentity): ParticipantSessions | null {
    const pair = this.#pairs.get(identityKey(identity));
    return pair ? { ...pair } : null;
  }

  findBySessionId(sessionId: string): ParticipantSessions | null {
    const pair = this.#bySessionId.get(sessionId);
    return pair ? { ...pair } : null;
  }

  async ensureSessions(identity: SessionIdentity): Promise<ParticipantSessions> {
    if (!Number.isSafeInteger(identity.mediaGeneration) || identity.mediaGeneration < 0) {
      throw new RangeError("Media generation must be a non-negative integer");
    }
    const key = identityKey(identity);
    return this.#serialize(key, async () => {
      const current = this.#pairs.get(key);
      if (current) return { ...current };
      const publish = await this.api.createSession({ ...identity, role: "publish" });
      try {
        const receive = await this.api.createSession({ ...identity, role: "receive" });
        if (publish.sessionId === receive.sessionId) throw new Error("Provider returned duplicate session IDs");
        const pair = {
          ...identity,
          publishSessionId: publish.sessionId,
          receiveSessionId: receive.sessionId,
        };
        this.#pairs.set(key, pair);
        this.#bySessionId.set(pair.publishSessionId, pair);
        this.#bySessionId.set(pair.receiveSessionId, pair);
        return { ...pair };
      } catch (error) {
        try { await this.api.closeSession(publish.sessionId); }
        catch { /* The original session creation failure remains authoritative. */ }
        throw error;
      }
    });
  }

  async mediaBootstrap(identity: SessionIdentity, iceServers: readonly IceServer[]): Promise<MediaBootstrapPayload> {
    const sessions = await this.ensureSessions(identity);
    return {
      appId: this.appId,
      iceServers: iceServers.map((server) => ({
        ...server, urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
      })),
      publishSessionData: { sessionId: sessions.publishSessionId },
      receiveSessionData: { sessionId: sessions.receiveSessionId },
    };
  }

  async closeParticipant(identity: SessionIdentity): Promise<void> {
    const key = identityKey(identity);
    await this.#serialize(key, async () => {
      const pair = this.#pairs.get(key);
      if (!pair) return;
      const results = await Promise.allSettled([
        Promise.resolve().then(() => this.api.closeSession(pair.publishSessionId)),
        Promise.resolve().then(() => this.api.closeSession(pair.receiveSessionId)),
      ]);
      if (results.some((result) => result.status === "rejected")) {
        throw new Error("SFU session cleanup failed");
      }
      this.#pairs.delete(key);
      this.#bySessionId.delete(pair.publishSessionId);
      this.#bySessionId.delete(pair.receiveSessionId);
    });
  }

  async closeRoom(roomId: RoomId): Promise<void> {
    const identities = [...this.#pairs.values()]
      .filter((pair) => pair.roomId === roomId)
      .map(({ roomId, participantId, mediaGeneration }) => ({ roomId, participantId, mediaGeneration }));
    const results = await Promise.allSettled(identities.map((identity) => this.closeParticipant(identity)));
    if (results.some((result) => result.status === "rejected")) {
      throw new Error("SFU room session cleanup failed");
    }
  }

  activeSessionIds(roomId: RoomId, participantId?: ParticipantId): string[] {
    return [...this.#pairs.values()]
      .filter((pair) => pair.roomId === roomId &&
        (participantId === undefined || pair.participantId === participantId))
      .flatMap((pair) => [pair.publishSessionId, pair.receiveSessionId]);
  }
}
