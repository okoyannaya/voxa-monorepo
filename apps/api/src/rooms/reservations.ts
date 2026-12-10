import { createHmac, timingSafeEqual } from "node:crypto";
import { generateReservationId, randomBytes, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import type { ProvisionalReservation, ReservationKind } from "@voxa/contracts/room";
import type { TokenHash } from "@voxa/contracts/tokens";

export const RESERVATION_TTL_MS = 30_000;

export interface ReservationServiceOptions {
  now?: () => number;
  hmacKey?: Uint8Array;
}

export class ReservationService {
  readonly #key: Buffer;
  readonly #now: () => number;
  readonly ttlMs = RESERVATION_TTL_MS;

  constructor(options: ReservationServiceOptions = {}) {
    const key = options.hmacKey ?? randomBytes(32);
    if (key.length < 32) throw new RangeError("Reservation HMAC key must contain at least 32 bytes");
    this.#key = Buffer.from(key);
    this.#now = options.now ?? Date.now;
  }

  #hash(token: string): TokenHash {
    return createHmac("sha256", this.#key).update(token, "utf8").digest("hex") as TokenHash;
  }

  create(
    roomId: RoomId,
    participantId: ParticipantId,
    kind: ReservationKind,
    token: string,
    generation: number,
  ): ProvisionalReservation {
    const now = this.#now();
    return {
      reservationId: generateReservationId(),
      roomId,
      participantId,
      kind,
      tokenHash: this.#hash(token),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
      expectedConnectionGeneration: generation,
      state: "reserved",
    };
  }

  matches(reservation: ProvisionalReservation, token: unknown): boolean {
    const actual = this.#hash(typeof token === "string" ? token : "");
    return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(reservation.tokenHash, "hex"));
  }

  isExpired(reservation: ProvisionalReservation): boolean {
    return this.#now() >= Date.parse(reservation.expiresAt);
  }
}
