import type {
  ClaimId,
  MessageId,
  ParticipantId,
  ReservationId,
  RoomId,
} from "./ids.js";
import type { TokenHash } from "./tokens.js";

export type UtcTimestamp = string;
export type ParticipantCapacity = 2 | 3 | 4;

export type RoomStatus = "active" | "ending" | "ended";
export type ParticipantRole = "host" | "participant";
export type ParticipantState =
  | "joining"
  | "connected"
  | "temporarily_disconnected"
  | "left";

export type ReservationKind = "create_host" | "join" | "reconnect";
export type ReservationState =
  | "reserved"
  | "consumed"
  | "expired"
  | "cancelled";

export type TrackName = "camera" | "microphone" | "screen" | "screen_audio";
export type TrackSource = TrackName;
export type ScreenTrackName = "screen" | "screen_audio";
export type TrackLifecycleState =
  | "unpublished"
  | "publishing"
  | "published"
  | "muted"
  | "failed";

export type ScreenShareLeaseState =
  | "idle"
  | "reserved"
  | "active"
  | "releasing";

export type RoomCloseReason =
  | "host_end"
  | "last_participant_left"
  | "max_duration"
  | "shutdown"
  | "provider_failure";

export type ReactionKind = "like" | "dislike" | "heart" | "eyes";

export interface TrackState {
  publicationId: string;
  source: TrackSource;
  trackName: TrackName;
  providerSessionId: string;
  state: TrackLifecycleState;
  enabled: boolean;
  generation: number;
}

export interface Participant {
  participantId: ParticipantId;
  displayName: string;
  role: ParticipantRole;
  state: ParticipantState;
  joinedAt: UtcTimestamp;
  connectionGeneration: number;
  publishedTracks: TrackState[];
}

export interface ProvisionalReservation {
  reservationId: ReservationId;
  roomId: RoomId;
  participantId: ParticipantId;
  kind: ReservationKind;
  tokenHash: TokenHash;
  createdAt: UtcTimestamp;
  expiresAt: UtcTimestamp;
  expectedConnectionGeneration: number;
  state: ReservationState;
}

export interface ScreenShareLease {
  claimId: ClaimId;
  generation: number;
  participantId: ParticipantId;
  connectionGeneration: number;
  trackNames: ScreenTrackName[];
  state: ScreenShareLeaseState;
  reservedAt: UtcTimestamp;
  reservationExpiresAt: UtcTimestamp;
  publicationAckDeadline: UtcTimestamp;
}

export interface ChatMessage {
  messageId: MessageId;
  clientMessageId: string;
  participantId: ParticipantId;
  displayNameSnapshot: string;
  text: string;
  createdAt: UtcTimestamp;
  roomRevision: number;
}

export interface RoomSnapshotRoom {
  roomId: RoomId;
  status: RoomStatus;
  maxParticipants: ParticipantCapacity;
  hostParticipantId: ParticipantId;
}

export interface RoomSnapshot {
  schemaVersion: 1;
  roomRevision: number;
  lastEventSequence: number;
  room: RoomSnapshotRoom;
  participants: Participant[];
  publications: TrackState[];
  chat: {
    messages: ChatMessage[];
    truncated: boolean;
  };
}

export interface Room {
  roomId: RoomId;
  status: RoomStatus;
  maxParticipants: ParticipantCapacity;
  hostParticipantId: ParticipantId;
  screenShareLease: ScreenShareLease | null;
  participants: Record<string, Participant>;
  provisionalReservations: Record<string, ProvisionalReservation>;
  chatMessages: ChatMessage[];
  chatDedupe: Record<string, UtcTimestamp>;
  roomRevision: number;
  eventSequence: number;
  createdAt: UtcTimestamp;
  lastActivityAt: UtcTimestamp;
  maxDurationDeadline: UtcTimestamp;
}
