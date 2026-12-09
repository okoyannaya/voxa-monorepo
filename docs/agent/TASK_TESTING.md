# Voxa MVP — Testing Guide by Task

Этот файл описывает, что проверять после каждой задачи из
docs/agent/IMPLEMENTATION_CHECKLIST.md. Тесты нужны только для важной логики, границ
безопасности, контрактов и регрессий. Простые отображения и механические
обёртки не требуют отдельного теста, если их поведение уже покрыто
интеграционным сценарием.

## Правила тестирования

### Минимальный уровень проверки

- документация и tracking: review checklist, без автоматического теста;
- shared contracts: typecheck и contract tests;
- pure domain logic: unit tests;
- HTTP/WSS boundary: contract/integration tests;
- frontend behavior: component или browser test только для важных transitions;
- provider integration: fake provider tests плюс отдельный real-provider smoke;
- Render/network behavior: controlled smoke test, не unit test;
- security: negative tests и redaction assertions обязательны.

### Порядок запуска

После одной задачи:

- targeted test для изменённой логики;
- typecheck затронутого package;
- проверка отсутствия secret leakage, если затронуты tokens, logs или provider.

После группы из 3–5 задач:

- package-level tests;
- package build;
- contract tests связанных boundary.

На границе фазы:

- полный typecheck;
- lint;
- build;
- relevant integration suite.

Полный E2E и deployment smoke запускаются только на release checkpoints,
а не после каждой мелкой правки.

## Связь тестов со статусом задачи

Результат тестирования является основанием для отметки задачи в
docs/agent/IMPLEMENTATION_CHECKLIST.md:

- все обязательные проверки прошли — агент может поставить checkbox `[x]` и
  записать `DONE` в `docs/agent/TASK_EXECUTION_LOG.md`;
- targeted test или typecheck не прошёл — checkbox остаётся `[ ]`, статус
  должен быть `IN_PROGRESS` или `BLOCKED`;
- тест не запускается из-за отсутствующей зависимости — это `BLOCKED`, а не `DONE`;
- тест, который не относится к изменённой логике, не является основанием для
  искусственной отметки задачи;
- в `docs/agent/TASK_EXECUTION_LOG.md` записываются точная команда и краткий
  результат, а не только
  слова «тесты пройдены».

Агент не должен отмечать задачу выполненной в docs/agent/TASK_PROMPTS.md или только в
своём ответе. Единственная отметка состояния — checkbox и запись в
`docs/agent/TASK_EXECUTION_LOG.md`.

## OTHER / SHARED / QA

### O-001 — Source of truth

Проверить:

- каждый invariant из checklist имеет единственную текущую формулировку;
- historical finding join=10/10m не используется как implementation rule;
- no /ended route, WSS-only mutations и media bootstrap записаны одинаково.

Тип проверки: ручной document review. Автоматический тест не нужен.

Регрессия: агент не должен добавлять новый architecture decision без записи.

### O-002 — Tracking и handoff

Проверить:

- у каждого Task ID есть status и dependency;
- handoff содержит changed files, commands, results, blockers и next task;
- новый чат может начать работу только по handoff и task prompt.

Тип проверки: checklist review. Автоматический тест не нужен.

### O-003 — Shared contracts

Проверить:

- UUIDv4 schema;
- 32-byte random base64url credential schema;
- room/participant/track/lease/snapshot states;
- command/event envelopes;
- nested error object и error code enum.

Команды: typecheck и contract tests.

Регрессия: backend и frontend не объявляют собственные несовместимые wire types.

### O-004 — Fixtures и clocks

Проверить:

- время 30s reservation, 60s grace, 15s lease и 2h duration двигается вручную;
- fake SFU воспроизводит success, partial success, stale, 401, 429 и 5xx;
- две fixture rooms не разделяют state;
- secrets отсутствуют в fixture output.

Команды: targeted fixture tests.

### O-005 — Acceptance suite

Проверить:

- каждый acceptance case из design release gate имеет test ID;
- failure artifact содержит status/error code, event type, sequence и final state;
- artifacts очищены от tokens, invite values и secrets.

Команды: contract suite, integration suite и E2E по соответствующему profile.

### O-006 — Release audit

Проверить:

- все задачи DONE имеют evidence;
- BLOCKED задачи явно перечислены;
- mandatory release gate и external checkpoints закрыты или назначены;
- rollback и handoff воспроизводимы.

Тип проверки: release review. Автоматический тест не нужен, кроме запуска полного gate.

## BACKEND

### BE-001 — API package и config

Проверить:

- missing NODE_ENV, PORT, APP_ORIGIN, provider keys и required limits останавливает startup;
- malformed duration, URL, integer и RATE_LIMIT_CONFIG отклоняются;
- valid config стартует на Render-provided PORT;
- config errors не содержат secret values.

Команды: config unit tests, startup failure tests, typecheck.

### BE-002 — Tokens и errors

Проверить:

- credentials имеют требуемую энтропию и формат;
- storage содержит только HMAC hashes;
- wrong room, expired, replayed и wrong generation tokens отклоняются;
- reconnect rotation атомарна;
- nested error envelope стабилен для HTTP и WSS.

Команды: tests/unit/tokens.test.ts и error contract tests.

### BE-003 — Room store и reservations

Проверить:

- create создаёт room, provisional host и reservation;
- join/reconnect admission atomic;
- N+1 не изменяет occupancy;
- reservation expiry освобождает capacity;
- states joining, connected и temporarily_disconnected занимают slot;
- left удаляется из active occupancy.

Команды: admission unit tests с controlled clock.

### BE-004 — HTTP routes

Проверить:

- create возвращает 201;
- status, join, reconnect, health и ready возвращают 200 при успехе;
- malformed, unauthorized, forbidden, not found, conflict, expired, rate limit
  и unavailable cases используют 400/401/403/404/409/410/429/503;
- public status не содержит participant data;
- join/reconnect не содержат snapshot, iceServers, SFU session data или secrets.

Команды: tests/contracts/http-contracts.test.ts и backend route integration tests.

### BE-005 — WSS bootstrap gate

Проверить:

- socket до bootstrap находится в pending state;
- первым принимается только room:join или room:reconnect;
- другая команда получает BOOTSTRAP_REQUIRED;
- повторный bootstrap получает ALREADY_BOOTSTRAPPED;
- invalid token/reservation/generation не меняет room state;
- успешный bootstrap consumes reservation и отправляет snapshot/media bootstrap.

Команды: tests/contracts/ws-contracts.test.ts.

### BE-006 — Command dispatcher и snapshots

Проверить:

- commands одной room сериализуются;
- duplicate commandId не применяет transition дважды;
- expectedRoomRevision conflict безопасен;
- eventSequence монотонен;
- sequence gap вызывает snapshot replay;
- unauthorized socket не получает чужие events.

Команды: WSS contract tests, snapshot contract tests и concurrency-focused unit tests.

### BE-007 — Heartbeat и closeRoom

Проверить:

- heartbeat timeout переводит participant в temporarily_disconnected;
- grace expiry переводит его в left и освобождает occupancy;
- grace_expired не закрывает room при оставшихся participants;
- empty room вызывает last_participant_left;
- host expiry запускает election;
- closeRoom повторно безопасен и очищает tracks, lease, timers, sockets и hashes.

Команды: state machine tests и lifecycle integration tests с controlled clock.

### BE-008 — SFU interface и fake provider

Проверить:

- interface разделяет publish и receive;
- fake provider возвращает все предусмотренные provider outcomes;
- retryable errors не смешаны с terminal errors;
- partial success сохраняет успешные resources;
- close operation идемпотентен.

Команды: tests/unit/sfu-adapter.test.ts и fake provider contract tests.

### BE-009 — Cloudflare adapter

Проверить:

- правильные HTTP method, path, headers и body для каждой provider operation;
- App Secret используется только backend;
- top-level и per-track errors обрабатываются;
- network/408/429/5xx retry ограничен;
- 401 и invalid provider response являются terminal failure;
- tracks/session cleanup не создаёт дубликаты.

Команды: fake provider tests; real Cloudflare test app только на provider smoke checkpoint.

### BE-010 — TURN и ICE

Проверить:

- TURN credential TTL равен 86400s;
- browser получает UDP/TCP/TLS/443 entries по контракту;
- TURN key и API token отсутствуют в response, logs и artifacts;
- credential failure возвращает SFU_UNAVAILABLE и не закрывает signaling room;
- forced relay показывает relay candidate.

Команды: TURN client unit tests и TURN-forced network smoke.

### BE-011 — media:bootstrap

Проверить:

- событие отправляется только после успешного room:join или room:reconnect;
- в payload есть iceServers, appId, publish session data и receive session data;
- App Secret, TURN API token, invite и internal diagnostics отсутствуют;
- unauthorized participant не получает событие;
- event ordering после room:snapshot соответствует contract.

Команды: WSS contract tests, secret redaction tests и media bootstrap integration test.

### BE-012 — Host transfer и election

Проверить:

- non-host не может выполнить transfer;
- transfer target должен быть connected participant;
- limit 3/60s применяется к roomId + participantId;
- expected revision conflict не меняет host;
- lowest joinedAt/participantId выбирается deterministically;
- reconnect host до 60s сохраняет роль.

Команды: tests/unit/host-election.test.ts и lifecycle integration tests.

### BE-013 — Screen-share lease

Проверить:

- второй claim получает SCREEN_SHARE_BUSY;
- reservation TTL 15s освобождает claim;
- publication ack deadline 10s переводит lease в releasing;
- stale claim/release не затрагивает новый generation;
- disconnect, picker cancel, denial, publish failure и track end очищают lease;
- reconnect не наследует старую lease.

Команды: tests/unit/screen-share-lease.test.ts и two-participant integration test.

### BE-014 — Chat, reactions и rate limits

Проверить:

- duplicate clientMessageId возвращает исходный ack и messageId;
- bounded snapshot удаляет oldest messages после 100/256 KiB;
- message over limit отклоняется;
- reaction enum ограничен like/dislike/heart/eyes;
- join limit равен 3/60s по roomId + source IP + inviteCredential hash;
- RATE_LIMITED содержит retryAfterMs;
- text rendering не исполняет HTML.

Команды: tests/unit/chat-and-rate-limits.test.ts, WSS integration и security test.

### BE-015 — Reconnect

Проверить:

- reconnect в 59s принимается;
- reconnect в 61s отклоняется RECONNECT_EXPIRED;
- 30-minute token TTL не расширяет server window;
- token и connectionGeneration rotate atomically;
- replayed old generation отклоняется;
- host/occupancy transitions после grace соответствуют contract.

Команды: tests/unit/reconnect.test.ts и reconnect integration/E2E.

## FRONTEND

### FE-001 — Web shell и routes

Проверить:

- root build и route registration работают;
- существуют только / и /room/:roomId плюс fallback;
- нет /ended и /connection-error route;
- RoomEndedScreen импортируется как component room route;
- public config не содержит secrets.

Команды: frontend build, route test и static bundle secret scan.

### FE-002 — HTTP client и pre-join

Проверить:

- create/join/status/reconnect вызывают правильные routes;
- error.code маппится в UI;
- WSS не открывается до успешного HTTP bootstrap;
- participant не считается connected до room:join;
- tokens не логируются и не попадают в telemetry.

Команды: HTTP client unit tests и pre-join component/integration tests.

### FE-003 — WSS client и stores

Проверить:

- first message is room:join или room:reconnect;
- ack correlation по commandId;
- snapshot и events применяются по revision/sequence;
- sequence gap вызывает snapshot recovery;
- duplicate ack не дублирует state;
- client не может назначить host или capacity.

Команды: WSS protocol tests, reducer tests и browser bootstrap test.

### FE-004 — Room UI и terminal states

Проверить:

- state loss, reconnect expiry, room ended и room not found имеют terminal UI;
- terminal UI находится внутри /room/:roomId;
- нет infinite retry/spinner после terminal state;
- signaling и media indicators независимы;
- token-like values отсутствуют в DOM, logs и telemetry.

Команды: component tests и один browser flow на каждый terminal boundary.

### FE-005 — Device manager и media

Проверить:

- permission denied не ломает signaling;
- camera/microphone publish и remote subscribe работают;
- per-track failure изолирован;
- stale remote tracks удаляются;
- recovery republish-ит enabled local tracks;
- App Secret и TURN key не ищутся в frontend bundle.

Команды: fake media tests, fake SFU integration и real-browser media smoke.

### FE-006 — Screen-share и host controls

Проверить:

- screen claim ждёт server ack;
- SCREEN_SHARE_BUSY отображается;
- picker cancel и permission denial очищают local state;
- track.onended отправляет release;
- host transfer использует WSS command;
- client не выдаёт себе host role.

Команды: screen-share component tests, lease integration и browser getDisplayMedia smoke.

### FE-007 — Chat, reactions и reconnect UX

Проверить:

- duplicate ack не создаёт второе сообщение;
- rate-limit error показывает retryAfterMs;
- invalid reaction не отправляется;
- backoff и jitter ограничены 6 attempts/90s;
- после 60s server rejection retry прекращается;
- reconnect сначала восстанавливает signaling/snapshot, затем media;
- terminal code отображается без infinite spinner.

Команды: chat/reconnect unit tests и browser reconnect E2E.

## DEVOPS

### OPS-001 — Root workspace

Проверить:

- root install;
- `pnpm --version` возвращает `12.28.0`;
- корневой `package.json` содержит `"packageManager": "pnpm@12.28.0"`;
- существует `pnpm-lock.yaml` и отсутствуют `package-lock.json`,
  `npm-shrinkwrap.json` и `yarn.lock`;
- workspace discovery;
- package filter commands;
- typecheck/lint/build/test scripts;
- отсутствие secrets в tracked files;
- .gitignore исключает build, traces и local env.

Команды запускаются из repository root: `pnpm install --frozen-lockfile`,
`pnpm typecheck`, `pnpm lint`, `pnpm build`. Нельзя заменять их на
`npm install`, `yarn install` или смешивать lock-файлы.

### OPS-002 — Render и env schema

Проверить:

- render.yaml parsing/schema;
- оба service root равны repository root;
- frontend publish directory apps/web/dist;
- backend build/start commands;
- health и ready paths;
- App ID не помечен secret, App Secret/TURN values помечены secret.

Команды: render configuration validation и controlled Render test deploy.

### OPS-003 — Logs, redaction и metrics

Проверить:

- token-like strings, invites, App Secret, TURN token и public IP redacted;
- safe error code, roomRevision и eventSequence остаются доступны;
- participant identity не раскрывается в aggregate metrics;
- browser bundle и failure artifacts не содержат secrets.

Команды: redaction unit tests, log fixture tests и bundle scan.

### OPS-004 — Shutdown, breaker и runbooks

Проверить:

- SIGTERM останавливает admission и очищает timers;
- sockets получают restart signal или закрываются безопасно;
- Render restart приводит к STATE_LOST, а не false restoration;
- alert threshold 70% и breaker threshold 90%;
- new rooms получают 503 CAPACITY_LIMITED и retryAfterMs;
- existing rooms не закрываются только из-за breaker.

Команды: shutdown integration test, restart smoke и quota/breaker simulation.

### OPS-005 — Quality gates и network profiles

Проверить:

- Chromium/Firefox projects;
- Safari screen-share smoke;
- direct ICE;
- UDP-blocked TCP/TLS 443;
- TURN-forced relay;
- offline-10s, VPN-switch и backend-restart terminal states;
- artifacts redaction.

Команды: targeted profile runs; полный E2E только на phase/release gate.

### OPS-006 — Deployment smoke и rollback

Проверить:

- deploy build;
- health/ready;
- WSS bootstrap;
- media bootstrap;
- two/three/four participant smoke;
- Render restart/state loss;
- rollback;
- secret redaction;
- release artifact completeness.

Команды: controlled deployment smoke и final release gate.

## Что не нужно тестировать отдельно

Не создавай отдельные тесты только для:

- простого JSX layout без transitions;
- статического CSS;
- переэкспортов типов;
- механических route aliases, если route integration test уже существует;
- прямой передачи уже протестированного поля без дополнительной логики.

Отдельный тест нужен, если изменение затрагивает:

- authorization;
- capacity или occupancy;
- token lifecycle;
- room/participant state machine;
- command ordering;
- idempotency;
- screen-share fencing;
- reconnect boundary;
- provider cleanup;
- secret redaction;
- deployment/readiness behavior.
