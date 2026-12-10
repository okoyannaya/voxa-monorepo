import {
  DEFAULT_RATE_LIMIT_CONFIG,
  type ApiConfig,
  type LogLevel,
  type NodeEnvironment,
  type RateLimitConfig,
  type RateLimitRule,
  type SafeConfigSummary,
  type TurnProvider,
} from "./types.js";

const FIXED_SECONDS = {
  roomTokenTtl: 300,
  reconnectTokenTtl: 1800,
  turnCredentialTtl: 86400,
} as const;

const FIXED_MILLISECONDS = {
  reconnectGracePeriod: 60000,
  bootstrapReservationTtl: 30000,
} as const;

const REQUIRED_RATE_LIMIT_DIMENSIONS = [
  "create",
  "join",
  "chat",
  "reaction",
  "screenClaim",
  "reconnect",
  "hostTransfer",
] as const;

export class ConfigurationError extends Error {
  public readonly name = "ConfigurationError";

  public constructor(message: string) {
    super(message);
  }
}

function fail(variable: string, detail: string): never {
  throw new ConfigurationError(`Invalid configuration ${variable}: ${detail}`);
}

function requiredString(env: NodeJS.ProcessEnv, variable: string): string {
  const value = env[variable]?.trim();
  if (!value) {
    fail(variable, "value is required");
  }
  return value;
}

function integer(
  env: NodeJS.ProcessEnv,
  variable: string,
  defaultValue: number | undefined,
  min: number,
  max?: number,
): number {
  const raw = env[variable] ?? (defaultValue === undefined ? undefined : String(defaultValue));
  if (raw === undefined || !/^\d+$/.test(raw.trim())) {
    fail(variable, "expected an integer");
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
    fail(variable, `expected an integer in ${min}..${max ?? "∞"}`);
  }
  return value;
}

function durationSeconds(
  env: NodeJS.ProcessEnv,
  variable: string,
  defaultValue: number,
): number {
  const raw = env[variable]?.trim() ?? `${defaultValue}s`;
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(raw);
  if (!match) {
    fail(variable, "expected a duration such as 300s or 86400s");
  }

  const value = Number(match[1]);
  const unit = match[2] as "ms" | "s" | "m" | "h" | "d";
  const multipliers: Record<"ms" | "s" | "m" | "h" | "d", number> = {
    ms: 1 / 1000,
    s: 1,
    m: 60,
    h: 60 * 60,
    d: 24 * 60 * 60,
  };
  const multiplier = multipliers[unit];
  const seconds = value * multiplier;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    fail(variable, "duration must resolve to a positive whole number of seconds");
  }
  return seconds;
}

function fixedDurationSeconds(
  env: NodeJS.ProcessEnv,
  variable: string,
  expectedSeconds: number,
): number {
  const value = durationSeconds(env, variable, expectedSeconds);
  if (value !== expectedSeconds) {
    fail(variable, `must remain ${expectedSeconds}s`);
  }
  return value;
}

function fixedMilliseconds(
  env: NodeJS.ProcessEnv,
  variable: string,
  expectedMilliseconds: number,
): number {
  const value = integer(env, variable, expectedMilliseconds, 1);
  if (value !== expectedMilliseconds) {
    fail(variable, `must remain ${expectedMilliseconds}`);
  }
  return value;
}

function nodeEnvironment(env: NodeJS.ProcessEnv): NodeEnvironment {
  const value = env.NODE_ENV?.trim() || "production";
  if (value !== "development" && value !== "test" && value !== "production") {
    fail("NODE_ENV", "expected development, test or production");
  }
  return value;
}

function logLevel(env: NodeJS.ProcessEnv): LogLevel {
  const value = env.LOG_LEVEL?.trim() || "info";
  const allowed: LogLevel[] = ["fatal", "error", "warn", "info", "debug", "trace"];
  if (!allowed.includes(value as LogLevel)) {
    fail("LOG_LEVEL", `expected one of ${allowed.join(", ")}`);
  }
  return value as LogLevel;
}

function turnProvider(env: NodeJS.ProcessEnv): TurnProvider {
  const value = env.TURN_PROVIDER?.trim() || "cloudflare";
  if (value !== "cloudflare") {
    fail("TURN_PROVIDER", "expected cloudflare");
  }
  return value;
}

function url(env: NodeJS.ProcessEnv, variable: string, environment: NodeEnvironment): string {
  const value = requiredString(env, variable);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail(variable, "expected an absolute URL");
  }

  const localDevelopment =
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
    parsed.protocol === "http:";
  if (parsed.protocol !== "https:" && !(environment !== "production" && localDevelopment)) {
    fail(variable, "expected an HTTPS URL outside local development");
  }
  if (parsed.username || parsed.password) {
    fail(variable, "must not contain URL credentials");
  }
  return value;
}

function rateLimitConfig(env: NodeJS.ProcessEnv): RateLimitConfig {
  const raw = env.RATE_LIMIT_CONFIG?.trim();
  if (!raw) {
    return structuredClone(DEFAULT_RATE_LIMIT_CONFIG);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("RATE_LIMIT_CONFIG", "expected valid JSON");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("RATE_LIMIT_CONFIG", "expected an object of token-bucket dimensions");
  }

  const config = parsed as Record<string, unknown>;
  for (const dimension of REQUIRED_RATE_LIMIT_DIMENSIONS) {
    const rule = config[dimension];
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
      fail("RATE_LIMIT_CONFIG", `${dimension} must be an object`);
    }
    const candidate = rule as Record<string, unknown>;
    const capacity = candidate.capacity;
    const refillPerSecond = candidate.refillPerSecond;
    const key = candidate.key;
    if (
      typeof capacity !== "number" ||
      !Number.isSafeInteger(capacity) ||
      capacity <= 0 ||
      typeof refillPerSecond !== "number" ||
      !Number.isFinite(refillPerSecond) ||
      refillPerSecond <= 0 ||
      typeof key !== "string" ||
      key.trim() === ""
    ) {
      fail("RATE_LIMIT_CONFIG", `${dimension} has invalid capacity, refillPerSecond or key`);
    }
  }

  return config as RateLimitConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const environment = nodeEnvironment(env);
  const roomTokenTtlSeconds = fixedDurationSeconds(
    env,
    "ROOM_TOKEN_TTL",
    FIXED_SECONDS.roomTokenTtl,
  );
  const reconnectTokenTtlSeconds = fixedDurationSeconds(
    env,
    "RECONNECT_TOKEN_TTL",
    FIXED_SECONDS.reconnectTokenTtl,
  );
  const turnCredentialTtlSeconds = fixedDurationSeconds(
    env,
    "TURN_CREDENTIAL_TTL",
    FIXED_SECONDS.turnCredentialTtl,
  );

  return {
    nodeEnv: environment,
    port: integer(env, "PORT", undefined, 1, 65535),
    appOrigin: url(env, "APP_ORIGIN", environment),
    publicAppUrl: url(env, "PUBLIC_APP_URL", environment),
    cfRealtimeSfuAppId: requiredString(env, "CF_REALTIME_SFU_APP_ID"),
    cfRealtimeSfuAppSecret: requiredString(env, "CF_REALTIME_SFU_APP_SECRET"),
    turnProvider: turnProvider(env),
    turnKeyId: requiredString(env, "TURN_KEY_ID"),
    turnKeyApiToken: requiredString(env, "TURN_KEY_API_TOKEN"),
    roomTokenTtlSeconds,
    reconnectTokenTtlSeconds,
    reconnectGracePeriodMs: fixedMilliseconds(
      env,
      "RECONNECT_GRACE_PERIOD_MS",
      FIXED_MILLISECONDS.reconnectGracePeriod,
    ),
    bootstrapReservationTtlMs: fixedMilliseconds(
      env,
      "BOOTSTRAP_RESERVATION_TTL_MS",
      FIXED_MILLISECONDS.bootstrapReservationTtl,
    ),
    turnCredentialTtlSeconds,
    maxRoomParticipants: integer(env, "MAX_ROOM_PARTICIPANTS", 4, 2, 4),
    maxActiveRooms: integer(env, "MAX_ACTIVE_ROOMS", 2, 1),
    maxRoomDurationMs: integer(env, "MAX_ROOM_DURATION_MS", 7200000, 1),
    maxMessageLength: integer(env, "MAX_MESSAGE_LENGTH", 1000, 1),
    rateLimitConfig: rateLimitConfig(env),
    logLevel: logLevel(env),
  };
}

export function redactConfig(config: ApiConfig): SafeConfigSummary {
  return {
    nodeEnv: config.nodeEnv,
    port: config.port,
    appOrigin: config.appOrigin,
    publicAppUrl: config.publicAppUrl,
    cfRealtimeSfuAppId: config.cfRealtimeSfuAppId,
    hasCfRealtimeSfuAppSecret: config.cfRealtimeSfuAppSecret.length > 0,
    hasTurnKeyId: config.turnKeyId.length > 0,
    hasTurnKeyApiToken: config.turnKeyApiToken.length > 0,
    roomTokenTtlSeconds: config.roomTokenTtlSeconds,
    reconnectTokenTtlSeconds: config.reconnectTokenTtlSeconds,
    reconnectGracePeriodMs: config.reconnectGracePeriodMs,
    bootstrapReservationTtlMs: config.bootstrapReservationTtlMs,
    turnCredentialTtlSeconds: config.turnCredentialTtlSeconds,
    maxRoomParticipants: config.maxRoomParticipants,
    maxActiveRooms: config.maxActiveRooms,
    maxRoomDurationMs: config.maxRoomDurationMs,
    maxMessageLength: config.maxMessageLength,
    rateLimitDimensions: Object.keys(config.rateLimitConfig),
    logLevel: config.logLevel,
  };
}
