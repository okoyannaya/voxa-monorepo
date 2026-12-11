import assert from "node:assert/strict";
import test from "node:test";
import { generateCommandId, generateParticipantId } from "@voxa/contracts/ids";
import { ChatService } from "./chat-service.js";

test("chat dedupe lasts 24 hours and retains literal HTML as plain text", () => {
  let now = 0;
  const service = new ChatService(() => now);
  const state = service.createState();
  const participantId = generateParticipantId();
  const commandId = generateCommandId();
  const text = '<script>alert("x")</script>';
  const message = service.append(state, {
    clientMessageId: "c1", participantId, displayNameSnapshot: "Guest", text, roomRevision: 1,
  });
  service.remember(state, participantId, "c1", commandId);
  assert.equal(message.text, text);
  assert.equal(service.snapshot(state).messages[0]?.text, text);
  assert.equal(service.prior(state, participantId, "c1"), commandId);
  now += 24 * 60 * 60 * 1000;
  assert.equal(service.prior(state, participantId, "c1"), null);
});

test("chat snapshot evicts oldest messages at both count and UTF-8 byte bounds", () => {
  const service = new ChatService(() => 0);
  const state = service.createState();
  const participantId = generateParticipantId();
  for (let i = 0; i < 101; i++) service.append(state, {
    clientMessageId: String(i), participantId, displayNameSnapshot: "Guest",
    text: "hello", roomRevision: i + 1,
  });
  assert.equal(state.messages.length, 100);
  assert.equal(state.messages[0]?.clientMessageId, "1");
  const large = service.createState();
  for (let i = 0; i < 100; i++) service.append(large, {
    clientMessageId: String(i), participantId, displayNameSnapshot: "Guest",
    text: "😀".repeat(1000), roomRevision: i + 1,
  });
  const snapshot = service.snapshot(large);
  assert.ok(snapshot.messages.length < 100);
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot), "utf8") <= 256 * 1024);
  assert.equal(snapshot.truncated, true);
});
