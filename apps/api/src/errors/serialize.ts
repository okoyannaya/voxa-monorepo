import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  type ErrorCode,
  type NestedError,
} from "@voxa/contracts/errors";
import { ApiError } from "./api-error.js";

const PUBLIC_MESSAGES: Record<ErrorCode, string> = {
  ROOM_NOT_FOUND: "Room not found",
  ROOM_ENDED: "Room has ended",
  ROOM_FULL: "Room is full",
  INVALID_REQUEST: "Invalid request",
  INVALID_TOKEN: "Invalid credential",
  TOKEN_EXPIRED: "Credential expired",
  TOKEN_REPLAYED: "Credential already used",
  TOKEN_CROSS_ROOM: "Credential is invalid for this room",
  INVITE_INVALID: "Invalid invitation",
  INVITE_EXPIRED: "Invitation expired",
  BOOTSTRAP_REQUIRED: "Bootstrap required",
  ALREADY_BOOTSTRAPPED: "Already bootstrapped",
  REVISION_CONFLICT: "Room revision conflict",
  PARTICIPANT_NOT_FOUND: "Participant not found",
  NOT_HOST: "Host permission required",
  TARGET_NOT_CONNECTED: "Target is not connected",
  SCREEN_SHARE_BUSY: "Screen sharing is busy",
  MESSAGE_TOO_LONG: "Message is too long",
  RATE_LIMITED: "Too many requests",
  CAPACITY_LIMITED: "Service capacity reached",
  SFU_UNAVAILABLE: "Media service unavailable",
  RECONNECT_EXPIRED: "Reconnect window expired",
  INTERNAL_ERROR: "Internal server error",
};

function safeCode(error: unknown): ErrorCode {
  return error instanceof ApiError && Object.hasOwn(ERROR_HTTP_STATUS, error.code)
    ? error.code
    : "INTERNAL_ERROR";
}

export function serializeError(error: unknown): NestedError {
  const code = safeCode(error);
  const details: NestedError["error"] = { code, message: PUBLIC_MESSAGES[code] };
  if (code === "RATE_LIMITED" && error instanceof ApiError &&
      Number.isSafeInteger(error.retryAfterMs) && error.retryAfterMs! >= 0) {
    details.retryAfterMs = error.retryAfterMs;
  }
  return { error: details };
}

export function errorHttpStatus(error: unknown): number {
  return ERROR_HTTP_STATUS[safeCode(error)];
}

export function normalizeHttpError(error: unknown): unknown {
  if (error instanceof ApiError) return error;
  if (typeof error === "object" && error !== null && "statusCode" in error &&
      error.statusCode === 400) return new ApiError(ERROR_CODES.INVALID_REQUEST);
  return error;
}
