# Общие контракты проекта

> Status: resolved by EGM. Sections marked as canonical below supersede earlier generic examples.

Этот документ является контрактом между frontend, backend, Cloudflare SFU и эксплуатационной частью.

## 1. Термины

- **Room** — временная конференционная комната.
- **Participant** — участник комнаты.
- **Host** — текущий владелец административных прав.
- **Signaling** — служебный обмен состоянием, командами и метаданными через backend.
- **SFU** — внешний медиасервис Cloudflare Realtime SFU.
- **Track** — медиатрек камеры, микрофона или экрана.
- **Screen-share lock** — право единственного участника демонстрировать экран.
- **Grace period** — интервал, в течение которого временно отключённый участник считается способным восстановиться.
- **Reconnect token** — временный токен для восстановления участника.

## 2. Идентификаторы

- `roomId` — непредсказуемый публичный идентификатор комнаты.
- `participantId` — идентификатор участника внутри комнаты.
- `messageId` — идентификатор сообщения чата.
- `eventId` — идентификатор realtime-события.
- `trackId` — идентификатор публикации SFU.

Идентификаторы не должны быть последовательными числовыми значениями.

## 3. Состояния комнаты

```text
active  -> ending -> ended
active  -> ended
```

- `active` — вход разрешён при свободном месте;
- `ending` — выполняется отключение участников и завершение SFU-сессии;
- `ended` — вход запрещён, ссылка не восстанавливает комнату.

## 4. Состояния участника

- `joining`;
- `connected`;
- `temporarily_disconnected`;
- `left`.

Участник в `temporarily_disconnected` занимает место до окончания grace period.

## 4.1. Reconnect policy (OD-03)

- backend принимает `room:reconnect` только в течение 60 секунд после потери соединения;
- `RECONNECT_GRACE_PERIOD_MS=60000` является эффективным окном восстановления;
- `reconnectToken` имеет TTL 30 минут только как криптографический верхний срок действия;
- истечение 60 секунд делает reconnect терминальным, даже если token ещё не истёк;
- после 60 секунд участник считается окончательно вышедшим для occupancy и host transitions;
- после окончания окна сервер возвращает `RECONNECT_EXPIRED`;
- 90-секундный client retry deadline не расширяет серверное окно;
- успешный reconnect до истечения 60 секунд атомарно ротирует token и connection generation.

## 5. Состояния медиатреков

- `unpublished`;
- `publishing`;
- `published`;
- `muted`;
- `unpublished_after_stop`;
- `failed`.

Камера, микрофон и screen share независимы.

## 6. Комната в памяти

```text
Room {
  roomId: string
  roomSecretHash: string
  status: active | ending | ended
  maxParticipants: 2 | 3 | 4
  hostParticipantId: string
  screenShareLease: ScreenShareLease | null
  createdAt: ISODate
  lastActivityAt: ISODate
  roomRevision: number
  eventSequence: number
  participants: Map<participantId, Participant>
  chatMessages: ChatMessage[]
}
```

## 7. Участник в памяти

```text
Participant {
  participantId: string
  displayName: string
  role: host | participant
  state: joining | connected | temporarily_disconnected | left
  joinedAt: ISODate
  lastHeartbeatAt: ISODate
  connectionGeneration: number
  reconnectTokenHash: string
  publishedTracks: TrackState[]
}
```

## 8. Track state

```text
TrackState {
  publicationId: string
  providerSessionId: string
  trackName: microphone | camera | screen | screen_audio
  source: microphone | camera | screen | screen_audio
  enabled: boolean
  state: unpublished | publishing | published | muted | failed
  generation: number
}

ScreenShareLease {
  claimId: string
  generation: number
  participantId: string
  connectionGeneration: number
  state: idle | reserved | active | releasing
  reservationExpiresAt: ISODate
  publicationAckDeadline: ISODate
}
```

## 9. HTTP API contract

### `POST /api/rooms`

Request:

```json
{
  "displayName": "Anna",
  "maxParticipants": 4
}
```

Response:

```json
{
  "roomId": "opaque-room-id",
  "joinUrl": "https://app.example/room/opaque-room-id?invite=opaque-invite-credential",
  "participantId": "opaque-participant-id",
  "participantToken": "short-lived-token",
  "reconnectToken": "short-lived-reconnect-token",
  "role": "host",
  "expiresAt": "2026-12-08T12:00:00Z",
  "reconnectExpiresAt": "2026-12-08T12:30:00Z"
}
```

### `POST /api/rooms/:roomId/join`

Request:

```json
{
  "displayName": "Ivan",
  "inviteCredential": "opaque-invite-credential"
}
```

Response содержит только bootstrap/session tokens, `participantId`, роль `participant` и сроки действия. Snapshot и `iceServers`/Cloudflare SFU session data не выдаются через HTTP; после успешного WSS `room:join` или `room:reconnect` backend отправляет `room:snapshot` и отдельное событие `media:bootstrap`.

### `POST /api/rooms/:roomId/reconnect`

Request содержит `participantId` и `reconnectToken`.

Успешный ответ возвращает только ротированные bootstrap/session tokens и сроки действия. Snapshot и `media:bootstrap` отправляются после успешного WSS `room:reconnect`.

### `GET /api/rooms/:roomId`

Возвращает только публичный статус комнаты: активна ли она и доступно ли место. Список участников, tokens и внутреннее состояние не возвращаются.

После удаления комнаты и завершения cleanup tombstone не сохраняется. Старый invite и случайный/неизвестный `roomId` получают один и тот же `ROOM_NOT_FOUND`. `ROOM_ENDED` используется только для уже подключённых клиентов через `room:ended` и для короткого окна, пока объект комнаты ещё находится в состоянии `ending`; он не доказывает, что комната существовала после её удаления.

### `GET /api/health`

Возвращает состояние процесса без секретов и пользовательских данных.

### `GET /api/ready`

Возвращает, готов ли backend принимать bootstrap-запросы.

Операции `end`, `host-transfer`, `screen-share:claim` и `screen-share:release` не имеют HTTP mutation endpoints в MVP. Они выполняются только через WebSocket command service после bootstrap.

## 10. WebSocket bootstrap и команды

### Первое сообщение после HTTP bootstrap

Первое сообщение в каждом новом WebSocket-соединении — явная bootstrap-команда:

- `room:join` — первичное подключение;
- `room:reconnect` — восстановление ранее зарегистрированного участника.

До успешной обработки этой команды сервер не принимает обычные mutation-команды комнаты.

Пример:

```json
{
  "eventId": "opaque-event-id",
  "type": "room:join",
  "payload": {
    "bootstrapToken": "short-lived-token",
    "roomId": "opaque-room-id",
    "participantId": "opaque-participant-id"
  }
}
```

После валидации сервер привязывает socket к комнате, переводит участника в нужное состояние и отправляет `room:snapshot`.

HTTP `create`, `join` и `reconnect` только подготавливают bootstrap context. Если WebSocket не подключился за reservation TTL, временная регистрация очищается и место освобождается.

Если первым пришло другое событие, сервер возвращает `BOOTSTRAP_REQUIRED` и не меняет состояние комнаты.

После успешного bootstrap повторные `room:join` и `room:reconnect` в том же socket отклоняются как `ALREADY_BOOTSTRAPPED`.

### Обычные команды после bootstrap

```text
room:leave
room:heartbeat
host:transfer-request
room:end-request
screen-share:claim
screen-share:release
chat:send
reaction:send
media:state
```

## 11. WebSocket: backend → клиент

```text
room:snapshot
participant:joined
participant:left
participant:updated
host:changed
room:ended
screen-share:started
screen-share:rejected
screen-share:stopped
chat:message
reaction:received
reconnect:accepted
reconnect:expired
error
```

Каждое событие содержит:

```json
{
  "eventId": "opaque-event-id",
  "type": "participant:joined",
  "roomId": "opaque-room-id",
  "createdAt": "2026-12-08T12:00:00Z",
  "payload": {}
}
```

## 12. Общие коды ошибок

- `ROOM_NOT_FOUND`;
- `ROOM_ENDED`;
- `ROOM_FULL`;
- `INVALID_TOKEN`;
- `TOKEN_EXPIRED`;
- `BOOTSTRAP_REQUIRED`;
- `ALREADY_BOOTSTRAPPED`;
- `PARTICIPANT_NOT_FOUND`;
- `NOT_HOST`;
- `TARGET_NOT_CONNECTED`;
- `SCREEN_SHARE_BUSY`;
- `MESSAGE_TOO_LONG`;
- `RATE_LIMITED`;
- `SFU_UNAVAILABLE`;
- `RECONNECT_EXPIRED`;
- `INTERNAL_ERROR`.

## 13. Идемпотентность

- повторное `room:end-request` не должно создавать вторую ошибку;
- повторный `screen-share:release` должен быть безопасным;
- повторная доставка `chat:send` с тем же client message id не должна создавать дубль;
- `host:transfer-request` должен проверять актуальность текущего host;
- после `room:ended` любые команды комнаты отклоняются.

## 14. Общие правила времени

- все timestamps передаются в UTC ISO 8601;
- длительности задаются переменными окружения;
- grace period не зашивается в frontend;
- token TTL и reconnect TTL задаются backend-конфигурацией.

## Финальная синхронизация с docs/design_draft.md

Этот раздел является итоговым shared contract и имеет приоритет над последующими generic examples в этом файле.

- HTTP только create, public coarse status, join, reconnect, health и ready; HTTP mutation endpoints отсутствуют.
- Create/join/reconnect создают provisional reservation TTL 30 секунд; первый WSS `room:join`/`room:reconnect` завершает reservation и переводит socket в `connected`.
- Первое WSS message — `room:join` или `room:reconnect`; до bootstrap `BOOTSTRAP_REQUIRED`, повторный bootstrap `ALREADY_BOOTSTRAPPED`.
- Reconnect принимается только 60 секунд; `RECONNECT_TOKEN_TTL=1800s` не расширяет server window; `grace_expired` participant-level only.
- После cleanup tombstone нет, старый и неизвестный room ID получают `ROOM_NOT_FOUND`.
- IDs — UUIDv4; credentials — 32-byte random base64url; display name — 1–64 Unicode chars after trim.
- Join key: `roomId + source IP + inviteCredential hash`; host transfer: 3/60s per `roomId + participantId`.
- Nested error `{ error: { code, message, retryAfterMs? } }` и conventional HTTP status mapping обязательны.
- После bootstrap одно `media:bootstrap` event содержит `iceServers`, `appId` и publish/receive SFU session data; App Secret/TURN API token backend-only.

## 15. Canonical contract v1

### Admission and credentials

Invite URL is `https://<APP_ORIGIN>/room/<roomId>?invite=<inviteCredential>`. The join request is `{ "displayName": "Ivan", "inviteCredential": "opaque" }`. The invite is a 32-byte bearer valid for 24 hours and reusable for new participants while the room is active; participant capacity is enforced atomically by the backend. `joining`, `connected` and `temporarily_disconnected` participants all occupy a slot until leave or the 60-second grace period expires.

`participantToken` is valid for 5 minutes and bound to `roomId`, `participantId` and `connectionGeneration`. `reconnectToken` has a 30-minute cryptographic upper TTL, but the server accepts `room:reconnect` only during the 60-second grace period after disconnect; it is stored hashed and rotates on every successful reconnect. `INVITE_INVALID`, `INVITE_EXPIRED`, `TOKEN_REPLAYED`, `TOKEN_CROSS_ROOM`, `TOKEN_EXPIRED`, `RECONNECT_EXPIRED`, `ROOM_FULL` and `ROOM_ENDED` are normative error codes. `POST /join` is one transaction: validate, reserve capacity, create participant and token hashes, then commit; a failed request never consumes capacity.

### Canonical entities

```ts
type Participant = {
  participantId: string; displayName: string;
  role: 'host' | 'participant';
  state: 'joining' | 'connected' | 'temporarily_disconnected' | 'left';
  joinedAt: string; connectionGeneration: number;
  publishedTracks: TrackState[];
};

type TrackState = {
  publicationId: string; source: 'microphone' | 'camera' | 'screen' | 'screen_audio';
  trackName: 'microphone' | 'camera' | 'screen' | 'screen_audio';
  providerSessionId: string; state: 'unpublished' | 'publishing' | 'published' | 'muted' | 'failed';
  enabled: boolean; generation: number;
};

type RoomSnapshot = {
  schemaVersion: 1; roomRevision: number; lastEventSequence: number;
  room: { roomId: string; status: 'active' | 'ending' | 'ended'; maxParticipants: 2 | 3 | 4; hostParticipantId: string };
  participants: Participant[]; publications: TrackState[];
  chat: { messages: ChatMessage[]; truncated: boolean };
};

type ChatMessage = {
  messageId: string; clientMessageId: string; participantId: string;
  displayNameSnapshot: string; text: string; createdAt: string; roomRevision: number;
};
```

### Command/event envelope

All room mutations use the same WebSocket command service. HTTP is limited to create, join, reconnect, health/readiness and read-only status. Every command has `commandId`, `type`, `roomId`, `participantId`, optional `clientMessageId` and `expectedRoomRevision`; every ack/event has `eventId`, monotonic `eventSequence`, `roomRevision`, `type`, `commandId` when applicable and UTC `createdAt`. A snapshot cutover buffers events above `lastEventSequence`; a sequence gap requests a fresh snapshot. Canonical names are `state`, `publishedTracks` and `room:ended`; `connectionState` and `session-ended` are not wire fields.

### Screen-share lease

`ScreenShareLease` is `{ claimId, generation, participantId, connectionGeneration, state, reservedAt, reservationExpiresAt, publicationAckDeadline }`. Its states are `idle → reserved → active → releasing → idle`. Reservation TTL is 15 seconds and publication acknowledgement deadline is 10 seconds. Picker cancel, permission denial, publish failure, `track.onended` and disconnect release the matching claim. Cleanup is accepted only when claim, generation and connection generation still match, so stale releases cannot clear a newer claim.

### Reconnect and lifecycle constants

Per-room transitions are serialized. `closeRoom(reason)` accepts `host_end`, `last_participant_left`, `max_duration`, `shutdown` or `provider_failure`; it broadcasts `room:ended`, closes provider tracks, clears leases/timers, revokes token hashes and removes the room idempotently. `grace_expired` is not a room-level reason: it removes the affected participant at participant level, performs host/occupancy transition, and calls `closeRoom(last_participant_left)` only if that removal leaves the room without participants. Reconnect uses delays `1,2,4,8,16,30s` with full jitter, at most 6 attempts or 90 seconds. ICE restart is attempted once for a live session; a closed SFU session creates a new publish/receive pair.

### Chat/reactions/rate limit

Chat is bounded at 100 messages and 256 KiB UTF-8 per room. `clientMessageId` deduplicates retries for 24 hours; one server `messageId` and one ack are reused. Reactions are the enum `like | dislike | heart | eyes` and are not persisted. Default token-bucket limits are `create 5/10m per IP`, `join 3/60s per roomId + source IP + inviteCredential hash`, `chat 5/10s burst 10`, `reaction 10/10s burst 20`, `screenClaim 3/60s`, `reconnect 6/90s`; exceeded limits return `RATE_LIMITED` with `retryAfterMs`.

