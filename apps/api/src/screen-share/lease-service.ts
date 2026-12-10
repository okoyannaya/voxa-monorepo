import { generateClaimId, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import type { ScreenShareLease, ScreenTrackName } from "@voxa/contracts/room";
import { ApiError } from "../errors/api-error.js";

export const SCREEN_RESERVATION_TTL_MS = 15_000;
export const SCREEN_PUBLICATION_ACK_MS = 10_000;

/** RoomStore supplies the per-room lock for every transition. */
export interface LeaseRoom {
  roomId: RoomId;
  screenShareLease: ScreenShareLease | null;
  screenShareGeneration: number;
}

export interface LeaseFence {
  claimId: ScreenShareLease["claimId"];
  generation: number;
  connectionGeneration: number;
}

export function leaseFence(lease: ScreenShareLease): LeaseFence {
  return {
    claimId: lease.claimId,
    generation: lease.generation,
    connectionGeneration: lease.connectionGeneration,
  };
}

export function matchingLease(room: LeaseRoom, fence: LeaseFence): ScreenShareLease | null {
  const lease = room.screenShareLease;
  return lease && lease.claimId === fence.claimId && lease.generation === fence.generation &&
    lease.connectionGeneration === fence.connectionGeneration ? lease : null;
}

function requestedTracks(value: readonly ScreenTrackName[] | undefined): ScreenTrackName[] {
  const tracks = value ?? ["screen"];
  if (tracks.length < 1 || tracks.length > 2 || tracks[0] !== "screen" ||
      (tracks.length === 2 && tracks[1] !== "screen_audio")) {
    throw new ApiError("INVALID_REQUEST");
  }
  return [...tracks];
}

export class LeaseService {
  constructor(private readonly now: () => number = Date.now) {}

  claim(
    room: LeaseRoom, participantId: ParticipantId, connectionGeneration: number,
    trackNames?: readonly ScreenTrackName[],
  ): ScreenShareLease {
    if (room.screenShareLease !== null) throw new ApiError("SCREEN_SHARE_BUSY");
    if (!Number.isSafeInteger(connectionGeneration) || connectionGeneration < 0) {
      throw new ApiError("INVALID_REQUEST");
    }
    const requested = requestedTracks(trackNames);
    const now = this.now();
    const generation = ++room.screenShareGeneration;
    const lease: ScreenShareLease = {
      claimId: generateClaimId(), generation, participantId, connectionGeneration,
      trackNames: requested, state: "reserved",
      reservedAt: new Date(now).toISOString(),
      reservationExpiresAt: new Date(now + SCREEN_RESERVATION_TTL_MS).toISOString(),
      publicationAckDeadline: new Date(now + SCREEN_PUBLICATION_ACK_MS).toISOString(),
    };
    room.screenShareLease = lease;
    return { ...lease, trackNames: [...lease.trackNames] };
  }

  /** Called only after the backend has accepted the provider publication result. */
  acknowledgePublication(
    room: LeaseRoom, participantId: ParticipantId, fence: LeaseFence,
    publishedTracks: readonly ScreenTrackName[],
  ): ScreenShareLease | null {
    const lease = matchingLease(room, fence);
    if (!lease || lease.participantId !== participantId || lease.state !== "reserved") return null;
    const now = this.now();
    if (now > Date.parse(lease.publicationAckDeadline) ||
        now >= Date.parse(lease.reservationExpiresAt)) return null;
    if (publishedTracks[0] !== "screen" || publishedTracks.length > 2 ||
        publishedTracks.some((track) =>
      !lease.trackNames.includes(track)) || new Set(publishedTracks).size !== publishedTracks.length) {
      return null;
    }
    lease.trackNames = [...publishedTracks];
    lease.state = "active";
    return { ...lease, trackNames: [...lease.trackNames] };
  }
}
