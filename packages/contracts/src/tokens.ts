import { randomBytes } from "./ids.js";

export type Credential = string & { readonly __credential: unique symbol };
export type InviteCredential = Credential & {
  readonly __inviteCredential: unique symbol;
};
export type ParticipantToken = Credential & {
  readonly __participantToken: unique symbol;
};
export type ReconnectToken = Credential & {
  readonly __reconnectToken: unique symbol;
};
export type TokenHash = string & { readonly __tokenHash: unique symbol };

export const CREDENTIAL_BYTES = 32;
export const CREDENTIAL_LENGTH = 43;

export const TOKEN_TTL_SECONDS = {
  invite: 24 * 60 * 60,
  participant: 5 * 60,
  reconnect: 30 * 60,
} as const;

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return globalThis.btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function generateCredential(): Credential {
  return encodeBase64Url(randomBytes(CREDENTIAL_BYTES)) as Credential;
}

export const generateInviteCredential = (): InviteCredential =>
  generateCredential() as InviteCredential;
export const generateParticipantToken = (): ParticipantToken =>
  generateCredential() as ParticipantToken;
export const generateReconnectToken = (): ReconnectToken =>
  generateCredential() as ReconnectToken;

export function isBase64UrlCredential(value: string): value is Credential {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}
