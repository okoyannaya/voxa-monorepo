import type { ClaimId, CommandId, ParticipantId, RoomId } from "./ids.js";
import type { ParticipantToken } from "./tokens.js";
import type {
  ReactionKind,
  ScreenTrackName,
  TrackLifecycleState,
  TrackSource,
  TrackName,
} from "./room.js";

export type CommandType =
  | "room:join"
  | "room:reconnect"
  | "room:leave"
  | "room:heartbeat"
  | "room:end-request"
  | "host:transfer-request"
  | "screen-share:claim"
  | "screen-share:release"
  | "chat:send"
  | "reaction:send"
  | "media:state";

export interface RoomJoinPayload {
  bootstrapToken: ParticipantToken;
}

export type RoomReconnectPayload = RoomJoinPayload;

export interface HostTransferRequestPayload {
  targetParticipantId: ParticipantId;
}

export interface ScreenShareClaimPayload {
  trackNames?: ScreenTrackName[];
}

export interface ScreenShareReleasePayload {
  claimId: ClaimId;
  generation: number;
  connectionGeneration: number;
}

export interface ChatSendPayload {
  text: string;
}

export interface ReactionSendPayload {
  reaction: ReactionKind;
}

export interface MediaStatePayload {
  trackName: TrackName;
  source: TrackSource;
  state: TrackLifecycleState;
  enabled: boolean;
  publicationId?: string;
  providerSessionId?: string;
  generation?: number;
}

export interface CommandPayloadMap {
  "room:join": RoomJoinPayload;
  "room:reconnect": RoomReconnectPayload;
  "room:leave": Record<string, never>;
  "room:heartbeat": Record<string, never>;
  "room:end-request": Record<string, never>;
  "host:transfer-request": HostTransferRequestPayload;
  "screen-share:claim": ScreenShareClaimPayload;
  "screen-share:release": ScreenShareReleasePayload;
  "chat:send": ChatSendPayload;
  "reaction:send": ReactionSendPayload;
  "media:state": MediaStatePayload;
}

export interface CommandEnvelope<T extends CommandType = CommandType> {
  commandId: CommandId;
  type: T;
  roomId: RoomId;
  participantId: ParticipantId;
  clientMessageId?: string;
  expectedRoomRevision?: number;
  payload: CommandPayloadMap[T];
}
