export const roomIdParamsSchema = {
  type: "object",
  required: ["roomId"],
  additionalProperties: false,
  properties: {
    roomId: {
      type: "string",
      pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    },
  },
} as const;

export const createRoomBodySchema = {
  type: "object",
  required: ["displayName", "maxParticipants"],
  additionalProperties: false,
  properties: {
    displayName: { type: "string" },
    maxParticipants: { type: "integer", enum: [2, 3, 4] },
  },
} as const;

export const joinRoomBodySchema = {
  type: "object",
  required: ["displayName", "inviteCredential"],
  additionalProperties: false,
  properties: {
    displayName: { type: "string" },
    inviteCredential: { type: "string" },
  },
} as const;

export const reconnectRoomBodySchema = {
  type: "object",
  required: ["participantId", "reconnectToken"],
  additionalProperties: false,
  properties: {
    participantId: roomIdParamsSchema.properties.roomId,
    reconnectToken: { type: "string" },
  },
} as const;

const timestampSchema = { type: "string" } as const;
const credentialSchema = { type: "string" } as const;

export const admissionResponseSchema = {
  type: "object",
  required: ["participantId", "participantToken", "reconnectToken", "role", "expiresAt", "reconnectExpiresAt", "reservationExpiresAt"],
  additionalProperties: false,
  properties: {
    participantId: { type: "string" },
    participantToken: credentialSchema,
    reconnectToken: credentialSchema,
    role: { type: "string", enum: ["host", "participant"] },
    expiresAt: timestampSchema,
    reconnectExpiresAt: timestampSchema,
    reservationExpiresAt: timestampSchema,
    connectionGeneration: { type: "integer", minimum: 0 },
  },
} as const;

export const createRoomResponseSchema = {
  ...admissionResponseSchema,
  required: ["roomId", "joinUrl", ...admissionResponseSchema.required],
  properties: {
    roomId: { type: "string" },
    joinUrl: { type: "string" },
    ...admissionResponseSchema.properties,
  },
} as const;

export const statusResponseSchema = {
  type: "object",
  required: ["roomId", "status", "capacity"],
  additionalProperties: false,
  properties: {
    roomId: { type: "string" },
    status: { type: "string", enum: ["active", "ending", "ended"] },
    capacity: {
      type: "object",
      required: ["maxParticipants", "occupied", "available"],
      additionalProperties: false,
      properties: {
        maxParticipants: { type: "integer", enum: [2, 3, 4] },
        occupied: { type: "integer", minimum: 0 },
        available: { type: "integer", minimum: 0 },
      },
    },
  },
} as const;

export const healthResponseSchema = {
  type: "object",
  required: ["status", "service", "version", "uptimeSeconds", "activeRooms", "activeParticipants"],
  additionalProperties: false,
  properties: {
    status: { type: "string", const: "ok" },
    service: { type: "string", const: "signaling" },
    version: { type: "string" },
    uptimeSeconds: { type: "integer", minimum: 0 },
    activeRooms: { type: "integer", minimum: 0 },
    activeParticipants: { type: "integer", minimum: 0 },
  },
} as const;

export const readyResponseSchema = {
  type: "object",
  required: ["status", "service"],
  additionalProperties: false,
  properties: {
    status: { type: "string", const: "ready" },
    service: { type: "string", const: "signaling" },
  },
} as const;
