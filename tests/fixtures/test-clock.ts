export const TEST_INTERVALS = Object.freeze({
  screenLeaseMs: 15_000,
  reservationMs: 30_000,
  reconnectGraceMs: 60_000,
  roomDurationMs: 7_200_000,
});

const DEFAULT_START = "2026-01-01T00:00:00.000Z";

function timestamp(value: number | string): number {
  const parsed = typeof value === "string" ? Date.parse(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new RangeError("Clock time must be a non-negative millisecond timestamp");
  }
  return parsed;
}

/** An instance-local clock. Pass `now` to stores; no global timer or Date patching. */
export class TestClock {
  #time: number;

  constructor(start: number | string = DEFAULT_START) {
    this.#time = timestamp(start);
  }

  readonly now = (): number => this.#time;

  iso(): string {
    return new Date(this.#time).toISOString();
  }

  deadlineAfter(milliseconds: number): number {
    if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) {
      throw new RangeError("Duration must be a non-negative safe integer");
    }
    return timestamp(this.#time + milliseconds);
  }

  isDue(deadline: number | string): boolean {
    return this.#time >= timestamp(deadline);
  }

  advanceBy(milliseconds: number): number {
    this.#time = this.deadlineAfter(milliseconds);
    return this.#time;
  }

  advanceTo(target: number | string): number {
    const next = timestamp(target);
    if (next < this.#time) throw new RangeError("Test clock cannot move backwards");
    this.#time = next;
    return next;
  }
}
