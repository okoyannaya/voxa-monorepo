import type { MediaBootstrapPayload } from "@voxa/contracts/events";
import { ApiError } from "../errors/api-error.js";
import type { RoomStore } from "../rooms/store.js";
import type { CloudflareTurnClient } from "../turn/cloudflare-turn-client.js";
import type { SocketIdentity } from "../ws/connection-manager.js";
import { SessionService } from "./session-service.js";

export interface MediaBootstrapServiceOptions {
  rooms: Pick<RoomStore, "getRoom">;
  sessions: SessionService;
  turn: Pick<CloudflareTurnClient, "getIceServers">;
}

/** Builds the private WSS payload after the reservation has been consumed. */
export class MediaBootstrapService {
  readonly #rooms: MediaBootstrapServiceOptions["rooms"];
  readonly #sessions: SessionService;
  readonly #turn: MediaBootstrapServiceOptions["turn"];

  constructor(options: MediaBootstrapServiceOptions) {
    this.#rooms = options.rooms;
    this.#sessions = options.sessions;
    this.#turn = options.turn;
  }

  async #assertAuthorized(identity: SocketIdentity): Promise<void> {
    try {
      const room = await this.#rooms.getRoom(identity.roomId);
      const participant = room.participants.find((item) => item.participantId === identity.participantId);
      if (room.status === "active" && participant?.state === "connected" &&
          participant.connectionGeneration === identity.generation) return;
    } catch { /* Missing and closed rooms have the same private result. */ }
    throw new ApiError("INVALID_TOKEN");
  }

  readonly getMediaBootstrap = async (identity: SocketIdentity): Promise<MediaBootstrapPayload> => {
    await this.#assertAuthorized(identity);
    const sessionIdentity = {
      roomId: identity.roomId,
      participantId: identity.participantId,
      mediaGeneration: identity.generation,
    };
    let iceServers: Awaited<ReturnType<CloudflareTurnClient["getIceServers"]>>;
    try {
      iceServers = await this.#turn.getIceServers({ ...sessionIdentity, flow: "media_bootstrap" });
    } catch (error) {
      if (error instanceof ApiError && error.code === "INVALID_TOKEN") throw error;
      throw new ApiError("SFU_UNAVAILABLE");
    }
    await this.#assertAuthorized(identity);
    let sessions: Awaited<ReturnType<SessionService["ensureSessions"]>>;
    try {
      sessions = await this.#sessions.ensureSessions(sessionIdentity);
    } catch {
      throw new ApiError("SFU_UNAVAILABLE");
    }
    try {
      await this.#assertAuthorized(identity);
    } catch (error) {
      try { await this.#sessions.closeParticipant(sessionIdentity); }
      catch { /* Authorization failure remains authoritative. */ }
      throw error;
    }
    return {
      appId: this.#sessions.appId,
      iceServers: iceServers.map((server) => ({
        urls: Array.isArray(server.urls) ? [...server.urls] : server.urls,
        ...(server.username !== undefined ? { username: server.username } : {}),
        ...(server.credential !== undefined ? { credential: server.credential } : {}),
      })),
      publishSessionData: { sessionId: sessions.publishSessionId },
      receiveSessionData: { sessionId: sessions.receiveSessionId },
    };
  };
}
