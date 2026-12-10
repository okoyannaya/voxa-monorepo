import type { NestedError } from "./errors.js";
import type {
  ClaimId,
  CommandId,
  EventId,
  ParticipantId,
  RoomId,
} from "./ids.js";
import type {
  ChatMessage,
  Participant,
  ReactionKind,
  RoomCloseReason,
  RoomSnapshot,
  ScreenTrackName,
} from "./room.js";

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Browser-visible provider connection identifier; no provider credentials or diagnostics. */
export interface MediaSessionData {
  sessionId: string;
}

export interface MediaBootstrapPayload {
  iceServers: IceServer[];
  appId: string;
  publishSessionData: MediaSessionData;
  receiveSessionData: MediaSessionData;
}

export type EventType =
  | "command:ack"
  | "room:snapshot"
  | "media:bootstrap"
  | "participant:joined"
  | "participant:left"
  | "participant:updated"
  | "host:changed"
  | "room:ended"
  | "screen-share:started"
  | "screen-share:rejected"
  | "screen-share:stopped"
  | "chat:message"
  | "reaction:received"
  | "reconnect:accepted"
  | "reconnect:expired"
  | "error";

export interface CommandAckSuccessPayload {
  ok: true;
  result?: unknown;
}

export interface CommandAckFailurePayload extends NestedError {
  ok: false;
}

export type CommandAckPayload =
  | CommandAckSuccessPayload
  | CommandAckFailurePayload;

export interface ParticipantLeftPayload {
  participantId: ParticipantId;
  state: "left";
}

export interface HostChangedPayload {
  hostParticipantId: ParticipantId;
}

export interface RoomEndedPayload {
  reason: RoomCloseReason;
}

export interface ScreenShareStartedPayload {
  claimId: ClaimId;
  participantId: ParticipantId;
  generation: number;
  trackNames: ScreenTrackName[];
}

export type ScreenShareRejectedPayload = NestedError;

export interface ScreenShareStoppedPayload {
  claimId: ClaimId;
  participantId: ParticipantId;
  generation: number;
  trackNames: ScreenTrackName[];
}

export interface ReactionReceivedPayload {
  participantId: ParticipantId;
  reaction: ReactionKind;
}

export interface ReconnectAcceptedPayload {
  connectionGeneration: number;
}

export interface EventPayloadMap {
  "command:ack": CommandAckPayload;
  "room:snapshot": RoomSnapshot;
  "media:bootstrap": MediaBootstrapPayload;
  "participant:joined": Participant;
  "participant:left": ParticipantLeftPayload;
  "participant:updated": Participant;
  "host:changed": HostChangedPayload;
  "room:ended": RoomEndedPayload;
  "screen-share:started": ScreenShareStartedPayload;
  "screen-share:rejected": ScreenShareRejectedPayload;
  "screen-share:stopped": ScreenShareStoppedPayload;
  "chat:message": ChatMessage;
  "reaction:received": ReactionReceivedPayload;
  "reconnect:accepted": ReconnectAcceptedPayload;
  "reconnect:expired": NestedError;
  error: NestedError;
}

export interface EventEnvelope<T extends EventType = EventType> {
  eventId: EventId;
  eventSequence: number;
  roomRevision: number;
  type: T;
  roomId: RoomId;
  commandId?: CommandId;
  createdAt: string;
  payload: EventPayloadMap[T];
}

export type RoomEventEnvelope = EventEnvelope<Exclude<EventType, "error">>;
