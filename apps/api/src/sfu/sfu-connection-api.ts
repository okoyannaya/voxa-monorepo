import type { ParticipantId, RoomId } from "@voxa/contracts/ids";
import type { TrackName } from "@voxa/contracts/room";

export type SfuSessionRole = "publish" | "receive";
export type SfuOperation =
  | "createSession" | "publishTracks" | "subscribeTracks" | "updateTracks"
  | "closeTracks" | "renegotiate" | "inspectSession" | "closeSession";

export interface CreateSessionInput {
  roomId: RoomId;
  participantId: ParticipantId;
  mediaGeneration: number;
  role: SfuSessionRole;
}

export interface SfuSession extends CreateSessionInput {
  sessionId: string;
  /** Diagnostic only; sessionId is the authoritative provider lookup key. */
  correlationId: string;
}

export interface PublishTrackInput { trackName: TrackName; }
export interface SubscribeTrackInput {
  publisherSessionId: string;
  trackName: TrackName;
}

export interface PublishTracksInput {
  sessionId: string;
  tracks: readonly PublishTrackInput[];
}

export interface SubscribeTracksInput {
  sessionId: string;
  tracks: readonly SubscribeTrackInput[];
}

export interface SfuTrackFailure {
  code: "TRACK_FAILED" | "TRACK_NOT_FOUND";
  retryable: boolean;
}

export interface SfuTrackResult {
  trackName: TrackName;
  publisherSessionId?: string;
  status: "accepted" | "failed";
  trackId?: string;
  failure?: SfuTrackFailure;
}

export interface SfuTrackBatchResult {
  results: SfuTrackResult[];
  negotiationRequired: boolean;
}

export interface CloseTracksInput {
  sessionId: string;
  trackIds: readonly string[];
}

export interface UpdateTracksInput {
  sessionId: string;
  tracks: readonly { trackId: string; trackName: TrackName; enabled: boolean }[];
}

export interface RenegotiateInput {
  sessionId: string;
  offerSdp: string;
  iceRestart?: boolean;
}

export interface RenegotiateResult { answerSdp: string; }

export interface SfuSessionSnapshot extends SfuSession {
  state: "open" | "closed";
  negotiationRequired: boolean;
  tracks: Array<{
    trackId: string;
    trackName: TrackName;
    publisherSessionId?: string;
  }>;
}

/** Product code depends on this contract, never on a provider SDK response type. */
export interface SfuConnectionApi {
  createSession(input: CreateSessionInput): Promise<SfuSession>;
  publishTracks(input: PublishTracksInput): Promise<SfuTrackBatchResult>;
  subscribeTracks(input: SubscribeTracksInput): Promise<SfuTrackBatchResult>;
  updateTracks(input: UpdateTracksInput): Promise<SfuTrackBatchResult>;
  closeTracks(input: CloseTracksInput): Promise<void>;
  renegotiate(input: RenegotiateInput): Promise<RenegotiateResult>;
  inspectSession(sessionId: string): Promise<SfuSessionSnapshot>;
  closeSession(sessionId: string): Promise<void>;
}

export type SfuFailureKind =
  | "stale_session" | "unauthorized" | "forbidden" | "timeout"
  | "rate_limited" | "server_error" | "network_error" | "invalid_request";

/** Safe provider failure metadata. Raw provider bodies and credentials are never retained. */
export class SfuProviderError extends Error {
  constructor(
    readonly kind: SfuFailureKind,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(kind);
    this.name = "SfuProviderError";
  }
}

export type SfuRetryDecision =
  | { action: "retry"; delayMs: number }
  | { action: "replace_session" }
  | { action: "terminal" };

const RETRY_DELAYS_MS = [500, 1_000] as const;
const MAX_RETRY_AFTER_MS = 30_000;

/** `attempt` is the 1-based failed attempt; at most three total attempts. */
export function providerRetryDecision(
  failure: unknown, operation: SfuOperation, attempt: number,
): SfuRetryDecision {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError("Attempt must be a positive integer");
  }
  if (operation === "closeTracks" || operation === "closeSession") return { action: "terminal" };
  if (failure instanceof SfuProviderError && failure.kind === "stale_session") {
    return { action: "replace_session" };
  }
  if (failure instanceof SfuProviderError &&
      (failure.status === 401 || failure.status === 403 ||
        failure.kind === "unauthorized" || failure.kind === "forbidden")) {
    return { action: "terminal" };
  }
  const retryableProvider = failure instanceof SfuProviderError && (
    failure.kind === "timeout" || failure.kind === "network_error" ||
    failure.status === 408 || failure.status === 429 ||
    (failure.status !== undefined && failure.status >= 500 && failure.status <= 599)
  );
  const retryableTrack = (operation === "publishTracks" || operation === "subscribeTracks" ||
    operation === "updateTracks") &&
    typeof failure === "object" && failure !== null && "retryable" in failure &&
    failure.retryable === true;
  const retryable = retryableProvider || retryableTrack;
  if (!retryable || attempt > RETRY_DELAYS_MS.length) return { action: "terminal" };
  const base = RETRY_DELAYS_MS[attempt - 1]!;
  const retryAfter = failure instanceof SfuProviderError && Number.isFinite(failure.retryAfterMs)
    ? Math.max(0, failure.retryAfterMs!) : 0;
  return { action: "retry", delayMs: Math.min(MAX_RETRY_AFTER_MS, Math.max(base, retryAfter)) };
}
