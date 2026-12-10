import type { ErrorCode } from "@voxa/contracts/errors";

/** Public failure category. Internal diagnostics must not be passed to clients. */
export class ApiError extends Error {
  override readonly name = "ApiError";

  constructor(
    readonly code: ErrorCode,
    readonly retryAfterMs?: number,
  ) {
    super(code);
  }
}
