import type { ParticipantId } from "@voxa/contracts/ids";
import type { Participant, ParticipantRole, ParticipantState } from "@voxa/contracts/room";
import { ApiError } from "../errors/api-error.js";

export interface ParticipantRecord extends Participant {
  lastHeartbeatAt: string;
  disconnectedAt: number | null;
}

export interface Occupancy {
  joining: number;
  connected: number;
  temporarilyDisconnected: number;
  occupied: number;
}

export function normalizeDisplayName(value: unknown): string {
  if (typeof value !== "string") throw new ApiError("INVALID_REQUEST");
  const name = value.trim().normalize("NFC");
  const length = Array.from(name).length;
  if (length < 1 || length > 64) throw new ApiError("INVALID_REQUEST");
  return name;
}

export function createParticipant(
  participantId: ParticipantId,
  displayName: string,
  role: ParticipantRole,
  now: number,
): ParticipantRecord {
  const timestamp = new Date(now).toISOString();
  return {
    participantId,
    displayName,
    role,
    state: "joining",
    joinedAt: timestamp,
    lastHeartbeatAt: timestamp,
    disconnectedAt: null,
    connectionGeneration: 0,
    publishedTracks: [],
  };
}

export function occupancy(participants: Iterable<ParticipantRecord>): Occupancy {
  const count: Occupancy = { joining: 0, connected: 0, temporarilyDisconnected: 0, occupied: 0 };
  for (const participant of participants) {
    if (participant.state === "joining") count.joining++;
    else if (participant.state === "connected") count.connected++;
    else if (participant.state === "temporarily_disconnected") count.temporarilyDisconnected++;
  }
  count.occupied = count.joining + count.connected + count.temporarilyDisconnected;
  return count;
}

export function transitionParticipant(participant: ParticipantRecord, state: ParticipantState, now: number): void {
  const allowed: Record<ParticipantState, ParticipantState[]> = {
    joining: ["connected", "left"],
    connected: ["temporarily_disconnected", "left"],
    temporarily_disconnected: ["connected", "left"],
    left: [],
  };
  if (!allowed[participant.state].includes(state)) throw new ApiError("INVALID_REQUEST");
  participant.state = state;
  participant.lastHeartbeatAt = new Date(now).toISOString();
  participant.disconnectedAt = state === "temporarily_disconnected" ? now : null;
}

export function electConnectedHost(participants: Iterable<ParticipantRecord>): ParticipantRecord | null {
  const candidates = Array.from(participants).filter((participant) => participant.state === "connected");
  candidates.sort((a, b) => a.joinedAt.localeCompare(b.joinedAt) ||
    a.participantId.localeCompare(b.participantId));
  return candidates[0] ?? null;
}
