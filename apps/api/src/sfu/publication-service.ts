import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { TrackName } from "@voxa/contracts/room";
import {
  SfuProviderError,
  type SfuConnectionApi, type SfuTrackBatchResult, type SfuTrackResult,
} from "./sfu-connection-api.js";
import { SessionService, type SessionIdentity } from "./session-service.js";

export interface PublicationRecord extends SessionIdentity {
  trackName: TrackName;
  trackId: string;
  providerSessionId: string;
  enabled: boolean;
}

export interface SubscriptionRecord {
  roomId: RoomId;
  participantId: ParticipantId;
  mediaGeneration: number;
  publicationKey: string;
  trackName: TrackName;
  trackId: string;
  receiveSessionId: string;
}

export interface PublicationTarget extends SessionIdentity { trackName: TrackName; }

function identityKey(identity: SessionIdentity): string {
  return `${identity.roomId}:${identity.participantId}:${identity.mediaGeneration}`;
}

function publicationKey(target: PublicationTarget): string {
  return `${identityKey(target)}:${target.trackName}`;
}

/** Commits only per-track provider successes to the application mapping. */
export class PublicationService {
  readonly #publications = new Map<string, PublicationRecord>();
  readonly #subscriptions = new Map<string, SubscriptionRecord>();
  readonly #tails = new Map<string, Promise<void>>();

  constructor(private readonly api: SfuConnectionApi, private readonly sessions: SessionService) {}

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

  getPublication(target: PublicationTarget): PublicationRecord | null {
    const record = this.#publications.get(publicationKey(target));
    return record ? { ...record } : null;
  }

  publicationsForRoom(roomId: RoomId): PublicationRecord[] {
    return [...this.#publications.values()]
      .filter((record) => record.roomId === roomId).map((record) => ({ ...record }));
  }

  subscriptionsForParticipant(identity: SessionIdentity): SubscriptionRecord[] {
    return [...this.#subscriptions.values()]
      .filter((record) => record.roomId === identity.roomId &&
        record.participantId === identity.participantId &&
        record.mediaGeneration === identity.mediaGeneration)
      .map((record) => ({ ...record }));
  }

  async publish(identity: SessionIdentity, trackNames: readonly TrackName[]): Promise<SfuTrackBatchResult> {
    return this.#serialize(identity.roomId, async () => {
      if (new Set(trackNames).size !== trackNames.length) throw new SfuProviderError("invalid_request", 400);
      const pair = await this.sessions.ensureSessions(identity);
      const existing = trackNames.map((trackName) => this.getPublication({ ...identity, trackName }));
      const missing = trackNames.filter((_name, index) => !existing[index]);
      const provider = missing.length > 0
        ? await this.api.publishTracks({ sessionId: pair.publishSessionId,
          tracks: missing.map((trackName) => ({ trackName })) })
        : { results: [], negotiationRequired: false };
      for (const result of provider.results) {
        if (result.status !== "accepted" || !result.trackId) continue;
        this.#publications.set(publicationKey({ ...identity, trackName: result.trackName }), {
          ...identity, trackName: result.trackName, trackId: result.trackId,
          providerSessionId: pair.publishSessionId, enabled: true,
        });
      }
      let next = 0;
      return {
        results: trackNames.map((trackName, index): SfuTrackResult => {
          const current = existing[index];
          if (current) return { trackName, status: "accepted", trackId: current.trackId };
          return provider.results[next++]!;
        }),
        negotiationRequired: provider.negotiationRequired,
      };
    });
  }

  async subscribe(
    receiver: SessionIdentity, targets: readonly PublicationTarget[],
  ): Promise<SfuTrackBatchResult> {
    return this.#serialize(receiver.roomId, async () => {
      if (new Set(targets.map(publicationKey)).size !== targets.length) {
        throw new SfuProviderError("invalid_request", 400);
      }
      if (targets.some((target) => target.roomId !== receiver.roomId)) {
        throw new SfuProviderError("forbidden", 403);
      }
      const publications = targets.map((target) => this.getPublication(target));
      if (publications.some((publication) => publication === null)) {
        throw new SfuProviderError("invalid_request", 404);
      }
      const pair = await this.sessions.ensureSessions(receiver);
      const existing = targets.map((target) =>
        this.#subscriptions.get(`${identityKey(receiver)}:${publicationKey(target)}`));
      const missing = publications.filter((_publication, index) => !existing[index]) as PublicationRecord[];
      const provider = missing.length > 0
        ? await this.api.subscribeTracks({ sessionId: pair.receiveSessionId,
          tracks: missing.map((publication) => ({
            publisherSessionId: publication.providerSessionId,
            trackName: publication.trackName,
          })) })
        : { results: [], negotiationRequired: false };
      provider.results.forEach((result, index) => {
        if (result.status !== "accepted" || !result.trackId) return;
        const publication = missing[index]!;
        this.#subscriptions.set(`${identityKey(receiver)}:${publicationKey(publication)}`, {
          roomId: receiver.roomId, participantId: receiver.participantId,
          mediaGeneration: receiver.mediaGeneration,
          publicationKey: publicationKey(publication), trackName: publication.trackName,
          trackId: result.trackId, receiveSessionId: pair.receiveSessionId,
        });
      });
      let next = 0;
      return {
        results: targets.map((target, index): SfuTrackResult => {
          const current = existing[index];
          if (current) return {
            trackName: target.trackName, status: "accepted", trackId: current.trackId,
            publisherSessionId: publications[index]!.providerSessionId,
          };
          return provider.results[next++]!;
        }),
        negotiationRequired: provider.negotiationRequired,
      };
    });
  }

  async updatePublication(target: PublicationTarget, enabled: boolean): Promise<SfuTrackResult> {
    return this.#serialize(target.roomId, async () => {
      const record = this.#publications.get(publicationKey(target));
      if (!record) throw new SfuProviderError("invalid_request", 404);
      const result = await this.api.updateTracks({ sessionId: record.providerSessionId,
        tracks: [{ trackId: record.trackId, trackName: record.trackName, enabled }] });
      const item = result.results[0];
      if (!item) throw new SfuProviderError("invalid_request", 200);
      if (item.status === "accepted") record.enabled = enabled;
      return item;
    });
  }

  async closePublication(target: PublicationTarget): Promise<void> {
    return this.#serialize(target.roomId, async () => {
      const key = publicationKey(target);
      const publication = this.#publications.get(key);
      if (publication) {
        await this.api.closeTracks({ sessionId: publication.providerSessionId,
          trackIds: [publication.trackId] });
        this.#publications.delete(key);
      }
      const subscriptions = [...this.#subscriptions.entries()]
        .filter(([, subscription]) => subscription.publicationKey === key);
      const cleanup = await Promise.allSettled(subscriptions.map(([, subscription]) =>
        this.api.closeTracks({ sessionId: subscription.receiveSessionId,
          trackIds: [subscription.trackId] })));
      cleanup.forEach((result, index) => {
        if (result.status === "fulfilled") this.#subscriptions.delete(subscriptions[index]![0]);
      });
      if (cleanup.some((result) => result.status === "rejected")) {
        throw new Error("SFU subscription cleanup failed");
      }
    });
  }

  async closeRoom(roomId: RoomId): Promise<void> {
    const targets = this.publicationsForRoom(roomId).map(({ roomId, participantId, mediaGeneration, trackName }) =>
      ({ roomId, participantId, mediaGeneration, trackName }));
    const results = await Promise.allSettled(targets.map((target) => this.closePublication(target)));
    try { await this.sessions.closeRoom(roomId); }
    catch { throw new Error("SFU room cleanup failed"); }
    if (results.some((result) => result.status === "rejected")) {
      throw new Error("SFU room publication cleanup failed");
    }
  }
}
