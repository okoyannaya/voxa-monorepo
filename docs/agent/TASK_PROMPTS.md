# Voxa MVP — Task Prompts

Каждый следующий раздел — самостоятельный task-specific prompt. Заголовок с
Task ID используется только как каталог и не копируется в общий prompt.
Копировать нужно текст конкретной задачи, начиная с Read only и заканчивая
Критериями готовности.

Общие правила статусов находятся только в docs/agent/IMPLEMENTATION_CHECKLIST.md.
Общие правила тестирования находятся только в docs/agent/TASK_TESTING.md. Их не нужно
дублировать в каждом task-specific prompt.

Пакетный менеджер монорепозитория — только `pnpm 12.28.0`. Если конкретная
задача создаёт или изменяет корневой `package.json`, поле
`"packageManager": "pnpm@12.28.0"` обязательно. Не создавать альтернативные
lock-файлы и не использовать `npm install` или `yarn install`.

## Общий шаблон запуска

Задача: [номер и название задачи]

[вставить сюда task-specific prompt без его заголовка]

Номер задачи указывается только один раз — в строке с названием задачи.

## OTHER / SHARED / QA

### O-001 — Source of truth и запрещённые изменения

Read only: docs/design_draft.md sections 2.4, 2.5, 19; docs/input-audit.md Decision log;
docs/source-specs/00-subprojects-index.md section Финальная синхронизация с docs/design_draft.md;
docs/agent/IMPLEMENTATION_CHECKLIST.md.

Scope: checklist и tracking notes. Production code не создавать.

Промпт:

Зафиксируй иерархию источников, resolved decisions и запреты. Отдели historical
audit findings от текущего контракта. Особенно зафиксируй transport, bootstrap,
30s reservation, 60s reconnect, room close reasons, media:bootstrap, Render root
и отсутствие отдельного ended route.

Критерии готовности:

- текущие решения отделены от audit findings;
- старый join=10/10m помечен как устаревший finding;
- invariants из checklist перечислены;
- новые архитектурные решения не добавлены.

### O-002 — Tracking и handoff

Read only: docs/agent/IMPLEMENTATION_CHECKLIST.md; docs/design_draft.md sections 17–19.

Scope: tracking/handoff file, если он ещё не создан.

Промпт:

Создай минимальный процесс состояния задач: status, owner, dependencies,
changed files, verification, blockers, next task и handoff. Это не production
код и не новая архитектура.

Критерии готовности:

- каждая задача имеет уникальный Task ID;
- есть единственное место для текущего статуса;
- новый чат может продолжить работу по handoff без чтения всей истории.

### O-003 — Shared contracts package

Read only: docs/design_draft.md sections 6, 7, 10.6–10.8;
docs/source-specs/01-shared-contracts.md sections 10 и 15;
docs/source-specs/videoconference_mvp_spec.md HTTP API и WebSocket sections.

Scope: packages/contracts/package.json, packages/contracts/tsconfig.json,
packages/contracts/src/ids.ts, tokens.ts, room.ts, commands.ts, events.ts,
errors.ts.

Промпт:

Создай shared package для UUIDv4 identifiers, 32-byte random base64url
credentials, room/participant/track/lease/snapshot models, WSS envelopes и
nested error object. Shared package используется backend и frontend.

Критерии готовности:

- wire names совпадают с design contract;
- state values и error codes не дублируются в приложениях;
- package импортируется из apps/api и apps/web;
- typecheck проходит.

### O-004 — Contract fixtures и deterministic clocks

Read only: docs/design_draft.md section 16.3;
docs/source-specs/07-integration-testing.md sections 3–14 и Executable test contract;
docs/agent/IMPLEMENTATION_CHECKLIST.md O-004.

Scope: tests/fixtures/fake-media.ts, fake-sfu.ts, room-fixture.ts,
redaction-fixture.ts и test clock utilities.

Промпт:

Создай только fixtures для важной логики. Добавь controlled time для 30s
reservation, 60s grace, 15s screen lease и 2h room duration. Fake SFU должен
моделировать success, partial success, stale session, 401, 429 и 5xx.

Критерии готовности:

- время меняется без real sleep;
- fixtures изолируют rooms и participants;
- failure modes воспроизводимы;
- secrets отсутствуют в fixtures и artifacts.

### O-005 — Integration и E2E acceptance suite

Read only: docs/design_draft.md section 16 и Appendix B;
docs/source-specs/07-integration-testing.md sections 3–14;
docs/source-specs/01-shared-contracts.md Canonical contract v1.

Scope: tests/contracts/**, tests/e2e/**, tests/network/**,
playwright.config.ts.

Промпт:

Реализуй только release-relevant acceptance tests: admission, bootstrap,
capacity, lifecycle, screen lease, chat dedupe, reconnect, TURN, readiness,
restart и redaction. Каждый тест должен проверять важное поведение, а не
количество строк.

Критерии готовности:

- mandatory acceptance cases имеют pass/fail;
- ошибки проверяются status или error.code;
- WSS проверяет event type, revision и sequence;
- failure artifacts не содержат tokens или secrets.

### O-006 — Release audit и handoff

Read only: docs/design_draft.md sections 16–19 и Appendix B;
docs/agent/IMPLEMENTATION_CHECKLIST.md; docs/agent/TASK_TESTING.md.

Scope: release report и tracking/handoff files.

Промпт:

Проведи финальную сверку checklist, тестов и release gate. Не меняй архитектуру
на этом этапе. Внешние checkpoints, которые нельзя проверить локально, вынеси
в список с владельцем и способом проверки.

Критерии готовности:

- нет незарегистрированных BLOCKED задач;
- mandatory tests прошли;
- external checkpoints перечислены;
- handoff содержит запуск и rollback.

## BACKEND

### BE-001 — API package, runtime и config

Read only: docs/design_draft.md sections 10.1–10.3 и 17 Phase 2;
docs/source-specs/03-backend-signaling.md Config and readiness;
docs/source-specs/06-render-deployment-operations.md Environment schema.

Scope: apps/api/package.json, apps/api/tsconfig.json,
apps/api/src/config/**, apps/api/src/app.ts, apps/api/src/server.ts.

Промпт:

Создай backend runtime на зафиксированном Node/Fastify/ws toolchain.
Реализуй typed environment parser для обязательных variables, включая 30s
reservation, 60s grace, 86400s TURN TTL и capacity limits. Не подключай базу
данных и не создавай HTTP mutation wrappers.

Критерии готовности:

- startup fails при missing/malformed required values;
- server слушает Render PORT;
- config не логирует secrets;
- health/readiness composition готова для следующих задач.

### BE-002 — IDs, credentials, tokens и errors

Read only: docs/design_draft.md sections 6.1, 6.2, 10.5, Appendix A.2;
docs/source-specs/01-shared-contracts.md token policy и error envelope;
docs/source-specs/videoconference_mvp_spec.md token model.

Scope: apps/api/src/tokens/**, apps/api/src/errors/** и связанные schemas.

Промпт:

Реализуй UUIDv4 entities, CSPRNG 32-byte credentials, HMAC-SHA-256 hash
storage, constant-time comparison, token binding, expiration, replay protection,
reconnect rotation и nested error serialization.

Критерии готовности:

- cross-room, expired, replayed и wrong-generation tokens отклоняются;
- closeRoom может revoke all hashes;
- error response не раскрывает hash comparison details;
- security-critical logic имеет unit tests.

### BE-003 — Room store, participants и reservations

Read only: docs/design_draft.md sections 6.2–6.4, 7.1–7.2, 10.10;
docs/source-specs/01-shared-contracts.md admission и lifecycle;
docs/source-specs/03-backend-signaling.md Join policy и cleanup.

Scope: apps/api/src/rooms/** и apps/api/src/participants/**.

Промпт:

Создай in-memory room aggregate, participant states, occupancy counters и
30-second provisional reservation service. Create, join и reconnect проходят
через per-room atomic boundary. joining, connected и temporarily_disconnected
занимают capacity; left — нет.

Критерии готовности:

- N+1 admission не меняет счётчики;
- expired reservation освобождает место;
- create создаёт provisional host;
- old/unknown room после cleanup дают ROOM_NOT_FOUND.

### BE-004 — HTTP bootstrap и read-only routes

Read only: docs/design_draft.md sections 10.4–10.5;
docs/source-specs/01-shared-contracts.md HTTP API;
docs/source-specs/videoconference_mvp_spec.md HTTP API section.

Scope: apps/api/src/http/rooms-routes.ts, status-route.ts, health-route.ts,
ready-route.ts и HTTP schemas.

Промпт:

Реализуй только create, status, join, reconnect, health и ready. Соблюдай
201/200/400/401/403/404/409/410/429/503 mapping. HTTP join/reconnect возвращают
только bootstrap/session tokens и reservation data. Snapshot, iceServers и SFU
session data выдаются позднее через WSS.

Критерии готовности:

- public status содержит только coarse status и capacity;
- nested error одинаков для HTTP и WSS;
- HTTP mutation routes отсутствуют;
- secrets и participant data отсутствуют в public status.

### BE-005 — WSS server и bootstrap gate

Read only: docs/design_draft.md sections 7.6, 8.4, 10.6;
docs/source-specs/01-shared-contracts.md WebSocket bootstrap;
docs/source-specs/03-backend-signaling.md WebSocket lifecycle.

Scope: apps/api/src/ws/socket-server.ts, connection-manager.ts,
bootstrap-gate.ts.

Промпт:

Создай pending_bootstrap socket lifecycle. Проверяй origin, token, roomId,
participantId, generation и reservation. Принимай первым только room:join или
room:reconnect. Другую первую команду отклоняй BOOTSTRAP_REQUIRED, повторный
bootstrap — ALREADY_BOOTSTRAPPED.

Критерии готовности:

- socket не считается connected до успешной команды;
- reservation consumed atomically;
- snapshot и media:bootstrap отправляются только после успеха;
- invalid first message не меняет room state.

### BE-006 — Command dispatcher, events и snapshots

Read only: docs/design_draft.md sections 6.9–6.10, 8.6–8.7, 10.7–10.9;
docs/source-specs/01-shared-contracts.md Command/event envelope;
docs/source-specs/videoconference_mvp_spec.md canonical command path.

Scope: apps/api/src/ws/command-dispatcher.ts, event-publisher.ts,
apps/api/src/rooms/snapshot-service.ts и domain glue.

Промпт:

Сделай единственный mutation path. Реализуй commandId, clientMessageId,
expectedRoomRevision, per-room serialization, roomRevision, eventSequence,
authorized broadcast, ack и snapshot replay при sequence gap. Новые команды
вне shared contracts не добавляй.

Критерии готовности:

- concurrent commands не меняют room out of order;
- duplicate command возвращает исходный результат;
- unauthorized participant не получает чужие events;
- sequence gap вызывает snapshot recovery.

### BE-007 — Heartbeat, disconnect и closeRoom

Read only: docs/design_draft.md sections 7.1–7.2, 7.8, 10.10, Appendix B;
docs/source-specs/03-backend-signaling.md heartbeat, cleanup и lifecycle;
docs/source-specs/07-integration-testing.md reconnect и room lifecycle.

Scope: heartbeat-service.ts, room-close-service.ts и lifecycle tests.

Промпт:

Реализуй heartbeat timeout, temporarily_disconnected, 60-second grace,
participant-level grace_expired и idempotent closeRoom. closeRoom отклоняет
новые commands, broadcast room:ended, закрывает provider tracks, leases,
timers, sockets, revoke hashes и удаляет room.

Критерии готовности:

- grace_expired не закрывает room при оставшихся участниках;
- last_participant_left закрывает пустую room;
- повторный closeRoom безопасен;
- cleanup не оставляет active timers или occupancy.

### BE-008 — SFU interface и fake provider

Read only: docs/design_draft.md sections 11.1, 11.3, 11.6, 11.12;
docs/source-specs/04-sfu-cloudflare.md provider seam;
docs/source-specs/07-integration-testing.md SFU test contract.

Scope: apps/api/src/sfu/sfu-connection-api.ts, tests/fixtures/fake-sfu.ts
и provider contract tests.

Промпт:

Создай provider-neutral interface и fake implementation. Разделяй
publish/receive sessions, track operations, negotiation и cleanup. Fake
детерминированно возвращает success, partial success, stale session, 401,
429 и 5xx.

Критерии готовности:

- backend domain не импортирует Cloudflare SDK types;
- fake покрывает provider failure modes;
- retry policy различает retryable и terminal errors;
- close operation идемпотентен.

### BE-009 — Cloudflare Connection API adapter

Read only: docs/design_draft.md sections 11.2–11.7;
docs/source-specs/04-sfu-cloudflare.md Cloudflare Realtime SFU contract;
docs/source-specs/videoconference_mvp_spec.md provider spike.

Scope: apps/api/src/sfu/cloudflare-connection-api.ts, session-service.ts,
publication-service.ts.

Промпт:

Реализуй native fetch adapter для Cloudflare Connection API v1. Сохрани
publish/receive session IDs, track names и media generations. Проверяй HTTP
status, top-level errors и every per-track result. Непроверенный SDK не добавляй.

Критерии готовности:

- sessions/new, tracks/new, tracks/update, tracks/close и renegotiate работают;
- partial success сохраняет успешные resources;
- retry ограничен network/408/429/5xx;
- App Secret отсутствует в browser responses и logs.

### BE-010 — TURN и ICE server filtering

Read only: docs/design_draft.md sections 11.9–11.10;
docs/source-specs/05-stun-turn.md Cloudflare TURN contract;
docs/source-specs/06-render-deployment-operations.md Environment schema.

Scope: apps/api/src/turn/cloudflare-turn-client.ts и TURN tests.

Промпт:

Реализуй backend TURN credential client с TTL 86400s. Отфильтруй provider
diagnostics и передавай browser только необходимые iceServers. TURN key и API
token никогда не возвращай клиенту.

Критерии готовности:

- credentials refresh ограничен valid recovery/media flow;
- error maps to SFU_UNAVAILABLE без закрытия signaling room;
- UDP, TCP и TLS/443 entries обрабатываются по контракту;
- secrets redaction проверен.

### BE-011 — media:bootstrap service

Read only: docs/design_draft.md sections 5.5, 8.5, 11.4;
docs/source-specs/01-shared-contracts.md media bootstrap;
docs/source-specs/04-sfu-cloudflare.md и docs/source-specs/05-stun-turn.md provider boundaries.

Scope: apps/api/src/sfu/media-bootstrap-service.ts, event schemas и related tests.

Промпт:

Создай authorized media:bootstrap payload. После успешного WSS bootstrap
отправляй одно событие с iceServers, non-secret appId и publish/receive SFU
session data. Не включай App Secret, TURN API token, invite или internal
diagnostics.

Критерии готовности:

- событие отправляется ровно после успешного bootstrap;
- unauthorized socket не получает payload;
- payload согласован с frontend media client;
- redaction tests проходят.

### BE-012 — Host transfer и election

Read only: docs/design_draft.md sections 5.6–5.7, 7.3, 10.10;
docs/source-specs/01-shared-contracts.md host lifecycle;
docs/source-specs/07-integration-testing.md Host tests.

Scope: apps/api/src/host/host-service.ts и host-election.ts.

Промпт:

Реализуй manual host transfer через WSS command service и deterministic
auto-election. Проверяй current host, target participant, room revision и
permission. После host grace expiry выбирай lowest joinedAt/participantId.

Критерии готовности:

- client не может назначить host напрямую;
- rate limit 3/60s на roomId + participantId;
- returning host до expiry сохраняет роль;
- transfer и election сериализованы с leave/reconnect.

### BE-013 — Screen-share lease

Read only: docs/design_draft.md sections 5.8, 6.6, 7.5, 11.8;
docs/source-specs/04-sfu-cloudflare.md screen-share boundary;
docs/source-specs/07-integration-testing.md Screen sharing.

Scope: apps/api/src/screen-share/lease-service.ts и lease-cleanup.ts.

Промпт:

Реализуй lease с claimId, generation, participantId, connectionGeneration,
15-second reservation TTL и 10-second publication acknowledgement deadline.
Все cleanup paths fenced по generation. Reconnect не наследует lease без новой
publication.

Критерии готовности:

- второй claim получает SCREEN_SHARE_BUSY;
- stale release ignored;
- picker cancel, denial, publish failure, track.onended и disconnect освобождают claim;
- transitions сериализованы.

### BE-014 — Chat, reactions и rate limits

Read only: docs/design_draft.md sections 10.11, Appendix A.5, 6.7;
docs/source-specs/01-shared-contracts.md Chat/reactions/rate limit;
docs/source-specs/07-integration-testing.md Chat и Security tests.

Scope: apps/api/src/chat/**, reactions/** и rate-limit/**.

Промпт:

Реализуй plain-text chat, server messageId, clientMessageId dedupe на 24 часа,
bounded snapshot 100 messages/256 KiB и ephemeral reactions. Реализуй
validated token-bucket config с explicit key для create, join, chat, reaction,
screenClaim, reconnect и hostTransfer. Join key — roomId + source IP +
inviteCredential hash; join limit — 3/60s.

Критерии готовности:

- duplicate send возвращает исходный ack без второго message;
- over-limit message и invalid reaction отклоняются;
- RATE_LIMITED содержит retryAfterMs;
- rendered chat остаётся plain text и не исполняет HTML.

### BE-015 — Reconnect service

Read only: docs/design_draft.md sections 5.11, 6.3, 7.7, 10.10;
docs/source-specs/01-shared-contracts.md reconnect policy;
docs/source-specs/03-backend-signaling.md reconnect и grace;
docs/source-specs/07-integration-testing.md Reconnect tests.

Scope: apps/api/src/reconnect/reconnect-service.ts,
grace-timer-service.ts и reconnect tests.

Промпт:

Реализуй server acceptance window 60 секунд независимо от cryptographic token
TTL 30 минут. Успешный reconnect атомарно rotate token и
connectionGeneration, restore identity и отправляет snapshot/media bootstrap.
После grace expiry верни RECONNECT_EXPIRED и освободи occupancy.

Критерии готовности:

- reconnect после 61s отклоняется;
- token TTL не расширяет acceptance window;
- generation replay отклоняется;
- host/occupancy transition соответствует lifecycle contract.

## FRONTEND

### FE-001 — Web package, Vite shell и routes

Read only: docs/design_draft.md sections 9.1–9.3 и 17 Phase 4;
docs/source-specs/02-frontend.md pages, components и resolved contract;
docs/source-specs/00-subprojects-index.md Frontend boundary.

Scope: apps/web/package.json, tsconfig.json, vite.config.ts, index.html,
src/main.tsx, App.tsx, routes.tsx, routes/home.tsx и routes/room.tsx.

Промпт:

Создай frontend shell с / и /room/:roomId. Не создавай /ended и
/connection-error routes. Terminal presentation должна быть компонентом внутри
room route. Подготовь state boundaries без trusted client role/capacity.

Критерии готовности:

- Vite build работает;
- только разрешённые routes зарегистрированы;
- RoomEndedScreen планируется внутри room route;
- frontend secrets не определяются в public configuration.

### FE-002 — HTTP client, create/join и pre-join

Read only: docs/design_draft.md sections 5.2–5.4, 9.5, 10.4;
docs/source-specs/01-shared-contracts.md HTTP API;
docs/source-specs/02-frontend.md Admission sequence.

Scope: apps/web/src/api/http-client.ts, CreateRoomForm.tsx,
JoinRoomForm.tsx и PreJoinPanel.tsx.

Промпт:

Реализуй create/status/join/reconnect HTTP client и pre-join flow. Храни
bootstrap/session data только в session memory. После успешного HTTP join
открывай WSS, но не считай participant connected до room:join.

Критерии готовности:

- status response не используется для вывода participant data;
- errors mapping использует nested error.code;
- WSS не открывается до HTTP bootstrap;
- invite/token values не попадают в logs или telemetry.

### FE-003 — WSS client, dispatcher и stores

Read only: docs/design_draft.md sections 6.9–6.10, 9.4–9.6;
docs/source-specs/01-shared-contracts.md WebSocket bootstrap и envelope;
docs/source-specs/03-backend-signaling.md command service.

Scope: apps/web/src/ws/** и apps/web/src/state/**.

Промпт:

Реализуй WSS transport, explicit first bootstrap command, pending ack map,
eventSequence handling, roomRevision handling и canonical reducers. Ordinary
mutations проходят только через command dispatcher.

Критерии готовности:

- first message is room:join или room:reconnect;
- BOOTSTRAP_REQUIRED и ALREADY_BOOTSTRAPPED отображаются безопасно;
- sequence gap вызывает snapshot recovery;
- client state не назначает host и не решает capacity.

### FE-004 — Room UI и terminal states

Read only: docs/design_draft.md sections 9.3, 9.8–9.11;
docs/source-specs/02-frontend.md components, terminal states и browser support;
docs/source-specs/07-integration-testing.md Browser matrix.

Scope: RoomLayout.tsx, ParticipantGrid.tsx, ParticipantTile.tsx,
ParticipantList.tsx, LocalPreview.tsx, ControlBar.tsx, ConnectionStatus.tsx,
ReconnectOverlay.tsx, RoomEndedScreen.tsx и styles.css.

Промпт:

Собери room UI и terminal UX внутри /room/:roomId. Отдельный ended или
connection-error route не создавай. Разделяй signaling и media indicators,
показывай terminal codes и не утверждай причину существования старого roomId.

Критерии готовности:

- state loss, reconnect expiry, room ended и room not found имеют screens;
- нет infinite spinner после terminal state;
- UI не показывает token-like values;
- desktop support matrix соблюдается.

### FE-005 — Device manager и SFU media client

Read only: docs/design_draft.md sections 9.7–9.8, 11.4–11.7, 11.10–11.11;
docs/source-specs/02-frontend.md media adapter;
docs/source-specs/04-sfu-cloudflare.md и docs/source-specs/05-stun-turn.md.

Scope: apps/web/src/media/device-manager.ts,
cloudflare-sfu-client.ts и track-reconciler.ts.

Промпт:

Реализуй camera/microphone capture и прямое browser-to-SFU connection по
media:bootstrap. Разделяй publish/receive sessions, media generations и
per-track failure states. Backend не становится media relay.

Критерии готовности:

- enabled local tracks republish после recovery;
- stale remote tracks удаляются;
- App Secret и TURN key не используются frontend;
- camera/microphone failure не ломает остальные tracks.

### FE-006 — Screen-share и host controls

Read only: docs/design_draft.md sections 5.6–5.8, 9.3, 11.8;
docs/source-specs/02-frontend.md HostTransferDialog, screen-share и device errors;
docs/source-specs/04-sfu-cloudflare.md publication names.

Scope: HostTransferDialog.tsx, EndRoomDialog.tsx, ScreenShareTile.tsx,
apps/web/src/media/screen-share.ts.

Промпт:

Подключи server-authorized host transfer, screen-share claim/release и
getDisplayMedia. UI учитывает permission denial, picker cancel, track.onended,
SCREEN_SHARE_BUSY и stale lease events.

Критерии готовности:

- browser не объявляет себя host;
- screen claim не начинается до server ack;
- stop/end events очищают tile и local track;
- transfer confirmation использует canonical WSS command.

### FE-007 — Chat, reactions и reconnect UX

Read only: docs/design_draft.md sections 9.9–9.10, 7.7;
docs/source-specs/02-frontend.md chat, reconnect и terminal UI;
docs/source-specs/01-shared-contracts.md chat/reaction envelopes;
docs/source-specs/07-integration-testing.md Chat и Reconnect sections.

Scope: apps/web/src/chat/chat-controller.ts,
apps/web/src/reconnect/**, ChatPanel.tsx, ChatMessageList.tsx,
ReactionPicker.tsx.

Промпт:

Реализуй clientMessageId dedupe UX, pending/ack/failure rows, bounded chat,
reaction commands и reconnect backoff 1/2/4/8/16/30s with full jitter.
Останови retry после server 60s boundary или 90s client deadline.

Критерии готовности:

- duplicate ack не создаёт второе сообщение;
- RATE_LIMITED показывает retryAfterMs;
- reconnect first restores signaling/snapshot, then media;
- terminal UI показывает RECONNECT_EXPIRED, ROOM_ENDED или STATE_LOST.

## DEVOPS

### OPS-001 — Root workspace и scripts

Read only: docs/design_draft.md sections 12.1–12.2, 17 Phase 1, 18.1;
docs/source-specs/06-render-deployment-operations.md repository commands;
docs/source-specs/00-subprojects-index.md boundaries.

Scope: package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json,
README.md, .gitignore и .env.example.

Промпт:

Создай workspace foundation из repository root. Зафиксируй Node/pnpm/toolchain,
workspace filters, scripts и безопасный env example. В корневом `package.json`
обязательно укажи `"packageManager": "pnpm@12.28.0"`. Создай только
`pnpm-lock.yaml`; не создавай `package-lock.json`, `npm-shrinkwrap.json` или
`yarn.lock`. Не добавляй secrets и application modules вне foundation scope.

Критерии готовности:

- root install работает;
- `pnpm --version` возвращает `12.28.0`, а `packageManager` совпадает с этой
  версией;
- package filters определены;
- typecheck/lint/build/test scripts имеют ясные названия;
- secrets, build output и traces исключены из Git;
- в repository root нет альтернативного npm/yarn lock-файла.

### OPS-002 — Render и environment schema

Read only: docs/design_draft.md sections 10.3, 12.1–12.4;
docs/source-specs/06-render-deployment-operations.md Resolved deployment contract;
docs/source-specs/05-stun-turn.md TURN environment.

Scope: render.yaml, apps/api/src/ready.ts и env schema files.

Промпт:

Создай repository-root render.yaml для Static Site и Web Service. Оба сервиса
используют root commands. Зафиксируй health/readiness, non-secret App ID и
Render Environment secrets. Dashboard не должен быть вторым source of truth.

Критерии готовности:

- render.yaml валиден;
- frontend publish directory apps/web/dist;
- backend слушает Render PORT;
- readiness возвращает 503 до config/provider checks.

### OPS-003 — Logging, redaction и observability

Read only: docs/design_draft.md sections 12.7–12.8, 15, Appendix A.9–A.10;
docs/source-specs/06-render-deployment-operations.md logs;
docs/source-specs/07-integration-testing.md Security tests.

Scope: apps/api/src/logging/**, apps/api/src/observability/**,
apps/web/src/telemetry/redaction.ts.

Промпт:

Реализуй structured events и safe metrics для admission, WSS, reconnect,
SFU/TURN, lifecycle, quota и redaction failures. Redact token-like values,
invite query values, App Secret, TURN token и public IP там, где это требуется.

Критерии готовности:

- safe error code и correlation data сохраняются;
- secrets не попадают в logs, telemetry и artifacts;
- metrics не раскрывают participant identity;
- redaction tests детерминированы.

### OPS-004 — Shutdown, readiness, breaker и runbooks

Read only: docs/design_draft.md sections 12.4–12.10, 14;
docs/source-specs/06-render-deployment-operations.md shutdown, restart и deployment;
docs/source-specs/07-integration-testing.md Render restart и load checks.

Scope: apps/api/src/shutdown.ts, shutdown-service.ts,
ops/README.md и ops/runbooks/**.

Промпт:

Реализуй SIGTERM behavior, stop-admission, socket close, timer cleanup,
provider cleanup, quota alert 70%, breaker 90%, CAPACITY_LIMITED 503 и
runbooks для Render restart, SFU failure, TURN failure, quota и rollback.

Критерии готовности:

- restart не создаёт ложное восстановление комнаты;
- existing rooms и new-room admission соответствуют контракту;
- runbooks содержат commands, signals и rollback boundary;
- breaker response содержит retryAfterMs.

### OPS-005 — Quality gates, browser matrix и network profiles

Read only: docs/design_draft.md sections 12.6, 16.1–16.5;
docs/source-specs/05-stun-turn.md direct/relay behavior;
docs/source-specs/07-integration-testing.md Browser matrix и network matrix.

Scope: playwright.config.ts, tests/network/** и root quality-gate configuration.

Промпт:

Настрой только release-relevant quality gates: typecheck, lint, build,
contract/unit/integration/E2E, Chromium/Firefox и Safari smoke. Опиши direct,
UDP-blocked, TURN-forced, offline-10s, VPN-switch и backend-restart profiles.

Критерии готовности:

- каждый profile имеет expected terminal state;
- forced relay проверяет candidateType=relay;
- artifacts redacted;
- полная suite не запускается на каждую мелкую правку.

### OPS-006 — Deployment smoke, rollback и release handoff

Read only: docs/design_draft.md sections 12.10–12.11, 16.6, 19;
docs/source-specs/06-render-deployment-operations.md deploy and rollback;
docs/agent/TASK_TESTING.md OPS-006 и O-006.

Scope: ops/runbooks/rollback.md, release checklist и deployment smoke configuration.

Промпт:

Проведи controlled deployment smoke на test environment. Проверь build,
health, ready, WSS bootstrap, media bootstrap, restart/state loss, redaction
и rollback. Production credentials не используй в unit/contract tests.

Критерии готовности:

- release gate пройден;
- rollback не заявляет восстановление in-memory rooms;
- результаты и artifacts записаны;
- нерешённые external checkpoints переданы оператору.
