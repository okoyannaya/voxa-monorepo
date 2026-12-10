export type NodeEnvironment = "development" | "test" | "production";
export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace";
export type TurnProvider = "cloudflare";

export interface RateLimitRule {
  capacity: number;
  refillPerSecond: number;
  key: string;
}

export type RateLimitConfig = Record<string, RateLimitRule>;

export const DEFAULT_RATE_LIMIT_CONFIG = {
  create: { capacity: 5, refillPerSecond: 5 / 600, key: "sourceIp" },
  join: {
    capacity: 3,
    refillPerSecond: 3 / 60,
    key: "roomId+sourceIp+inviteCredentialHash",
  },
  chat: { capacity: 10, refillPerSecond: 0.5, key: "roomId+participantId" },
  reaction: {
    capacity: 20,
    refillPerSecond: 2,
    key: "roomId+participantId",
  },
  screenClaim: {
    capacity: 3,
    refillPerSecond: 3 / 60,
    key: "roomId+participantId",
  },
  reconnect: {
    capacity: 6,
    refillPerSecond: 6 / 90,
    key: "roomId+participantId",
  },
  hostTransfer: {
    capacity: 3,
    refillPerSecond: 3 / 60,
    key: "roomId+participantId",
  },
} as const satisfies RateLimitConfig;

export interface ApiConfig {
  nodeEnv: NodeEnvironment;
  port: number;
  appOrigin: string;
  publicAppUrl: string;
  cfRealtimeSfuAppId: string;
  cfRealtimeSfuAppSecret: string;
  turnProvider: TurnProvider;
  turnKeyId: string;
  turnKeyApiToken: string;
  roomTokenTtlSeconds: number;
  reconnectTokenTtlSeconds: number;
  reconnectGracePeriodMs: number;
  bootstrapReservationTtlMs: number;
  turnCredentialTtlSeconds: number;
  maxRoomParticipants: number;
  maxActiveRooms: number;
  maxRoomDurationMs: number;
  maxMessageLength: number;
  rateLimitConfig: RateLimitConfig;
  logLevel: LogLevel;
}

export interface SafeConfigSummary {
  nodeEnv: NodeEnvironment;
  port: number;
  appOrigin: string;
  publicAppUrl: string;
  cfRealtimeSfuAppId: string;
  hasCfRealtimeSfuAppSecret: boolean;
  hasTurnKeyId: boolean;
  hasTurnKeyApiToken: boolean;
  roomTokenTtlSeconds: number;
  reconnectTokenTtlSeconds: number;
  reconnectGracePeriodMs: number;
  bootstrapReservationTtlMs: number;
  turnCredentialTtlSeconds: number;
  maxRoomParticipants: number;
  maxActiveRooms: number;
  maxRoomDurationMs: number;
  maxMessageLength: number;
  rateLimitDimensions: string[];
  logLevel: LogLevel;
}
