import type { ParticipantRecord } from "../participants/state.js";

/** Eligible host with the earliest (joinedAt, participantId) pair. */
export function electConnectedHost(participants: Iterable<ParticipantRecord>): ParticipantRecord | null {
  let selected: ParticipantRecord | null = null;
  for (const participant of participants) {
    if (participant.state !== "connected") continue;
    if (!selected || participant.joinedAt < selected.joinedAt ||
        (participant.joinedAt === selected.joinedAt && participant.participantId < selected.participantId)) {
      selected = participant;
    }
  }
  return selected;
}
