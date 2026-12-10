import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { isUuidV4, type ParticipantId, type RoomId } from "@voxa/contracts/ids";
import type { MediaBootstrapPayload } from "@voxa/contracts/events";
import { WebSocketServer, type WebSocket } from "ws";
import type { RoomStore } from "../rooms/store.js";
import type { TokenStore } from "../tokens/store.js";
import { BootstrapGate } from "./bootstrap-gate.js";
import { ConnectionManager, type SocketIdentity } from "./connection-manager.js";
import { EventPublisher } from "./event-publisher.js";
import { CommandDispatcher } from "./command-dispatcher.js";
import { SnapshotService } from "../rooms/snapshot-service.js";
import { HeartbeatService } from "../rooms/heartbeat-service.js";
import { RoomCloseService, type ProviderCleanup } from "../rooms/room-close-service.js";

export interface SocketServerOptions {
  appOrigin: string;
  rooms: RoomStore;
  tokens: TokenStore;
  getMediaBootstrap?: (identity: SocketIdentity) => Promise<MediaBootstrapPayload>;
  providerCleanup?: ProviderCleanup;
  now?: () => number;
  heartbeatTimeoutMs?: number;
}

function rejectUpgrade(socket: Duplex, status: 400 | 401 | 403 | 404): void {
  const reason = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found" }[status];
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function requestToken(request: IncomingMessage): string | null {
  const authorization = request.headers.authorization;
  const bearer = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  const protocols = request.headers["sec-websocket-protocol"]?.split(",").map((part) => part.trim()) ?? [];
  const protocolToken = protocols.find((protocol) => protocol.startsWith("voxa-token."))?.slice("voxa-token.".length);
  if (authorization && !bearer) return null;
  if (protocolToken && !/^[A-Za-z0-9_-]{43}$/.test(protocolToken)) return null;
  if (bearer && protocolToken && bearer !== protocolToken) return null;
  if (protocolToken && !protocols.includes("voxa-bootstrap")) return null;
  return bearer ?? protocolToken ?? null;
}

function requestIdentity(url: URL): SocketIdentity | null {
  const roomId = url.searchParams.get("roomId");
  const participantId = url.searchParams.get("participantId");
  const generationText = url.searchParams.get("generation");
  if (!roomId || !participantId || !generationText || !isUuidV4(roomId) || !isUuidV4(participantId) ||
      !/^(0|[1-9]\d*)$/.test(generationText)) return null;
  const generation = Number(generationText);
  if (!Number.isSafeInteger(generation)) return null;
  return { roomId: roomId as RoomId, participantId: participantId as ParticipantId, generation };
}

function validOrigin(request: IncomingMessage, appOrigin: string): boolean {
  const origin = request.headers.origin;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return origin === parsed.origin && parsed.origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

export function attachSocketServer(server: HttpServer, options: SocketServerOptions): WebSocketServer {
  const connections = new ConnectionManager();
  const publisher = new EventPublisher(connections, new SnapshotService(options.rooms));
  const heartbeat = new HeartbeatService(
    options.rooms, connections, options.now, options.heartbeatTimeoutMs,
  );
  new RoomCloseService(options.rooms, connections, publisher, heartbeat, options.providerCleanup);
  const dispatcher = new CommandDispatcher(options.rooms, connections, publisher, heartbeat);
  const gate = new BootstrapGate({
    rooms: options.rooms,
    connections,
    publisher,
    heartbeat,
    getMediaBootstrap: options.getMediaBootstrap,
    onCommand: (socket, command, identity) => dispatcher.handle(socket, command, identity),
  });
  const wsServer = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) => protocols.has("voxa-bootstrap") ? "voxa-bootstrap" : false,
  });

  server.on("upgrade", (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400);
      return;
    }
    if (url.pathname !== "/ws") {
      rejectUpgrade(socket, 404);
      return;
    }
    if (!validOrigin(request, options.appOrigin)) {
      rejectUpgrade(socket, 403);
      return;
    }
    const identity = requestIdentity(url);
    if (!identity) {
      rejectUpgrade(socket, 400);
      return;
    }
    if (!options.rooms.isActive(identity.roomId)) {
      rejectUpgrade(socket, 404);
      return;
    }
    const token = requestToken(request);
    if (!token) {
      rejectUpgrade(socket, 401);
      return;
    }
    try {
      options.tokens.verifyParticipant(identity.roomId, identity.participantId, identity.generation, token);
    } catch {
      rejectUpgrade(socket, 401);
      return;
    }
    try {
      wsServer.handleUpgrade(request, socket, head, (client) => {
        connections.add(client, identity, token);
        wsServer.emit("connection", client, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wsServer.on("connection", (client: WebSocket) => {
    client.on("error", () => { client.close(1008, "Invalid WebSocket frame"); });
    client.on("message", (data) => {
      connections.enqueue(client, () => gate.handle(client, data));
    });
    client.on("close", () => {
      heartbeat.stop(client);
      void connections.close(client, options.rooms);
    });
  });
  return wsServer;
}
