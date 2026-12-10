import type { ParticipantId } from "@voxa/contracts/ids";
import type { ScreenShareLease } from "@voxa/contracts/room";
import { leaseFence, matchingLease, type LeaseFence, type LeaseRoom } from "./lease-service.js";

export type LeaseCleanupReason =
  | "picker_cancel" | "permission_denied" | "publish_failure"
  | "track_ended" | "explicit_stop" | "disconnect"
  | "participant_left" | "ack_timeout" | "reservation_expired";

/** Returns the fenced releasing lease for event/provider cleanup, or null for a stale release. */
export function releaseLease(
  room: LeaseRoom, participantId: ParticipantId, fence: LeaseFence,
  _reason: LeaseCleanupReason,
): ScreenShareLease | null {
  const current = matchingLease(room, fence);
  if (!current || current.participantId !== participantId) return null;
  current.state = "releasing";
  const released = { ...current, trackNames: [...current.trackNames] };
  room.screenShareLease = null;
  return released;
}

/** Disconnect/leave uses the exact current lease fence and the old socket generation. */
export function releaseParticipantLease(
  room: LeaseRoom, participantId: ParticipantId, connectionGeneration: number,
  reason: "disconnect" | "participant_left",
): ScreenShareLease | null {
  const lease = room.screenShareLease;
  if (!lease || lease.participantId !== participantId ||
      lease.connectionGeneration !== connectionGeneration) return null;
  return releaseLease(room, participantId, leaseFence(lease), reason);
}

export function expireLease(room: LeaseRoom, now: number): ScreenShareLease | null {
  const lease = room.screenShareLease;
  if (!lease || lease.state !== "reserved") return null;
  const reservationExpired = now >= Date.parse(lease.reservationExpiresAt);
  const acknowledgementExpired = now > Date.parse(lease.publicationAckDeadline);
  if (!reservationExpired && !acknowledgementExpired) return null;
  return releaseLease(room, lease.participantId, leaseFence(lease),
    reservationExpired ? "reservation_expired" : "ack_timeout");
}
