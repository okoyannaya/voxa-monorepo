import type { ParticipantId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";

export type Reaction = "like" | "dislike" | "heart" | "eyes";
const allowed = new Set<Reaction>(["like", "dislike", "heart", "eyes"]);

/** Reactions exist only as broadcast payloads, never in the room snapshot. */
export function reactionPayload(participantId: ParticipantId, value: unknown): {
  participantId: ParticipantId; reaction: Reaction;
} {
  if (typeof value !== "string" || !allowed.has(value as Reaction)) {
    throw new ApiError("INVALID_REQUEST");
  }
  return { participantId, reaction: value as Reaction };
}
