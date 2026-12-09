# Подпроект Backend и Signaling

> Status: resolved by EGM. This document implements the canonical contract in the main spec and shared contracts.

## 1. Назначение

Node.js + TypeScript-сервис на Render Free. Он управляет жизненным циклом временных комнат, участниками, host, screen-share lock, чатами, реакциями, токенами и взаимодействием с Cloudflare Realtime SFU API.

Backend не передаёт основное аудио и видео через себя.

## 2. Ответственность backend

- создать комнату;
- выдать уникальную ссылку;
- выдать временные participant/reconnect tokens;
- контролировать лимит 2–4;
- держать состояние в памяти;
- поддерживать WebSocket;
- проверять права host;
- передавать host;
- завершать комнату для всех;
- выдавать и освобождать screen-share lock;
- хранить чат до закрытия комнаты;
- рассылать реакции;
- выдавать SFU session data через отдельное WSS-событие `media:bootstrap` после успешного bootstrap;
- поддерживать heartbeat и reconnect;
- применять rate limits;
- вести безопасные структурированные логи.

## 3. Предлагаемые модули

```text
src/
  config/
  http/
  ws/
  rooms/
  participants/
  permissions/
  chat/
  reactions/
  reconnect/
  sfu/
  tokens/
  validation/
  rate-limit/
  logging/
  errors/
  app.ts
  server.ts
```

Конкретный HTTP framework остаётся отдельным решением, но модули не должны зависеть от конкретного framework API.

## 4. Комната

При создании backend генерирует:

- `roomId`;
- secret/hash для внутренней проверки;
- host participant;
- лимит 2–4;
- timestamps;
- пустые списки участников и сообщений.

Комната хранится в Map или эквивалентном in-memory store.

Перезапуск процесса удаляет все комнаты. Это допустимое ограничение MVP.

## 5. Join policy

Разрешить join, если:

- комната существует;
- статус `active`;
- число активных и временно отключённых участников меньше лимита;
- имя проходит валидацию;
- token действителен.

После перехода комнаты в `ended` backend выполняет cleanup и удаляет её из in-memory store. Tombstone не создаётся. Поэтому запрос по старой ссылке и запрос по неизвестному `roomId` после cleanup возвращают одинаковый `ROOM_NOT_FOUND`; это также не раскрывает факт существования комнаты. Во время короткого перехода `ending` уже подключённые клиенты получают `room:ended`, а гонка с запросом может получить `ROOM_ENDED`, но новый join не должен успешно выполняться.

Запретить join, если:

- комната завершена;
- превышен лимит;
- token просрочен;
- Render потерял состояние;
- participant пытается выполнить команду другой комнаты.

## 6. Token policy

Нужны отдельные понятия:

- короткоживущий session token для текущего соединения;
- reconnect token для краткого восстановления;
- SFU credentials/session data, выдаваемые только после WSS bootstrap;
- внутренний backend secret.

Master secrets Cloudflare не передаются клиенту.

Токены должны:

- иметь срок действия;
- быть привязаны к room и participant;
- проверяться на WebSocket handshake;
- отзываться при завершении комнаты;
- не попадать в обычные логи;
- не передаваться через URL, если это не требуется.

`RECONNECT_GRACE_PERIOD_MS=60000` является эффективным окном принятия `room:reconnect`. `RECONNECT_TOKEN_TTL=1800s` является только криптографическим верхним TTL: token не делает участника recoverable после истечения 60 секунд. После grace period backend возвращает `RECONNECT_EXPIRED`, даже если token ещё формально действителен.

## 7. WebSocket lifecycle

1. Проверить origin.
2. Создать socket в состоянии `pending_bootstrap`.
3. Ожидать первым сообщением `room:join` или `room:reconnect`.
4. Валидировать bootstrap token, room id и participant id.
5. Для `room:join` завершить provisional join reservation.
6. Для `room:reconnect` восстановить участника в пределах grace period.
7. Перевести socket в `connected`.
8. Отправить `room:snapshot`.
9. Запустить heartbeat timeout.
10. Обрабатывать команды только из разрешённого набора.
11. При close перевести participant во временно отключённое состояние.
12. После grace period удалить participant или передать host.

Если первым пришло не `room:join` и не `room:reconnect`, вернуть `BOOTSTRAP_REQUIRED` и не менять room state.

После успешного bootstrap повторные `room:join` и `room:reconnect` в том же socket отклоняются как `ALREADY_BOOTSTRAPPED`.

### Provisional bootstrap reservation

HTTP `join` и `reconnect` создают временную reservation, а не бесконечную регистрацию socket. Reservation содержит:

- связанный room и participant;
- bootstrap token;
- `createdAt`;
- `expiresAt`;
- состояние `pending` или `consumed`.

Если WSS не подключился до истечения reservation TTL, место и временные данные освобождаются.

Повторное соединение может попасть на тот же Render-инстанс в текущем MVP, но это не гарантируется платформой. Если состояние потеряно, вернуть `RECONNECT_EXPIRED`.

## 8. Host transfer

### Добровольная передача

Backend проверяет:

- отправитель — текущий `hostParticipantId`;
- target существует;
- target находится в комнате;
- комната не в `ended`;
- нет конкурирующей операции передачи.

Изменение должно быть атомарным внутри одного процесса.

### Автоматическая передача

- после пропуска heartbeat запускается grace period;
- возвращение host отменяет передачу;
- после периода выбирается самый ранний активный участник;
- отправляется `host:changed`;
- новый host может завершить комнату.

## 9. Screen-share lock

Состояние:

```text
screenShareLease: { claimId: string; generation: number; participantId: string; connectionGeneration: number; state: idle | reserved | active | releasing }
screenShareAcquiredAt: timestamp | null
screenShareLastHeartbeatAt: timestamp | null
```

Правила:

- одновременно один owner;
- claim и release выполняются на backend;
- второй claim получает `SCREEN_SHARE_BUSY`;
- release разрешён owner или cleanup;
- disconnect очищает lock после timeout;
- завершение комнаты очищает lock;
- после реконнекта lock проверяется заново.

## 10. Чат

Backend:

- валидирует длину и формат текста;
- экранирование выполняет frontend при отображении, но backend не принимает HTML как разрешённый формат;
- присваивает message id и timestamp;
- сохраняет сообщение в памяти комнаты;
- рассылает его подключённым участникам;
- отправляет текущий snapshot новому участнику;
- удаляет сообщения при удалении комнаты.

Нельзя использовать чат для передачи секретов или больших payload.

## 11. Реакции

Разрешённый набор MVP:

- like;
- dislike;
- heart;
- eyes.

Backend проверяет enum, room membership и rate limit. Реакции не сохраняются после закрытия комнаты.

## 12. SFU integration

Backend вызывает Cloudflare Realtime SFU API для:

- создания/получения media session;
- подготовки endpoint/session data для отдельного WSS-события `media:bootstrap`;
- публикации или обнаружения track identifiers;
- завершения media session;
- проверки разрешений, если это поддерживается конкретным API-потоком.

Backend хранит Cloudflare App Secret в environment variables.

## 13. In-memory cleanup

Cleanup должен срабатывать при:

- явном leave;
- WebSocket close;
- окончании grace period;
- истечении screen-share lock;
- закрытии комнаты host;
- завершении последнего участника;
- внутреннем shutdown.

Cleanup должен быть безопасным при повторном вызове.

## 14. Rate limits

Ограничить:

- создание комнат с одного IP;
- join attempts;
- chat messages;
- reactions;
- host transfer requests;
- screen-share claims;
- reconnect attempts.

Численные лимиты должны быть environment configuration и проверяться нагрузочными тестами.

## 15. Безопасность

- HTTPS/WSS;
- origin allowlist;
- schema validation;
- отсутствие eval и динамического выполнения пользовательских данных;
- отсутствие секретов в логах;
- токены с TTL;
- проверка roomId и participantId;
- запрет cross-room commands;
- ограничение payload size;
- безопасные error responses без внутренних stack traces.

## 16. Наблюдаемость

Логировать без содержимого чата:

- room created/ended;
- participant joined/left;
- reconnect success/failure;
- host changed;
- screen-share claim/release;
- SFU API error;
- ICE/relay summary, если доступна от клиента;
- rate-limit events;
- Render shutdown.

## 17. Backend acceptance criteria

- тесты комнат не требуют внешней базы;
- повторное завершение идемпотентно;
- host не может быть назначен клиентом напрямую;
- второй screen-share claim отклоняется;
- сообщение сверх лимита отклоняется;
- переполненная комната не принимает участника;
- завершённая комната не принимает старую ссылку;
- после последнего leave память комнаты очищается;
- Render restart не приводит к ложному восстановлению несуществующей комнаты.

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- HTTP routes только create/status/join/reconnect/health/ready; room mutations — только serialized WSS command service.
- Create создаёт provisional host; join/reconnect создают 30-second reservation; first WSS command is `room:join`/`room:reconnect`.
- Before bootstrap return `BOOTSTRAP_REQUIRED`; repeated bootstrap `ALREADY_BOOTSTRAPPED`; after success send snapshot and `media:bootstrap`.
- Reconnect accepts only 60 seconds; `grace_expired` removes participant and can trigger `closeRoom(last_participant_left)` only when no participants remain.
- Cleanup removes room without tombstone; old/unknown room IDs return `ROOM_NOT_FOUND`.
- Join key is `roomId + source IP + inviteCredential hash`; host transfer is 3/60s per `roomId + participantId`.
- `CF_REALTIME_SFU_APP_ID` is non-secret; App Secret/TURN API token are backend-only. Required env includes `BOOTSTRAP_RESERVATION_TTL_MS=30000` and `TURN_CREDENTIAL_TTL=86400s`.
- Repository-root `render.yaml` is source of truth for both Render services.

## 18. Resolved implementation contract

### Admission and token service

`POST /api/rooms/:roomId/join` requires `{ displayName, inviteCredential }`. The invite is a 32-byte opaque bearer valid for 24 hours and stored only as an HMAC-SHA-256 hash. The service executes credential validation, capacity reservation and participant/token creation in one per-room critical section. `joining`, `connected` and `temporarily_disconnected` count toward `maxParticipants`; a failed request rolls back the reservation.

The service issues a 5-minute `participantToken` bound to room, participant and connection generation, plus a 30-minute `reconnectToken` stored hashed. Successful reconnect rotates the token and generation atomically. It rejects `ROOM_NOT_FOUND` for both unknown and already-deleted rooms, plus `INVITE_INVALID`, `INVITE_EXPIRED`, `TOKEN_REPLAYED`, `TOKEN_CROSS_ROOM`, `TOKEN_EXPIRED`, `ROOM_FULL` and transitional `ROOM_ENDED`, without leaking validation details. `closeRoom` revokes all hashes and does not leave a tombstone.

### Canonical command service

HTTP is bootstrap/read-only only; WSS is the canonical mutation path. The first WSS frame is explicitly `room:join` or `room:reconnect`; only after it succeeds may the socket send ordinary commands. `commandDispatcher` accepts `commandId`, `type`, room/participant identity, optional `clientMessageId` and `expectedRoomRevision`, performs auth and idempotency checks, and emits ack/events with `eventSequence` and `roomRevision`. All per-room transitions are serialized. Snapshot version is `1`; a client sequence gap causes snapshot replay rather than best-effort merging.

### Room and host lifecycle

Implement idempotent `closeRoom(reason)` for `host_end`, `last_participant_left`, `max_duration`, `shutdown` and `provider_failure`. `grace_expired` is participant-level only: remove the temporarily disconnected participant, release its occupancy, run deterministic host auto-election if needed, and call `closeRoom(last_participant_left)` only when no participants remain. It must not be emitted as a room-level reason when other participants are still present. `closeRoom` transitions `active → ending → ended`, rejects new commands, broadcasts `room:ended`, stops chat/reactions, closes SFU tracks, releases screen lease, clears timers, revokes credentials and deletes the room. Host auto-election is the lowest `(joinedAt, participantId)` among connected participants. Returning host keeps role only before the 60-second grace period expires.

### Screen-share lease

Store `claimId`, `generation`, `participantId`, `connectionGeneration`, timestamps and state, never a bare owner boolean. `claim` creates `reserved` for 15 seconds; publication acknowledgement must arrive within 10 seconds to become `active`. Cancel/failure/`track.onended`/disconnect enters `releasing`; cleanup checks all generation fields. A stale release is ignored, and reconnect never inherits a lease without a new successful publication.

### Chat, reactions and rate limits

`ChatMessage` contains server `messageId`, client `clientMessageId`, participant/display-name snapshot, text, UTC timestamp and room revision. Keep a 24-hour dedupe map and a bounded snapshot of 100 messages/256 KiB; duplicate sends return the original ack. Reactions are `like | dislike | heart | eyes` and ephemeral. Token-bucket defaults are `create 5/10m per IP`, `join 3/60s per roomId + source IP + inviteCredential hash`, `chat 5/10s burst 10`, `reaction 10/10s burst 20`, `screenClaim 3/60s`, `reconnect 6/90s`; `RATE_LIMITED` includes `retryAfterMs`.

### Provider seam and cleanup

Depend on `SfuConnectionApi`, not a framework or Cloudflare SDK. The production implementation calls Cloudflare Realtime Connection API v1 with native `fetch`; the fake implementation covers success, partial track success, stale session, 401, 429 and 5xx. Keep separate publish/receive session IDs and track names `camera`, `microphone`, `screen`, `screen_audio`. On room close, close tracks, close peer-connection resources through the client protocol, discard session records and do not retry. Retry only network/408/429/5xx failures with bounded backoff.

### Config and readiness

Node.js 22.12+/Fastify 5.x/`ws` 8.x is the fixed backend toolchain. Required env includes `PORT`, `APP_ORIGIN`, `CF_REALTIME_SFU_APP_ID` (non-secret), `CF_REALTIME_SFU_APP_SECRET`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `ROOM_TOKEN_TTL=300s`, `RECONNECT_TOKEN_TTL=1800s`, `RECONNECT_GRACE_PERIOD_MS=60000`, `BOOTSTRAP_RESERVATION_TTL_MS=30000`, `TURN_CREDENTIAL_TTL=86400s`, `MAX_ROOM_PARTICIPANTS=4`, `MAX_ACTIVE_ROOMS=2`, `MAX_ROOM_DURATION_MS=7200000`, `MAX_MESSAGE_LENGTH=1000`, `RATE_LIMIT_CONFIG` and `LOG_LEVEL`. Malformed or missing required values fail startup. `/api/health` is liveness; `/api/ready` returns 503 until config and provider checks pass.

