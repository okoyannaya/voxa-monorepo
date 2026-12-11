import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { RoomStatus } from "@voxa/contracts/room";
import { ApiError } from "../errors/api-error.js";
import type { ParticipantRecord } from "../participants/state.js";
import { electConnectedHost } from "./host-election.js";
import { TokenBucketRateLimiter } from "../rate-limit/token-bucket.js";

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
  constructor(private readonly limiter: TokenBucketRateLimiter) {}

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
    this.limiter.consume("hostTransfer", { roomId: room.roomId, participantId: sourceId });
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
}
