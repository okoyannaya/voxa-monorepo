import { createHmac, timingSafeEqual } from "node:crypto";
import {
  generateInviteCredential,
  generateParticipantToken,
  generateReconnectToken,
  isBase64UrlCredential,
  TOKEN_TTL_SECONDS,
  type InviteCredential,
  type ParticipantToken,
  type ReconnectToken,
  type TokenHash,
} from "@voxa/contracts/tokens";
import { randomBytes, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";

type TokenKind = "invite" | "participant" | "reconnect";

interface StoredToken {
  hash: TokenHash;
  kind: TokenKind;
  roomId: RoomId;
  participantId?: ParticipantId;
  generation?: number;
  expiresAt: number;
  used: boolean;
}

interface ParticipantTokens {
  generation: number;
  participantHash: TokenHash;
  reconnectHash: TokenHash;
  disconnectedAt: number | null;
}

interface RoomTokens {
  inviteHash?: TokenHash;
  participants: Map<ParticipantId, ParticipantTokens>;
  hashes: Set<TokenHash>;
}

export interface TokenStoreOptions {
  now?: () => number;
  hmacKey?: Uint8Array;
  reconnectGracePeriodMs?: number;
}

export interface IssuedInvite {
  inviteCredential: InviteCredential;
  expiresAt: string;
}

export interface IssuedSession {
  participantToken: ParticipantToken;
  reconnectToken: ReconnectToken;
  participantTokenExpiresAt: string;
  reconnectTokenExpiresAt: string;
  connectionGeneration: number;
}

function isCanonicalCredential(value: unknown): value is string {
  return typeof value === "string" && isBase64UrlCredential(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value;
}

/** Process-local, in-memory credential registry. No raw bearer value is retained. */
export class TokenStore {
  readonly #key: Buffer;
  readonly #now: () => number;
  readonly #gracePeriodMs: number;
  readonly #rooms = new Map<RoomId, RoomTokens>();
  readonly #byHash = new Map<TokenHash, StoredToken>();

  constructor(options: TokenStoreOptions = {}) {
    const key = options.hmacKey ?? randomBytes(32);
    if (key.length < 32) throw new RangeError("HMAC key must contain at least 32 bytes");
    const gracePeriodMs = options.reconnectGracePeriodMs ?? 60_000;
    if (!Number.isSafeInteger(gracePeriodMs) || gracePeriodMs <= 0) {
      throw new RangeError("Reconnect grace period must be a positive integer");
    }
    this.#key = Buffer.from(key);
    this.#now = options.now ?? Date.now;
    this.#gracePeriodMs = gracePeriodMs;
  }

  #hash(credential: string): TokenHash {
    return createHmac("sha256", this.#key).update(credential, "utf8").digest("hex") as TokenHash;
  }

  #room(roomId: RoomId): RoomTokens {
    let room = this.#rooms.get(roomId);
    if (!room) {
      room = { participants: new Map(), hashes: new Set() };
      this.#rooms.set(roomId, room);
    }
    return room;
  }

  #makeToken(
    credential: string,
    kind: TokenKind,
    roomId: RoomId,
    expiresAt: number,
    participantId?: ParticipantId,
    generation?: number,
  ): StoredToken {
    const hash = this.#hash(credential);
    if (this.#byHash.has(hash)) throw new Error("Credential collision");
    return { hash, kind, roomId, participantId, generation, expiresAt, used: false };
  }

  #store(room: RoomTokens, token: StoredToken): void {
    room.hashes.add(token.hash);
    this.#byHash.set(token.hash, token);
  }

  #lookup(credential: unknown, kind: TokenKind, roomId: RoomId): StoredToken {
    if (!isCanonicalCredential(credential)) {
      throw new ApiError(kind === "invite" ? "INVITE_INVALID" : "INVALID_TOKEN");
    }
    const hash = this.#hash(credential);
    const record = this.#byHash.get(hash);
    // Always perform a fixed-length comparison, including the unknown-token path.
    const expected = Buffer.from(record?.hash ?? "0".repeat(64), "hex");
    const matches = timingSafeEqual(Buffer.from(hash, "hex"), expected);
    if (!record || !matches || record.kind !== kind) {
      throw new ApiError(kind === "invite" ? "INVITE_INVALID" : "INVALID_TOKEN");
    }
    if (record.roomId !== roomId) throw new ApiError("TOKEN_CROSS_ROOM");
    if (record.used) throw new ApiError("TOKEN_REPLAYED");
    if (this.#now() >= record.expiresAt) {
      throw new ApiError(kind === "invite" ? "INVITE_EXPIRED" : "TOKEN_EXPIRED");
    }
    return record;
  }

  issueInvite(roomId: RoomId): IssuedInvite {
    const room = this.#room(roomId);
    const inviteCredential = generateInviteCredential();
    const expiresAt = this.#now() + TOKEN_TTL_SECONDS.invite * 1000;
    const record = this.#makeToken(inviteCredential, "invite", roomId, expiresAt);
    if (room.inviteHash) this.#byHash.get(room.inviteHash)!.used = true;
    this.#store(room, record);
    room.inviteHash = record.hash;
    return { inviteCredential, expiresAt: new Date(expiresAt).toISOString() };
  }

  verifyInvite(roomId: RoomId, credential: unknown): void {
    const record = this.#lookup(credential, "invite", roomId);
    if (this.#rooms.get(roomId)?.inviteHash !== record.hash) {
      throw new ApiError("INVITE_INVALID");
    }
  }

  issueSession(roomId: RoomId, participantId: ParticipantId, generation: number): IssuedSession {
    if (!Number.isSafeInteger(generation) || generation < 0) {
      throw new RangeError("Connection generation must be a non-negative integer");
    }
    const room = this.#room(roomId);
    if (room.participants.has(participantId)) throw new ApiError("ALREADY_BOOTSTRAPPED");
    return this.#issueSession(room, roomId, participantId, generation);
  }

  #issueSession(
    room: RoomTokens,
    roomId: RoomId,
    participantId: ParticipantId,
    generation: number,
  ): IssuedSession {
    const now = this.#now();
    const participantToken = generateParticipantToken();
    const reconnectToken = generateReconnectToken();
    const participantExpiresAt = now + TOKEN_TTL_SECONDS.participant * 1000;
    const reconnectExpiresAt = now + TOKEN_TTL_SECONDS.reconnect * 1000;
    const participant = this.#makeToken(
      participantToken, "participant", roomId, participantExpiresAt, participantId, generation,
    );
    const reconnect = this.#makeToken(
      reconnectToken, "reconnect", roomId, reconnectExpiresAt, participantId, generation,
    );
    if (participant.hash === reconnect.hash) throw new Error("Credential collision");
    this.#store(room, participant);
    this.#store(room, reconnect);
    room.participants.set(participantId, {
      generation,
      participantHash: participant.hash,
      reconnectHash: reconnect.hash,
      disconnectedAt: null,
    });
    return {
      participantToken,
      reconnectToken,
      participantTokenExpiresAt: new Date(participantExpiresAt).toISOString(),
      reconnectTokenExpiresAt: new Date(reconnectExpiresAt).toISOString(),
      connectionGeneration: generation,
    };
  }

  verifyParticipant(
    roomId: RoomId, participantId: ParticipantId, generation: number, credential: unknown,
  ): void {
    const record = this.#lookup(credential, "participant", roomId);
    if (record.participantId !== participantId) throw new ApiError("INVALID_TOKEN");
    const current = this.#rooms.get(roomId)?.participants.get(participantId);
    if (!current || record.generation !== generation || current.generation !== generation ||
        current.participantHash !== record.hash) {
      throw new ApiError("TOKEN_REPLAYED");
    }
  }

  consumeParticipant(
    roomId: RoomId, participantId: ParticipantId, generation: number, credential: unknown,
  ): void {
    this.verifyParticipant(roomId, participantId, generation, credential);
    this.#byHash.get(this.#hash(credential as string))!.used = true;
  }

  markDisconnected(roomId: RoomId, participantId: ParticipantId, generation: number): void {
    const current = this.#rooms.get(roomId)?.participants.get(participantId);
    if (!current || current.generation !== generation) throw new ApiError("TOKEN_REPLAYED");
    if (current.disconnectedAt !== null) return;
    current.disconnectedAt = this.#now();
    this.#byHash.get(current.participantHash)!.used = true;
  }

  reconnect(roomId: RoomId, participantId: ParticipantId, credential: unknown): IssuedSession {
    const record = this.#lookup(credential, "reconnect", roomId);
    if (record.participantId !== participantId) throw new ApiError("INVALID_TOKEN");
    const room = this.#rooms.get(roomId);
    const current = room?.participants.get(participantId);
    if (!room || !current || current.reconnectHash !== record.hash ||
        current.generation !== record.generation) throw new ApiError("TOKEN_REPLAYED");
    if (current.disconnectedAt === null) throw new ApiError("TOKEN_REPLAYED");
    if (this.#now() - current.disconnectedAt >= this.#gracePeriodMs) {
      throw new ApiError("RECONNECT_EXPIRED");
    }
    if (!Number.isSafeInteger(current.generation + 1)) throw new RangeError("Generation overflow");
    // No await occurs between validation, invalidation and issuance.
    const rotated = this.#issueSession(room, roomId, participantId, current.generation + 1);
    room.participants.get(participantId)!.disconnectedAt = current.disconnectedAt;
    this.#byHash.get(current.participantHash)!.used = true;
    record.used = true;
    return rotated;
  }

  expireParticipantBootstrap(roomId: RoomId, participantId: ParticipantId, generation: number): void {
    const current = this.#rooms.get(roomId)?.participants.get(participantId);
    if (!current || current.generation !== generation) return;
    const token = this.#byHash.get(current.participantHash);
    if (token) token.used = true;
  }

  revokeParticipant(roomId: RoomId, participantId: ParticipantId): void {
    const room = this.#rooms.get(roomId);
    const current = room?.participants.get(participantId);
    if (!room || !current) return;
    this.#byHash.get(current.participantHash)!.used = true;
    this.#byHash.get(current.reconnectHash)!.used = true;
    room.participants.delete(participantId);
  }

  /** Call from closeRoom before removing the room state. Idempotent. */
  revokeRoom(roomId: RoomId): void {
    const room = this.#rooms.get(roomId);
    if (!room) return;
    for (const hash of room.hashes) this.#byHash.delete(hash);
    this.#rooms.delete(roomId);
  }
}
