export type UUIDv4 = string & { readonly __uuidV4: unique symbol };

export type RoomId = UUIDv4 & { readonly __roomId: unique symbol };
export type ParticipantId = UUIDv4 & {
  readonly __participantId: unique symbol;
};
export type MessageId = UUIDv4 & { readonly __messageId: unique symbol };
export type EventId = UUIDv4 & { readonly __eventId: unique symbol };
export type CommandId = UUIDv4 & { readonly __commandId: unique symbol };
export type ReservationId = UUIDv4 & {
  readonly __reservationId: unique symbol;
};
export type ClaimId = UUIDv4 & { readonly __claimId: unique symbol };

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(value: string): value is UUIDv4 {
  return UUID_V4_PATTERN.test(value);
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError("Random byte length must be a positive integer");
  }

  const cryptoApi = globalThis.crypto;
  if (!cryptoApi) {
    throw new Error("Web Crypto API is required to generate credentials");
  }

  const bytes = new Uint8Array(length);
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

export function generateUuidV4(): UUIDv4 {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID() as UUIDv4;
  }

  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
    12,
    16,
  )}-${hex.slice(16, 20)}-${hex.slice(20)}` as UUIDv4;
}

export const generateRoomId = (): RoomId => generateUuidV4() as RoomId;
export const generateParticipantId = (): ParticipantId =>
  generateUuidV4() as ParticipantId;
export const generateMessageId = (): MessageId =>
  generateUuidV4() as MessageId;
export const generateEventId = (): EventId => generateUuidV4() as EventId;
export const generateCommandId = (): CommandId =>
  generateUuidV4() as CommandId;
export const generateReservationId = (): ReservationId =>
  generateUuidV4() as ReservationId;
export const generateClaimId = (): ClaimId => generateUuidV4() as ClaimId;
