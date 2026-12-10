import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { RoomStatus } from "@voxa/contracts/room";
import { ApiError } from "../errors/api-error.js";
import type { ParticipantRecord } from "../participants/state.js";
import { electConnectedHost } from "./host-election.js";

const TRANSFER_LIMIT = 3;
const TRANSFER_WINDOW_MS = 60_000;

/** Mutated only while RoomStore holds its per-room atomic boundary. */
export interface HostRoom {
  roomId: RoomId;
  status: RoomStatus;
  roomRevision: number;
  hostParticipantId: ParticipantId;
  needsHostElection: boolean;
  participants: Map<ParticipantId, ParticipantRecord>;
}

export class HostService {
  readonly #attempts = new Map<RoomId, Map<ParticipantId, number[]>>();

  constructor(private readonly now: () => number = Date.now) {}

  #consumeAttempt(roomId: RoomId, participantId: ParticipantId): void {
    const now = this.now();
    const members = this.#attempts.get(roomId) ?? new Map<ParticipantId, number[]>();
    const recent = (members.get(participantId) ?? [])
      .filter((timestamp) => now - timestamp < TRANSFER_WINDOW_MS);
    if (recent.length >= TRANSFER_LIMIT) {
      throw new ApiError("RATE_LIMITED", Math.max(1, recent[0]! + TRANSFER_WINDOW_MS - now));
    }
    recent.push(now);
    members.set(participantId, recent);
    this.#attempts.set(roomId, members);
  }

  transfer(
    room: HostRoom, sourceId: ParticipantId, targetId: ParticipantId,
    expectedRoomRevision?: number,
  ): ParticipantId {
    if (room.status !== "active") throw new ApiError("ROOM_ENDED");
    const source = room.participants.get(sourceId);
    if (!source || source.state !== "connected") throw new ApiError("INVALID_TOKEN");
    if (room.hostParticipantId !== sourceId) throw new ApiError("NOT_HOST");
    if (expectedRoomRevision !== undefined && expectedRoomRevision !== room.roomRevision) {
      throw new ApiError("REVISION_CONFLICT");
    }
    this.#consumeAttempt(room.roomId, sourceId);
    if (sourceId === targetId) throw new ApiError("INVALID_REQUEST");
    const target = room.participants.get(targetId);
    if (!target || target.state !== "connected") throw new ApiError("TARGET_NOT_CONNECTED");
    source.role = "participant";
    target.role = "host";
    room.hostParticipantId = targetId;
    room.needsHostElection = false;
    return targetId;
  }

  electIfNeeded(room: HostRoom): ParticipantId | null {
    if (room.status !== "active" || !room.needsHostElection) return null;
    const next = electConnectedHost(room.participants.values());
    if (!next) return null;
    for (const participant of room.participants.values()) participant.role = "participant";
    next.role = "host";
    room.hostParticipantId = next.participantId;
    room.needsHostElection = false;
    return next.participantId;
  }

  forgetRoom(roomId: RoomId): void {
    this.#attempts.delete(roomId);
  }
}
