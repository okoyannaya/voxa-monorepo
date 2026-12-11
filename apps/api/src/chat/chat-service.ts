import { generateMessageId, type CommandId, type ParticipantId } from "@voxa/contracts/ids";
import type { ChatMessage } from "@voxa/contracts/room";
import { ApiError } from "../errors/api-error.js";

const DEDUPE_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 100;
const MAX_SNAPSHOT_BYTES = 256 * 1024;

export interface ChatState {
  messages: ChatMessage[];
  truncated: boolean;
  dedupe: Map<string, { commandId: CommandId; expiresAt: number }>;
}

export class ChatService {
  constructor(private readonly now: () => number = Date.now) {}

  createState(): ChatState {
    return { messages: [], truncated: false, dedupe: new Map() };
  }

  validateText(value: unknown): string {
    if (typeof value !== "string") throw new ApiError("INVALID_REQUEST");
    const text = value.trim();
    if (!text || Array.from(text).length > 1000) throw new ApiError("INVALID_REQUEST");
    return text;
  }

  prior(state: ChatState, participantId: ParticipantId, clientMessageId: string): CommandId | null {
    const key = JSON.stringify([participantId, clientMessageId]);
    const entry = state.dedupe.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      state.dedupe.delete(key);
      return null;
    }
    return entry.commandId;
  }

  remember(state: ChatState, participantId: ParticipantId,
           clientMessageId: string, commandId: CommandId): void {
    for (const [key, entry] of state.dedupe) {
      if (entry.expiresAt <= this.now()) state.dedupe.delete(key);
    }
    state.dedupe.set(JSON.stringify([participantId, clientMessageId]),
      { commandId, expiresAt: this.now() + DEDUPE_MS });
  }

  append(state: ChatState, input: {
    clientMessageId: string;
    participantId: ParticipantId;
    displayNameSnapshot: string;
    text: string;
    roomRevision: number;
  }): ChatMessage {
    const message: ChatMessage = {
      ...input,
      text: this.validateText(input.text),
      messageId: generateMessageId(),
      createdAt: new Date(this.now()).toISOString(),
    };
    state.messages.push(message);
    while (state.messages.length > MAX_MESSAGES ||
        Buffer.byteLength(JSON.stringify({ messages: state.messages,
          truncated: state.truncated }), "utf8") > MAX_SNAPSHOT_BYTES) {
      state.messages.shift();
      state.truncated = true;
    }
    return message;
  }

  snapshot(state: ChatState): { messages: ChatMessage[]; truncated: boolean } {
    return { messages: state.messages.map((message) => ({ ...message })), truncated: state.truncated };
  }

  clear(state: ChatState): void {
    state.messages.length = 0;
    state.dedupe.clear();
    state.truncated = false;
  }
}
