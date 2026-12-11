import {
  generateParticipantId,
  generateRoomId,
  type ParticipantId,
  type ReservationId,
  type RoomId,
} from "@voxa/contracts/ids";
import type {
  ParticipantCapacity,
  ParticipantRole,
  ProvisionalReservation,
  RoomCloseReason,
  RoomStatus,
  RoomSnapshot,
  ReservationKind,
  ScreenShareLease,
  ScreenTrackName,
  TrackState,
} from "@voxa/contracts/room";
import type { InviteCredential, ParticipantToken, ReconnectToken } from "@voxa/contracts/tokens";
import { generateEventId, type CommandId } from "@voxa/contracts/ids";
import type { CommandEnvelope, CommandPayloadMap } from "@voxa/contracts/commands";
import type { EventEnvelope, EventType } from "@voxa/contracts/events";
import { ApiError } from "../errors/api-error.js";
import { ChatService, type ChatState } from "../chat/chat-service.js";
import { reactionPayload } from "../reactions/reaction-service.js";
import { TokenBucketRateLimiter } from "../rate-limit/token-bucket.js";
import type { RateLimitConfig } from "../config/types.js";
import { HostService } from "../host/host-service.js";
import { LeaseService, type LeaseFence } from "../screen-share/lease-service.js";
import {
  expireLease, releaseLease, releaseParticipantLease,
  type LeaseCleanupReason,
} from "../screen-share/lease-cleanup.js";
import {
  createParticipant,
  normalizeDisplayName,
  occupancy,
  transitionParticipant,
  type Occupancy,
  type ParticipantRecord,
} from "../participants/state.js";
import { TokenStore, type IssuedSession } from "../tokens/store.js";
import { ReservationService } from "./reservations.js";

type Timer = ReturnType<typeof setTimeout>;

interface RoomAggregate {
  roomId: RoomId;
  status: RoomStatus;
  maxParticipants: ParticipantCapacity;
  hostParticipantId: ParticipantId;
  needsHostElection: boolean;
  participants: Map<ParticipantId, ParticipantRecord>;
  expiredParticipants: Set<ParticipantId>;
  reservations: Map<ReservationId, ProvisionalReservation>;
  screenShareLease: ScreenShareLease | null;
  screenShareGeneration: number;
  screenShareTimer: Timer | null;
  chat: ChatState;
  commandResults: Map<CommandId, StoredCommand>;
  reservationTimers: Map<ReservationId, Timer>;
  graceTimers: Map<ParticipantId, Timer>;
  deadlineTimer: Timer | null;
  roomRevision: number;
  eventSequence: number;
  createdAt: string;
  lastActivityAt: string;
  maxDurationDeadline: string;
}

export interface RoomStoreOptions {
  tokens?: TokenStore;
  reservations?: ReservationService;
  now?: () => number;
  maxActiveRooms?: number;
  maxRoomDurationMs?: number;
  rateLimitConfig?: RateLimitConfig;
  rateLimiter?: TokenBucketRateLimiter;
}

export interface RoomCloseNotice {
  roomId: RoomId;
  reason: RoomCloseReason;
  event: EventEnvelope<"room:ended"> | null;
  deferred: boolean;
  tracks: TrackState[];
  screenShareLease: ScreenShareLease | null;
}

const RECONNECT_GRACE_PERIOD_MS = 60_000;
const CLOSE_REASONS = new Set<RoomCloseReason>([
  "host_end", "last_participant_left", "max_duration", "shutdown", "provider_failure",
]);

export interface AdmissionResult {
  roomId: RoomId;
  participantId: ParticipantId;
  role: ParticipantRole;
  reservationId: ReservationId;
  reservationExpiresAt: string;
  participantToken: ParticipantToken;
  reconnectToken: ReconnectToken;
  participantTokenExpiresAt: string;
  reconnectTokenExpiresAt: string;
  connectionGeneration: number;
}

export interface CreatedRoom extends AdmissionResult {
  inviteCredential: InviteCredential;
  inviteExpiresAt: string;
}

export interface RoomView {
  roomId: RoomId;
  status: RoomStatus;
  maxParticipants: ParticipantCapacity;
  hostParticipantId: ParticipantId;
  roomRevision: number;
  eventSequence: number;
  occupancy: Occupancy;
  participants: Array<Pick<ParticipantRecord, "participantId" | "displayName" | "role" | "state" | "connectionGeneration">>;
}

export interface AppliedCommand {
  ack: EventEnvelope<"command:ack">;
  broadcasts: EventEnvelope[];
  duplicate: boolean;
}

interface StoredCommand {
  participantId: ParticipantId;
  generation: number;
  result: Omit<AppliedCommand, "duplicate">;
}

export interface BootstrapCompletion {
  snapshot: RoomSnapshot;
  snapshotSequence: number;
  mediaSequence: number;
}

function capacity(value: number): asserts value is ParticipantCapacity {
  if (value !== 2 && value !== 3 && value !== 4) throw new ApiError("INVALID_REQUEST");
}

function positiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
}

/** A process-local room aggregate. All mutations of an existing room share one queue. */
export class RoomStore {
  readonly #rooms = new Map<RoomId, RoomAggregate>();
  readonly #tails = new Map<RoomId, Promise<void>>();
  readonly #pendingClose = new Map<RoomId, RoomCloseNotice>();
  readonly #closeJobs = new Map<RoomId, Promise<void>>();
  readonly #pendingEvents = new Map<RoomId, EventEnvelope[]>();
  readonly #pendingTrackCleanup = new Map<RoomId, TrackState[]>();
  #onClosing: ((notice: RoomCloseNotice) => Promise<void>) | undefined;
  #onLifecycleEvents: ((events: EventEnvelope[]) => Promise<void>) | undefined;
  #onTracksRemoved: ((tracks: TrackState[]) => Promise<void>) | undefined;
  readonly #tokens: TokenStore;
  readonly #reservations: ReservationService;
  readonly #now: () => number;
  readonly #maxActiveRooms: number;
  readonly #maxRoomDurationMs: number;
  readonly #hostService: HostService;
  readonly #leaseService: LeaseService;
  readonly #chatService: ChatService;
  readonly #rateLimiter: TokenBucketRateLimiter;
  readonly #gracePeriodMs = RECONNECT_GRACE_PERIOD_MS;

  constructor(options: RoomStoreOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#tokens = options.tokens ?? new TokenStore({ now: this.#now });
    this.#reservations = options.reservations ?? new ReservationService({ now: this.#now });
    this.#maxActiveRooms = options.maxActiveRooms ?? 2;
    this.#maxRoomDurationMs = options.maxRoomDurationMs ?? 7_200_000;
    this.#rateLimiter = options.rateLimiter ?? new TokenBucketRateLimiter(options.rateLimitConfig, this.#now);
    this.#hostService = new HostService(this.#rateLimiter);
    this.#leaseService = new LeaseService(this.#now);
    this.#chatService = new ChatService(this.#now);
    positiveInteger(this.#maxActiveRooms, "maxActiveRooms");
    positiveInteger(this.#maxRoomDurationMs, "maxRoomDurationMs");
  }

  setLifecycleHandlers(handlers: {
    onClosing?: (notice: RoomCloseNotice) => Promise<void>;
    onEvents?: (events: EventEnvelope[]) => Promise<void>;
    onTracksRemoved?: (tracks: TrackState[]) => Promise<void>;
  }): void {
    this.#onClosing = handlers.onClosing;
    this.#onLifecycleEvents = handlers.onEvents;
    this.#onTracksRemoved = handlers.onTracksRemoved;
  }

  async #atomic<T>(roomId: RoomId, work: () => T | Promise<T>): Promise<T> {
    const previous = this.#tails.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>((resolve) => { release = resolve; });
    this.#tails.set(roomId, tail);
    await previous;
    let result!: T;
    let failure: unknown;
    try {
      result = await work();
    } catch (error) {
      failure = error;
    } finally {
      release();
      if (this.#tails.get(roomId) === tail) this.#tails.delete(roomId);
    }
    const events = this.#pendingEvents.get(roomId);
    if (events) {
      this.#pendingEvents.delete(roomId);
      try { await this.#onLifecycleEvents?.(events); }
      catch { console.error("Room lifecycle event publication failed"); }
    }
    const tracks = this.#pendingTrackCleanup.get(roomId);
    if (tracks) {
      this.#pendingTrackCleanup.delete(roomId);
      try { await this.#onTracksRemoved?.(tracks); }
      catch { console.error("Participant provider cleanup failed"); }
    }
    if (!this.#closeJobs.has(roomId) && this.#pendingClose.get(roomId)?.deferred === false) {
      await this.completeClose(roomId);
    }
    if (failure !== undefined) throw failure;
    return result;
  }

  #touch(room: RoomAggregate): void {
    room.roomRevision++;
    room.lastActivityAt = new Date(this.#now()).toISOString();
  }

  #activeRoom(roomId: RoomId): RoomAggregate {
    const room = this.#rooms.get(roomId);
    if (!room) throw new ApiError("ROOM_NOT_FOUND");
    if (room.status !== "active") throw new ApiError("ROOM_ENDED");
    return room;
  }

  #admission(
    roomId: RoomId,
    participantId: ParticipantId,
    role: ParticipantRole,
    session: IssuedSession,
    reservation: ProvisionalReservation,
  ): AdmissionResult {
    return {
      roomId,
      participantId,
      role,
      reservationId: reservation.reservationId,
      reservationExpiresAt: reservation.expiresAt,
      ...session,
    };
  }

  #scheduleReservation(room: RoomAggregate, reservation: ProvisionalReservation): void {
    const delay = Math.max(0, Date.parse(reservation.expiresAt) - this.#now());
    const timer = setTimeout(() => { void this.expireReservation(room.roomId, reservation.reservationId); }, delay);
    timer.unref();
    room.reservationTimers.set(reservation.reservationId, timer);
  }

  #scheduleGrace(room: RoomAggregate, participant: ParticipantRecord): void {
    if (participant.disconnectedAt === null || room.graceTimers.has(participant.participantId)) return;
    const delay = Math.max(0, participant.disconnectedAt + this.#gracePeriodMs - this.#now());
    const timer = setTimeout(() => { void this.sweepExpired(room.roomId); }, delay);
    timer.unref();
    room.graceTimers.set(participant.participantId, timer);
  }

  #scheduleScreenTimer(room: RoomAggregate, lease: ScreenShareLease): void {
    this.#clearScreenTimer(room);
    const deadline = Math.min(
      Date.parse(lease.reservationExpiresAt), Date.parse(lease.publicationAckDeadline) + 1,
    );
    const delay = Math.max(0, deadline - this.#now());
    const timer = setTimeout(() => { void this.sweepExpired(room.roomId); }, delay);
    timer.unref();
    room.screenShareTimer = timer;
  }

  #clearScreenTimer(room: RoomAggregate): void {
    if (room.screenShareTimer) clearTimeout(room.screenShareTimer);
    room.screenShareTimer = null;
  }

  #clearReservationTimer(room: RoomAggregate, id: ReservationId): void {
    const timer = room.reservationTimers.get(id);
    if (timer) clearTimeout(timer);
    room.reservationTimers.delete(id);
  }

  #clearGraceTimer(room: RoomAggregate, id: ParticipantId): void {
    const timer = room.graceTimers.get(id);
    if (timer) clearTimeout(timer);
    room.graceTimers.delete(id);
  }

  #beginCloseInLock(
    room: RoomAggregate, reason: RoomCloseReason, deferred = false,
    removedTracks: TrackState[] = [], alreadyTouched = false,
  ): void {
    if (room.status !== "active") return;
    room.status = "ending";
    this.#clearScreenTimer(room);
    if (!alreadyTouched) this.#touch(room);
    const event = deferred ? null : this.#lifecycleEvent(room, "room:ended", { reason }) as EventEnvelope<"room:ended">;
    this.#pendingClose.set(room.roomId, {
      roomId: room.roomId,
      reason,
      event,
      deferred,
      tracks: Array.from(room.participants.values()).flatMap((participant) =>
        participant.publishedTracks.map((track) => ({ ...track }))).concat(removedTracks),
      screenShareLease: room.screenShareLease && { ...room.screenShareLease },
    });
  }

  #finishCloseInLock(room: RoomAggregate): void {
    for (const id of room.reservationTimers.keys()) this.#clearReservationTimer(room, id);
    for (const id of room.graceTimers.keys()) this.#clearGraceTimer(room, id);
    if (room.deadlineTimer) clearTimeout(room.deadlineTimer);
    this.#clearScreenTimer(room);
    room.reservations.clear();
    room.participants.clear();
    room.expiredParticipants.clear();
    room.screenShareLease = null;
    this.#chatService.clear(room.chat);
    room.commandResults.clear();
    this.#rateLimiter.forgetRoom(room.roomId);
    this.#tokens.revokeRoom(room.roomId);
    room.status = "ended";
    this.#rooms.delete(room.roomId);
  }

  #lifecycleEvent(room: RoomAggregate, type: EventType, payload: EventEnvelope["payload"]): EventEnvelope {
    return {
      eventId: generateEventId(), eventSequence: ++room.eventSequence,
      roomRevision: room.roomRevision, type, roomId: room.roomId,
      createdAt: new Date(this.#now()).toISOString(), payload,
    };
  }

  #queueEvent(room: RoomAggregate, type: EventType, payload: EventEnvelope["payload"]): void {
    const events = this.#pendingEvents.get(room.roomId) ?? [];
    events.push(this.#lifecycleEvent(room, type, payload));
    this.#pendingEvents.set(room.roomId, events);
  }

  #electHostIfNeeded(room: RoomAggregate): void {
    this.#hostService.electIfNeeded(room);
  }

  #removeParticipant(
    room: RoomAggregate, participantId: ParticipantId,
    lifecycle = false, deferClose = false, expiredGrace = false,
  ): void {
    const participant = room.participants.get(participantId);
    if (!participant) return;
    const removedTracks = participant.publishedTracks.map((track) => ({ ...track }));
    for (const reservation of room.reservations.values()) {
      if (reservation.participantId !== participantId) continue;
      reservation.state = "cancelled";
      room.reservations.delete(reservation.reservationId);
      this.#clearReservationTimer(room, reservation.reservationId);
    }
    this.#clearGraceTimer(room, participantId);
    transitionParticipant(participant, "left", this.#now());
    room.participants.delete(participantId);
    const releasedLease = releaseParticipantLease(
      room, participantId, participant.connectionGeneration, "participant_left",
    );
    if (releasedLease) this.#clearScreenTimer(room);
    if (expiredGrace) room.expiredParticipants.add(participantId);
    this.#tokens.revokeParticipant(room.roomId, participantId);
    if (participantId === room.hostParticipantId) room.needsHostElection = true;
    const previousHost = room.hostParticipantId;
    this.#electHostIfNeeded(room);
    this.#touch(room);
    if (releasedLease) this.#queueEvent(room, "screen-share:stopped", {
      claimId: releasedLease.claimId, participantId, generation: releasedLease.generation,
      trackNames: [...releasedLease.trackNames],
    });
    if (lifecycle) {
      this.#queueEvent(room, "participant:left", { participantId, state: "left" });
      if (room.participants.size > 0 && room.hostParticipantId !== previousHost) {
        this.#queueEvent(room, "host:changed", { hostParticipantId: room.hostParticipantId });
      }
    }
    if (room.participants.size === 0) {
      this.#beginCloseInLock(room, "last_participant_left", deferClose, removedTracks, true);
    } else if (removedTracks.length > 0) {
      const pending = this.#pendingTrackCleanup.get(room.roomId) ?? [];
      pending.push(...removedTracks);
      this.#pendingTrackCleanup.set(room.roomId, pending);
    }
  }

  #expireReservationInLock(room: RoomAggregate, reservation: ProvisionalReservation): void {
    if (reservation.state !== "reserved" || !this.#reservations.isExpired(reservation)) return;
    reservation.state = "expired";
    room.reservations.delete(reservation.reservationId);
    this.#clearReservationTimer(room, reservation.reservationId);
    const participant = room.participants.get(reservation.participantId);
    if (participant && participant.connectionGeneration === reservation.expectedConnectionGeneration) {
      if (reservation.kind === "reconnect" && participant.state === "temporarily_disconnected") {
        this.#tokens.expireParticipantBootstrap(room.roomId, participant.participantId,
          reservation.expectedConnectionGeneration);
        return;
      }
      this.#removeParticipant(room, participant.participantId);
    }
  }

  #expireDueInLock(room: RoomAggregate): void {
    if (this.#now() >= Date.parse(room.maxDurationDeadline)) {
      this.#beginCloseInLock(room, "max_duration");
      return;
    }
    for (const reservation of room.reservations.values()) {
      this.#expireReservationInLock(room, reservation);
      if (room.status !== "active") return;
    }
    const expiredScreen = expireLease(room, this.#now());
    if (expiredScreen) {
      this.#clearScreenTimer(room);
      this.#touch(room);
      this.#queueEvent(room, "screen-share:stopped", {
        claimId: expiredScreen.claimId, participantId: expiredScreen.participantId,
        generation: expiredScreen.generation, trackNames: [...expiredScreen.trackNames],
      });
    }
    for (const participant of room.participants.values()) {
      if (participant.state === "temporarily_disconnected" && participant.disconnectedAt !== null &&
          this.#now() - participant.disconnectedAt >= this.#gracePeriodMs) {
        this.#removeParticipant(room, participant.participantId, true, false, true);
        if (room.status !== "active") return;
      }
    }
  }

  async createRoom(displayName: unknown, maxParticipants: number, sourceIp = "unknown"): Promise<CreatedRoom> {
    const roomId = generateRoomId();
    return this.#atomic(roomId, () => {
      const name = normalizeDisplayName(displayName);
      capacity(maxParticipants);
      this.#rateLimiter.consume("create", { sourceIp });
      return this.#createRoomInLock(roomId, name, maxParticipants);
    });
  }

  #createRoomInLock(roomId: RoomId, displayName: unknown, maxParticipants: number): CreatedRoom {
    const name = normalizeDisplayName(displayName);
    capacity(maxParticipants);
    if (this.#rooms.size >= this.#maxActiveRooms) throw new ApiError("CAPACITY_LIMITED");
    const participantId = generateParticipantId();
    const now = this.#now();
    try {
      const invite = this.#tokens.issueInvite(roomId);
      const session = this.#tokens.issueSession(roomId, participantId, 0);
      const reservation = this.#reservations.create(
        roomId, participantId, "create_host", session.participantToken, 0,
      );
      const createdAt = new Date(now).toISOString();
      const participant = createParticipant(participantId, name, "host", now);
      const room: RoomAggregate = {
        roomId,
        status: "active",
        maxParticipants,
        hostParticipantId: participantId,
        needsHostElection: false,
        participants: new Map([[participantId, participant]]),
        expiredParticipants: new Set(),
        reservations: new Map([[reservation.reservationId, reservation]]),
        screenShareLease: null,
        screenShareGeneration: 0,
        screenShareTimer: null,
        chat: this.#chatService.createState(),
        commandResults: new Map(),
        reservationTimers: new Map(),
        graceTimers: new Map(),
        deadlineTimer: null,
        roomRevision: 1,
        eventSequence: 0,
        createdAt,
        lastActivityAt: createdAt,
        maxDurationDeadline: new Date(now + this.#maxRoomDurationMs).toISOString(),
      };
      this.#rooms.set(roomId, room);
      this.#scheduleReservation(room, reservation);
      const deadlineTimer = setTimeout(() => { void this.sweepExpired(roomId); }, this.#maxRoomDurationMs);
      deadlineTimer.unref();
      room.deadlineTimer = deadlineTimer;
      return {
        ...this.#admission(roomId, participantId, "host", session, reservation),
        inviteCredential: invite.inviteCredential,
        inviteExpiresAt: invite.expiresAt,
      };
    } catch (error) {
      this.#tokens.revokeRoom(roomId);
      this.#rooms.delete(roomId);
      throw error;
    }
  }

  async joinRoom(roomId: RoomId, displayName: unknown, inviteCredential: unknown,
                 sourceIp = "unknown"): Promise<AdmissionResult> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      const name = normalizeDisplayName(displayName);
      this.#tokens.verifyInvite(roomId, inviteCredential);
      this.#rateLimiter.consume("join", { roomId, sourceIp,
        inviteCredential: inviteCredential as string });
      if (occupancy(room.participants.values()).occupied >= room.maxParticipants) {
        throw new ApiError("ROOM_FULL");
      }
      const participantId = generateParticipantId();
      try {
        const session = this.#tokens.issueSession(roomId, participantId, 0);
        const reservation = this.#reservations.create(
          roomId, participantId, "join", session.participantToken, 0,
        );
        const participant = createParticipant(participantId, name, "participant", this.#now());
        room.participants.set(participantId, participant);
        room.reservations.set(reservation.reservationId, reservation);
        this.#scheduleReservation(room, reservation);
        this.#touch(room);
        return this.#admission(roomId, participantId, "participant", session, reservation);
      } catch (error) {
        this.#tokens.revokeParticipant(roomId, participantId);
        throw error;
      }
    });
  }

  async reconnectRoom(
    roomId: RoomId, participantId: ParticipantId, reconnectToken: unknown,
  ): Promise<AdmissionResult> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      const participant = room.participants.get(participantId);
      if (!participant) {
        throw new ApiError(room.expiredParticipants.has(participantId)
          ? "RECONNECT_EXPIRED" : "PARTICIPANT_NOT_FOUND");
      }
      if (participant.state !== "temporarily_disconnected") throw new ApiError("TOKEN_REPLAYED");
      if (Array.from(room.reservations.values()).some((item) => item.participantId === participantId)) {
        throw new ApiError("ALREADY_BOOTSTRAPPED");
      }
      this.#rateLimiter.consume("reconnect", { roomId, participantId });
      const session = this.#tokens.reconnect(roomId, participantId, reconnectToken);
      participant.connectionGeneration = session.connectionGeneration;
      const reservation = this.#reservations.create(
        roomId, participantId, "reconnect", session.participantToken, session.connectionGeneration,
      );
      room.reservations.set(reservation.reservationId, reservation);
      this.#scheduleReservation(room, reservation);
      this.#touch(room);
      return this.#admission(roomId, participantId, participant.role, session, reservation);
    });
  }

  async consumeReservation(
    roomId: RoomId,
    participantId: ParticipantId,
    reservationId: ReservationId,
    generation: number,
    participantToken: unknown,
  ): Promise<void> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      const reservation = room.reservations.get(reservationId);
      if (!reservation || reservation.state !== "reserved") throw new ApiError("TOKEN_REPLAYED");
      this.#consumeInLock(room, reservation, participantId, generation, participantToken);
    });
  }

  #consumeInLock(
    room: RoomAggregate,
    reservation: ProvisionalReservation,
    participantId: ParticipantId,
    generation: number,
    participantToken: unknown,
  ): void {
    if (reservation.roomId !== room.roomId || reservation.participantId !== participantId ||
        reservation.expectedConnectionGeneration !== generation ||
        !this.#reservations.matches(reservation, participantToken)) {
      throw new ApiError("INVALID_TOKEN");
    }
    const participant = room.participants.get(participantId);
    if (!participant || participant.connectionGeneration !== generation) throw new ApiError("TOKEN_REPLAYED");
    this.#tokens.consumeParticipant(room.roomId, participantId, generation, participantToken);
    transitionParticipant(participant, "connected", this.#now());
    reservation.state = "consumed";
    room.reservations.delete(reservation.reservationId);
    this.#clearReservationTimer(room, reservation.reservationId);
    this.#clearGraceTimer(room, participantId);
    const previousHost = room.hostParticipantId;
    this.#electHostIfNeeded(room);
    this.#touch(room);
    if (room.hostParticipantId !== previousHost) {
      this.#queueEvent(room, "host:changed", { hostParticipantId: room.hostParticipantId });
    }
  }

  async completeBootstrap(
    roomId: RoomId,
    participantId: ParticipantId,
    generation: number,
    participantToken: unknown,
    kind: "room:join" | "room:reconnect",
  ): Promise<BootstrapCompletion> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      const allowedKinds: ReservationKind[] = kind === "room:reconnect"
        ? ["reconnect"] : ["create_host", "join"];
      const reservation = Array.from(room.reservations.values()).find((candidate) =>
        candidate.participantId === participantId && allowedKinds.includes(candidate.kind) &&
        candidate.expectedConnectionGeneration === generation && candidate.state === "reserved");
      if (!reservation) throw new ApiError("TOKEN_REPLAYED");
      this.#consumeInLock(room, reservation, participantId, generation, participantToken);
      const snapshotSequence = ++room.eventSequence;
      const mediaSequence = ++room.eventSequence;
      const snapshot = this.#snapshotInLock(room);
      snapshot.lastEventSequence = snapshotSequence;
      return { snapshot, snapshotSequence, mediaSequence };
    });
  }

  #snapshotInLock(room: RoomAggregate): RoomSnapshot {
    return {
        schemaVersion: 1,
        roomRevision: room.roomRevision,
        lastEventSequence: room.eventSequence,
        room: {
          roomId: room.roomId,
          status: room.status,
          maxParticipants: room.maxParticipants,
          hostParticipantId: room.hostParticipantId,
        },
        participants: Array.from(room.participants.values(), (participant) => ({
          participantId: participant.participantId,
          displayName: participant.displayName,
          role: participant.role,
          state: participant.state,
          joinedAt: participant.joinedAt,
          connectionGeneration: participant.connectionGeneration,
          publishedTracks: participant.publishedTracks.map((track) => ({ ...track })),
        })),
        publications: Array.from(room.participants.values()).flatMap((participant) =>
          participant.publishedTracks.map((track) => ({ ...track }))),
        chat: this.#chatService.snapshot(room.chat),
      };
  }

  async readSnapshot(roomId: RoomId): Promise<RoomSnapshot> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      return this.#snapshotInLock(room);
    });
  }

  async allocateEvent(roomId: RoomId): Promise<{ roomRevision: number; eventSequence: number }> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      return { roomRevision: room.roomRevision, eventSequence: ++room.eventSequence };
    });
  }

  #commandEvent(
    room: RoomAggregate, type: EventType, payload: EventEnvelope["payload"], commandId: CommandId,
  ): EventEnvelope {
    return {
      eventId: generateEventId(),
      eventSequence: ++room.eventSequence,
      roomRevision: room.roomRevision,
      type,
      roomId: room.roomId,
      commandId,
      createdAt: new Date(this.#now()).toISOString(),
      payload,
    };
  }

  async applyCommand(command: CommandEnvelope, generation: number): Promise<AppliedCommand> {
    return this.#atomic(command.roomId, () => {
      const room = this.#activeRoom(command.roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(command.roomId);
      const prior = room.commandResults.get(command.commandId);
      if (prior) {
        if (prior.participantId !== command.participantId || prior.generation !== generation) {
          throw new ApiError("INVALID_TOKEN");
        }
        return { ...prior.result, duplicate: true };
      }
      const participant = room.participants.get(command.participantId);
      if (!participant || participant.state !== "connected" ||
          participant.connectionGeneration !== generation) throw new ApiError("INVALID_TOKEN");
      if (command.type === "chat:send" && command.clientMessageId) {
        const priorId = this.#chatService.prior(room.chat, command.participantId, command.clientMessageId);
        if (priorId) {
          const priorChat = room.commandResults.get(priorId as CommandId);
          if (priorChat) return { ...priorChat.result, duplicate: true };
        }
      }
      if (command.expectedRoomRevision !== undefined && command.expectedRoomRevision !== room.roomRevision) {
        throw new ApiError("REVISION_CONFLICT");
      }

      const events: Array<{ type: EventType; payload: EventEnvelope["payload"] }> = [];
      let result: unknown;
      switch (command.type) {
        case "room:heartbeat":
          participant.lastHeartbeatAt = new Date(this.#now()).toISOString();
          this.#touch(room);
          break;
        case "reaction:send": {
          const reaction = (command.payload as CommandPayloadMap["reaction:send"]).reaction;
          const payload = reactionPayload(participant.participantId, reaction);
          this.#rateLimiter.consume("reaction", { roomId: room.roomId,
            participantId: participant.participantId });
          this.#touch(room);
          events.push({ type: "reaction:received", payload });
          break;
        }
        case "chat:send": {
          const text = this.#chatService.validateText((command.payload as CommandPayloadMap["chat:send"]).text);
          if (!command.clientMessageId) throw new ApiError("INVALID_REQUEST");
          this.#rateLimiter.consume("chat", { roomId: room.roomId,
            participantId: participant.participantId });
          this.#touch(room);
          const message = this.#chatService.append(room.chat, {
            clientMessageId: command.clientMessageId,
            participantId: participant.participantId,
            displayNameSnapshot: participant.displayName,
            text,
            roomRevision: room.roomRevision,
          });
          result = { messageId: message.messageId };
          events.push({ type: "chat:message", payload: message });
          break;
        }
        case "screen-share:claim": {
          const requested = (command.payload as CommandPayloadMap["screen-share:claim"]).trackNames;
          this.#rateLimiter.consume("screenClaim", { roomId: room.roomId,
            participantId: participant.participantId });
          const lease = this.#leaseService.claim(
            room, participant.participantId, generation, requested,
          );
          this.#scheduleScreenTimer(room, lease);
          this.#touch(room);
          result = lease;
          break;
        }
        case "screen-share:release": {
          const fence = command.payload as CommandPayloadMap["screen-share:release"];
          const released = releaseLease(room, participant.participantId, fence, "explicit_stop");
          if (released) {
            this.#clearScreenTimer(room);
            this.#touch(room);
            events.push({ type: "screen-share:stopped", payload: {
              claimId: released.claimId, participantId: participant.participantId,
              generation: released.generation, trackNames: [...released.trackNames],
            } });
          }
          result = { released: released !== null };
          break;
        }
        case "host:transfer-request": {
          const targetId = this.#hostService.transfer(
            room, participant.participantId,
            (command.payload as CommandPayloadMap["host:transfer-request"]).targetParticipantId,
            command.expectedRoomRevision,
          );
          this.#touch(room);
          events.push({ type: "host:changed", payload: { hostParticipantId: targetId } });
          break;
        }
        case "room:leave": {
          const previousHost = room.hostParticipantId;
          this.#removeParticipant(room, participant.participantId, false, true);
          events.push({ type: "participant:left", payload: { participantId: participant.participantId, state: "left" } });
          if (room.status === "active" && room.hostParticipantId !== previousHost) {
            events.push({ type: "host:changed", payload: { hostParticipantId: room.hostParticipantId } });
          }
          if (room.status === "ending") {
            events.push({ type: "room:ended", payload: { reason: "last_participant_left" } });
          }
          break;
        }
        case "room:end-request":
          if (room.hostParticipantId !== participant.participantId) throw new ApiError("NOT_HOST");
          this.#beginCloseInLock(room, "host_end", true);
          events.push({ type: "room:ended", payload: { reason: "host_end" } });
          break;
        default:
          throw new ApiError("INVALID_REQUEST");
      }

      const ack = this.#commandEvent(
        room, "command:ack", { ok: true, ...(result === undefined ? {} : { result }) }, command.commandId,
      ) as EventEnvelope<"command:ack">;
      const broadcasts = events.map((event) => this.#commandEvent(room, event.type, event.payload, command.commandId));
      const stored: StoredCommand = {
        participantId: command.participantId,
        generation,
        result: { ack, broadcasts },
      };
      room.commandResults.set(command.commandId, stored);
      if (command.type === "chat:send" && command.clientMessageId) {
        this.#chatService.remember(room.chat, command.participantId,
          command.clientMessageId, command.commandId);
      }
      return { ...stored.result, duplicate: false };
    });
  }

  /** Backend-only provider acknowledgement; a browser media:state cannot activate a lease. */
  async acknowledgeScreenPublication(
    roomId: RoomId, participantId: ParticipantId, fence: LeaseFence,
    publishedTracks: readonly ScreenTrackName[],
  ): Promise<boolean> {
    return this.#atomic(roomId, () => {
      const room = this.#rooms.get(roomId);
      if (!room || room.status !== "active") return false;
      this.#expireDueInLock(room);
      if (room.status !== "active") return false;
      const participant = room.participants.get(participantId);
      if (!participant || participant.state !== "connected" ||
          participant.connectionGeneration !== fence.connectionGeneration) return false;
      const active = this.#leaseService.acknowledgePublication(
        room, participantId, fence, publishedTracks,
      );
      if (!active) return false;
      this.#clearScreenTimer(room);
      this.#touch(room);
      this.#queueEvent(room, "screen-share:started", {
        claimId: active.claimId, participantId, generation: active.generation,
        trackNames: [...active.trackNames],
      });
      return true;
    });
  }

  /** Provider/UI cleanup paths share the same fenced transition. */
  async releaseScreenShare(
    roomId: RoomId, participantId: ParticipantId, fence: LeaseFence,
    reason: LeaseCleanupReason,
  ): Promise<boolean> {
    return this.#atomic(roomId, () => {
      const room = this.#rooms.get(roomId);
      if (!room || room.status !== "active") return false;
      const released = releaseLease(room, participantId, fence, reason);
      if (!released) return false;
      this.#clearScreenTimer(room);
      this.#touch(room);
      this.#queueEvent(room, "screen-share:stopped", {
        claimId: released.claimId, participantId, generation: released.generation,
        trackNames: [...released.trackNames],
      });
      return true;
    });
  }

  async markDisconnected(roomId: RoomId, participantId: ParticipantId, generation: number): Promise<void> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      const participant = room.participants.get(participantId);
      if (!participant) throw new ApiError("PARTICIPANT_NOT_FOUND");
      if (participant.connectionGeneration !== generation) throw new ApiError("TOKEN_REPLAYED");
      if (participant.state === "temporarily_disconnected") return;
      if (participant.state !== "connected") throw new ApiError("INVALID_REQUEST");
      this.#tokens.markDisconnected(roomId, participantId, generation);
      transitionParticipant(participant, "temporarily_disconnected", this.#now());
      const releasedLease = releaseParticipantLease(room, participantId, generation, "disconnect");
      if (releasedLease) this.#clearScreenTimer(room);
      this.#scheduleGrace(room, participant);
      this.#touch(room);
      if (releasedLease) this.#queueEvent(room, "screen-share:stopped", {
        claimId: releasedLease.claimId, participantId, generation: releasedLease.generation,
        trackNames: [...releasedLease.trackNames],
      });
      this.#queueEvent(room, "participant:updated", {
        participantId: participant.participantId, displayName: participant.displayName,
        role: participant.role, state: participant.state, joinedAt: participant.joinedAt,
        connectionGeneration: participant.connectionGeneration,
        publishedTracks: participant.publishedTracks.map((track) => ({ ...track })),
      });
    });
  }

  async leaveParticipant(roomId: RoomId, participantId: ParticipantId): Promise<void> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#removeParticipant(room, participantId, true);
    });
  }

  async expireReservation(roomId: RoomId, reservationId: ReservationId): Promise<boolean> {
    return this.#atomic(roomId, () => {
      const room = this.#rooms.get(roomId);
      if (!room) return false;
      const reservation = room.reservations.get(reservationId);
      if (!reservation) return false;
      if (!this.#reservations.isExpired(reservation)) {
        this.#clearReservationTimer(room, reservationId);
        this.#scheduleReservation(room, reservation);
        return false;
      }
      this.#expireReservationInLock(room, reservation);
      return true;
    });
  }

  async sweepExpired(roomId: RoomId): Promise<void> {
    return this.#atomic(roomId, () => {
      const room = this.#rooms.get(roomId);
      if (room) this.#expireDueInLock(room);
    });
  }

  async closeRoom(roomId: RoomId, reason: RoomCloseReason): Promise<boolean> {
    if (!CLOSE_REASONS.has(reason)) throw new ApiError("INVALID_REQUEST");
    return this.#atomic(roomId, () => {
      const room = this.#rooms.get(roomId);
      if (!room || room.status !== "active") return false;
      this.#beginCloseInLock(room, reason);
      return true;
    });
  }

  async completeClose(roomId: RoomId): Promise<void> {
    const notice = this.#pendingClose.get(roomId);
    if (!notice) return;
    const current = this.#closeJobs.get(roomId);
    if (current) return current;
    const job = (async () => {
      try {
        await this.#onClosing?.(notice);
      } catch {
        console.error("Room close cleanup failed");
      } finally {
        await this.#atomic(roomId, () => {
          const room = this.#rooms.get(roomId);
          if (room?.status === "ending") this.#finishCloseInLock(room);
          this.#pendingClose.delete(roomId);
        });
      }
    })();
    this.#closeJobs.set(roomId, job);
    try { await job; } finally { this.#closeJobs.delete(roomId); }
  }

  async getRoom(roomId: RoomId): Promise<RoomView> {
    return this.#atomic(roomId, () => {
      const room = this.#activeRoom(roomId);
      this.#expireDueInLock(room);
      this.#activeRoom(roomId);
      return {
        roomId: room.roomId,
        status: room.status,
        maxParticipants: room.maxParticipants,
        hostParticipantId: room.hostParticipantId,
        roomRevision: room.roomRevision,
        eventSequence: room.eventSequence,
        occupancy: occupancy(room.participants.values()),
        participants: Array.from(room.participants.values(), (participant) => ({
          participantId: participant.participantId,
          displayName: participant.displayName,
          role: participant.role,
          state: participant.state,
          connectionGeneration: participant.connectionGeneration,
        })),
      };
    });
  }

  roomIds(): RoomId[] {
    return [...this.#rooms.keys()];
  }

  isActive(roomId: RoomId): boolean {
    return this.#rooms.get(roomId)?.status === "active";
  }

  activeTimerCount(): number {
    let count = 0;
    for (const room of this.#rooms.values()) {
      count += room.reservationTimers.size + room.graceTimers.size +
        Number(room.deadlineTimer !== null) + Number(room.screenShareTimer !== null);
    }
    return count;
  }
}
