import assert from "node:assert/strict";

const SECRET_KEY = /token|secret|credential|authorization|cookie|password|api[_-]?key/i;

export interface RedactionFixture {
  assertArtifactSafe(artifact: unknown): void;
}

/** Pass ephemeral canaries from a test; neither values nor artifact content enter assertion messages. */
export function createRedactionFixture(canaries: readonly string[] = []): RedactionFixture {
  if (canaries.some((value) => !value)) throw new RangeError("Redaction canaries must be non-empty");
  return {
    assertArtifactSafe(artifact: unknown): void {
      const seen = new WeakSet<object>();
      const inspect = (value: unknown): void => {
        if (typeof value === "string") {
          for (const canary of canaries) {
            assert.ok(!value.includes(canary), "Artifact contains a redaction canary");
          }
        } else if (value && typeof value === "object") {
          if (seen.has(value)) return;
          seen.add(value);
          for (const [key, nested] of Object.entries(value)) {
            assert.ok(!SECRET_KEY.test(key), "Artifact contains a secret-bearing field");
            inspect(nested);
          }
        }
      };
      inspect(artifact);
    },
  };
}
