import type { RoomId } from "@voxa/contracts/ids";
import type { TrackState } from "@voxa/contracts/room";
import { RoomStore, type RoomCloseNotice } from "./store.js";
import { HeartbeatService } from "./heartbeat-service.js";
import { ConnectionManager } from "../ws/connection-manager.js";
import { EventPublisher } from "../ws/event-publisher.js";

export interface ProviderCleanup {
  closeTrack?: (track: TrackState) => Promise<void>;
  closeSession?: (sessionId: string) => Promise<void>;
}

/** Publishes terminal lifecycle events and drains external resources before room deletion. */
export class RoomCloseService {
  constructor(
    private readonly rooms: RoomStore,
    private readonly connections: ConnectionManager,
    private readonly publisher: EventPublisher,
    private readonly heartbeat: HeartbeatService,
    private readonly provider: ProviderCleanup = {},
  ) {
    this.rooms.setLifecycleHandlers({
      onEvents: (events) => this.publisher.broadcast(events),
      onTracksRemoved: (tracks) => this.#closeProviderResources(tracks),
      onClosing: (notice) => this.#drain(notice),
    });
  }

  async closeRoom(roomId: RoomId, reason: RoomCloseNotice["reason"]): Promise<boolean> {
    return this.rooms.closeRoom(roomId, reason);
  }

  async #drain(notice: RoomCloseNotice): Promise<void> {
    if (notice.event) {
      try { await this.publisher.broadcast([notice.event]); }
      catch { console.error("Room terminal event publication failed"); }
    }
    this.heartbeat.stopRoom(notice.roomId);
    await this.#closeProviderResources(notice.tracks);
    for (const socket of this.connections.allSocketsForRoom(notice.roomId)) {
      try {
        await this.connections.close(socket, this.rooms);
        if (socket.readyState === socket.OPEN) socket.close(1000, "Room ended");
      } catch {
        console.error("Room socket cleanup failed");
        socket.terminate();
      }
    }
  }

  async #closeProviderResources(tracks: TrackState[]): Promise<void> {
    const trackResults = await Promise.allSettled(tracks.map((track) =>
      Promise.resolve().then(() => this.provider.closeTrack?.(track))));
    const sessionIds = new Set(tracks.map((track) => track.providerSessionId));
    const sessionResults = await Promise.allSettled([...sessionIds].map((sessionId) =>
      Promise.resolve().then(() => this.provider.closeSession?.(sessionId))));
    if ([...trackResults, ...sessionResults].some((result) => result.status === "rejected")) {
      console.error("Room provider cleanup failed");
    }
  }
}
