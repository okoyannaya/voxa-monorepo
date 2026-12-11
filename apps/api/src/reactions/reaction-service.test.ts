import assert from "node:assert/strict";
import test from "node:test";
import { generateParticipantId } from "@voxa/contracts/ids";
import { ApiError } from "../errors/api-error.js";
import { reactionPayload } from "./reaction-service.js";

test("reactions accept only contract values and carry no persistent state", () => {
  const participantId = generateParticipantId();
  assert.deepEqual(reactionPayload(participantId, "heart"), { participantId, reaction: "heart" });
  assert.throws(() => reactionPayload(participantId, "<img onerror=alert(1)>"),
    (error: unknown) => error instanceof ApiError && error.code === "INVALID_REQUEST");
});
