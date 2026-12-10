import type { ClaimId, ParticipantId, RoomId } from "../../packages/contracts/src/ids.js";
import type {
  Participant, ParticipantCapacity, ScreenShareLease,
} from "../../packages/contracts/src/room.js";
import {
  RoomStore, type AdmissionResult, type CreatedRoom,
} from "../../apps/api/src/rooms/store.js";
import { ReservationService } from "../../apps/api/src/rooms/reservations.js";
import { TokenStore } from "../../apps/api/src/tokens/store.js";
import { FakeMediaFixture } from "./fake-media.js";
import { FakeSfuConnectionApi } from "./fake-sfu.js";
import { TestClock, TEST_INTERVALS } from "./test-clock.js";

export interface RoomFixtureOptions {
  startAt?: number | string;
  maxActiveRooms?: number;
}

function fixtureUuid(roomIndex: number, itemIndex: number): string {
  if (!Number.isSafeInteger(roomIndex) || roomIndex < 0 || roomIndex > 0xffff ||
      !Number.isSafeInteger(itemIndex) || itemIndex < 0 || itemIndex > 0xffff) {
    throw new RangeError("Fixture identity indexes must be between 0 and 65535");
  }
  const suffix = (BigInt(roomIndex) << 16n | BigInt(itemIndex)).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${suffix}`;
}

/** Stable identities for pure contract snapshots; live RoomStore issues its own UUIDs. */
export function fixtureParticipantId(roomIndex: number, participantIndex: number): ParticipantId {
  return fixtureUuid(roomIndex, participantIndex) as ParticipantId;
}

export function fixtureParticipant(
  clock: TestClock, roomIndex: number, participantIndex: number,
  displayName: string, role: "host" | "participant" = "participant",
): Participant {
  return {
    participantId: fixtureParticipantId(roomIndex, participantIndex),
    displayName,
    role,
    state: "connected",
    joinedAt: clock.iso(),
    connectionGeneration: 0,
    publishedTracks: [],
  };
}

export function fixtureScreenLease(
  clock: TestClock, participantId: ParticipantId, claimIndex = 1,
  generation = 0,
): ScreenShareLease {
  return {
    claimId: fixtureUuid(0, claimIndex) as ClaimId,
    generation,
    participantId,
    connectionGeneration: generation,
    trackNames: ["screen"],
    state: "reserved",
    reservedAt: clock.iso(),
    reservationExpiresAt: new Date(clock.deadlineAfter(TEST_INTERVALS.screenLeaseMs)).toISOString(),
    publicationAckDeadline: new Date(clock.deadlineAfter(TEST_INTERVALS.screenLeaseMs)).toISOString(),
  };
}

/** Creates independent stores and fakes. Advance invokes cleanup without waiting for real timers. */
export class RoomFixture {
  readonly clock: TestClock;
  readonly tokens: TokenStore;
  readonly reservations: ReservationService;
  readonly rooms: RoomStore;
  readonly media = new FakeMediaFixture();
  readonly sfu = new FakeSfuConnectionApi();
  readonly #roomIds = new Set<RoomId>();
  readonly #participants = new Map<RoomId, Map<string, ParticipantId>>();

  constructor(options: RoomFixtureOptions = {}) {
    this.clock = new TestClock(options.startAt);
    this.tokens = new TokenStore({ now: this.clock.now });
    this.reservations = new ReservationService({ now: this.clock.now });
    this.rooms = new RoomStore({
      now: this.clock.now,
      tokens: this.tokens,
      reservations: this.reservations,
      maxActiveRooms: options.maxActiveRooms ?? 10,
      maxRoomDurationMs: TEST_INTERVALS.roomDurationMs,
    });
  }

  async create(displayName = "Host", capacity: ParticipantCapacity = 2): Promise<CreatedRoom> {
    const admission = await this.rooms.createRoom(displayName, capacity);
    this.#roomIds.add(admission.roomId);
    this.#participants.set(admission.roomId, new Map([["host", admission.participantId]]));
    return admission;
  }

  async join(
    roomId: RoomId, displayName: string, inviteCredential: string, label = displayName,
  ): Promise<AdmissionResult> {
    const participants = this.#participants.get(roomId);
    if (!participants) throw new RangeError("Room is not owned by this fixture");
    if (participants.has(label)) throw new RangeError("Participant label already exists in room fixture");
    const admission = await this.rooms.joinRoom(roomId, displayName, inviteCredential);
    participants.set(label, admission.participantId);
    return admission;
  }

  participantId(roomId: RoomId, label: string): ParticipantId {
    const id = this.#participants.get(roomId)?.get(label);
    if (!id) throw new RangeError("Unknown participant label in room fixture");
    return id;
  }

  async connect(admission: AdmissionResult): Promise<void> {
    await this.rooms.consumeReservation(
      admission.roomId, admission.participantId, admission.reservationId,
      admission.connectionGeneration, admission.participantToken,
    );
  }

  async disconnect(admission: AdmissionResult): Promise<void> {
    await this.rooms.markDisconnected(
      admission.roomId, admission.participantId, admission.connectionGeneration,
    );
  }

  async advanceBy(milliseconds: number): Promise<number> {
    const now = this.clock.advanceBy(milliseconds);
    await Promise.all([...this.#roomIds].map((roomId) => this.rooms.sweepExpired(roomId)));
    return now;
  }

  async advanceTo(target: number | string): Promise<number> {
    const now = this.clock.advanceTo(target);
    await Promise.all([...this.#roomIds].map((roomId) => this.rooms.sweepExpired(roomId)));
    return now;
  }

  async close(): Promise<void> {
    for (const roomId of this.#roomIds) await this.rooms.closeRoom(roomId, "shutdown");
    this.media.stopAll();
    this.#roomIds.clear();
    this.#participants.clear();
  }
}

export function createRoomFixture(options: RoomFixtureOptions = {}): RoomFixture {
  return new RoomFixture(options);
}
