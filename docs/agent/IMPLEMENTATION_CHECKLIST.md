# Voxa MVP — Implementation Checklist

Этот файл — единый список задач от пустой монорепозитории до готового MVP.
Он фиксирует порядок работ, зависимости и критерии готовности. Детали реализации
определяются design-документами, а не этим checklist.

Текущий статус задач и handoff ведутся в
`docs/agent/TASK_TRACKING.md`. Checkbox здесь — синхронизируемая отметка
выполнения и не второй реестр текущих статусов. Журнал выполнения ведётся
исключительно в `docs/agent/TASK_EXECUTION_LOG.md`; записи о переходах статусов
не добавляются в этот checklist или в tracking file.

## Как пользоваться

Статусы:

- TODO — задача не начата;
- READY — зависимости выполнены;
- IN_PROGRESS — агент работает;
- BLOCKED — есть конкретный блокер;
- DONE — критерии и проверки выполнены;
- SKIPPED — задача исключена с записанной причиной.

Задача не может перейти в DONE без списка изменённых файлов, команды проверки,
результата проверки и следующего Task ID.

## Протокол отметки выполнения

Агент обязан в рамках той же задачи обновлять `docs/agent/TASK_TRACKING.md` и
`docs/agent/TASK_EXECUTION_LOG.md`.

Перед началом работы:

- добавить в `docs/agent/TASK_EXECUTION_LOG.md` строку для Task ID со статусом
  `IN_PROGRESS`;
- не менять checkbox задачи на `[x]` заранее;
- проверить и явно указать выполненные зависимости.

После успешного выполнения:

- заменить checkbox задачи с `[ ]` на `[x]`;
- добавить в `docs/agent/TASK_EXECUTION_LOG.md` статус `DONE`;
- записать дату, agent/chat, изменённые файлы и команды проверки;
- указать следующий Task ID, но не выполнять его.

Если задача не завершена:

- оставить checkbox `[ ]`;
- записать в `docs/agent/TASK_EXECUTION_LOG.md` `IN_PROGRESS` или `BLOCKED`;
- для `BLOCKED` обязательно указать конкретный блокер;
- не писать `DONE`, если хотя бы один критерий готовности или обязательная
  проверка не выполнены.

## Источник истины

Нормативная документация находится в `docs/`; файлы workspace, сборки и
деплоя остаются в корне монорепозитория.

Иерархия при расхождении источников:

1. Явные решения автора в текущем design draft.
2. `docs/design_draft.md` после подтверждения соответствующего раздела.
3. `docs/source-specs/videoconference_mvp_spec.md`, раздел 29, для уже разрешённых конфликтов.
4. `docs/source-specs/01-shared-contracts.md`, раздел `Canonical contract v1`, для общих domain и wire contracts.
5. Resolved implementation contract конкретного подпроекта.
6. Ранние обзорные разделы исходных файлов — только если они не расходятся с источниками выше.

`docs/input-audit.md` — исторический аудит и журнал обнаруженных проблем. Его
historical findings не являются текущими implementation rules. В текущий
контракт попадают только решения из его Decision log, которые уже отражены в
подтверждённых источниках выше.

### Resolved decisions, зафиксированные для реализации

- Transport: HTTP используется только для create, public coarse room status,
  join, reconnect, health и ready. После HTTP bootstrap все room mutations
  проходят через один последовательный WSS command loop.
- Bootstrap: первым WSS application message является `room:join` или
  `room:reconnect`; до успеха обычные команды получают `BOOTSTRAP_REQUIRED`,
  повторный bootstrap — `ALREADY_BOOTSTRAPPED`.
- Reservation: `create`, `join` и `reconnect` создают provisional reservation
  TTL 30 секунд; первый успешный WSS bootstrap завершает reservation.
- Reconnect: server-side acceptance window — 60 секунд; cryptographic
  reconnect token TTL 30 минут не расширяет её, а client retry deadline 90
  секунд не меняет server-side boundary.
- Room lifecycle: `grace_expired` — только participant-level состояние. Valid
  room close reasons: `host_end`, `last_participant_left`, `max_duration`,
  `shutdown`, `provider_failure`.
- Media: после успешного bootstrap backend отправляет отдельное WSS-событие
  `media:bootstrap` с `iceServers`, `appId` и publish/receive SFU session data;
  App Secret и TURN API token остаются backend-only.
- Render: `render.yaml` в repository root — source of truth для Static Site и
  Web Service; отдельные service roots не используются, secrets хранятся
  только в Render Environment.
- Terminal routing: terminal states остаются внутри `/room/:roomId`; отдельный
  `/ended` route не создаётся.
- Join rate limit: текущий контракт — 3 попытки за 60 секунд по ключу
  `roomId + source IP + inviteCredential hash`.

### Historical audit findings, не являющиеся контрактом

- Формулировка `join=10/10m per room+participant` из исторического раздела
  противоречий `docs/input-audit.md` — устаревший audit finding. Она не должна
  использоваться для реализации и superseded текущим join rate limit выше.
- Остальные ранние противоречия, неполные формулировки и generic examples из
  `docs/input-audit.md` остаются материалом аудита, пока не закреплены как
  resolved decisions в нормативных источниках.

### Запрещённые изменения без отдельного архитектурного решения

- Не добавлять HTTP mutation endpoints после bootstrap и не обходить единый
  последовательный WSS command loop.
- Не менять обязательный первый WSS command, bootstrap gate или ошибки
  `BOOTSTRAP_REQUIRED`/`ALREADY_BOOTSTRAPPED`.
- Не менять окна 30s reservation, 60s server reconnect и 90s client retry
  deadline, а также не трактовать 30-minute token TTL как server grace.
- Не превращать `grace_expired` в room-level close reason и не добавлять
  причины закрытия комнаты вне зафиксированного списка.
- Не передавать media provider secrets в browser и не заменять отдельное
  WSS-событие `media:bootstrap` HTTP-ответом.
- Не менять repository root/`render.yaml` contract и не вводить отдельные
  Render service roots.
- Не создавать отдельный `/ended` route или tombstone для завершённых комнат.
- Не выбирать молча новый provider, transport, room lifecycle или другую
  implementation choice. Release checkpoint или vendor uncertainty не дают
  права на такую замену; при расхождении нужно остановить соответствующую
  фазу и зарегистрировать отдельное архитектурное изменение.

## Правила пакетного менеджера

- Для монорепозитория используется только `pnpm`.
- Рабочая версия MVP: `pnpm 12.28.0`.
- После создания корневого `package.json` в нём обязательно указывается:
  `"packageManager": "pnpm@12.28.0"`.
- Единственный корневой lock-файл — `pnpm-lock.yaml`.
- Не создавать и не коммитить `package-lock.json`, `npm-shrinkwrap.json` или
  `yarn.lock`.
- Команды установки, фильтрации, проверки и сборки запускаются из корня
  репозитория через `pnpm`. Не смешивать `npm install`, `yarn install` и
  `pnpm install` в одной рабочей копии.
- Само наличие pnpm на ноутбуке не является частью исходного проекта; его
  локальная установка выполняется один раз до запуска задач, использующих
  workspace-команды.

## Жёсткие инварианты

- HTTP используется только для create, public coarse status, join, reconnect,
  health и ready.
- Room mutations после bootstrap проходят через один последовательный WSS loop.
- Первое WSS-сообщение — room:join или room:reconnect.
- До bootstrap обычные команды получают BOOTSTRAP_REQUIRED.
- Повторный bootstrap получает ALREADY_BOOTSTRAPPED.
- Provisional reservation действует 30 секунд.
- `create`, `join` и `reconnect` создают provisional reservation; первый
  успешный WSS bootstrap завершает её.
- Reconnect принимается сервером только 60 секунд.
- Client retry deadline 90 секунд не расширяет server grace period.
- grace_expired не является room-level close reason.
- Valid room close reasons: host_end, last_participant_left, max_duration,
  shutdown, provider_failure.
- После cleanup room удаляется без tombstone, старый и неизвестный roomId
  получают ROOM_NOT_FOUND.
- media:bootstrap отправляется отдельным WSS-событием после успешного bootstrap.
- `media:bootstrap` содержит `iceServers`, `appId` и publish/receive SFU
  session data; App Secret и TURN API token остаются backend-only.
- App ID не является секретом; App Secret и TURN API token не попадают в browser.
- render.yaml в корне — source of truth для обоих Render-сервисов.
- Render Static Site и Web Service используют repository root.
- Terminal states находятся внутри /room/:roomId; отдельный /ended route не создаётся.
- Entity IDs — UUIDv4; credentials — отдельные 32-байтовые random base64url values.

## Фаза 0 — подготовка и управление работой

### OTHER / SHARED / QA

- [x] O-001 — зафиксировать source of truth и запрещённые изменения.
  Зависимости: нет.
  Критерий: текущие решения отделены от исторических audit findings; старый
  `join=10/10m` явно помечен устаревшим finding; invariants и запреты перечислены.
- [x] O-002 — создать tracking/handoff-процесс.
  Зависимости: O-001.
  Критерий: для каждой задачи есть status, owner, files, checks, blockers и next Task ID;
  текущий status хранится в `docs/agent/TASK_TRACKING.md`.
- [x] O-003 — создать shared contracts package и wire schemas.
  Зависимости: O-001, O-002.
  Критерий: IDs, tokens, room model, commands, events и nested errors описаны единообразно.
- [ ] O-004 — создать contract fixtures и deterministic clocks.
  Зависимости: O-003, BE-001, BE-005.
  Критерий: воспроизводимо проверяются 30s reservation, 60s grace, 15s lease и 2h room duration.
- [ ] O-005 — реализовать integration/E2E acceptance suite.
  Зависимости: backend, frontend, media и operations tasks.
  Критерий: каждая обязательная acceptance row имеет pass/fail artifact.
- [ ] O-006 — выполнить release audit и handoff.
  Зависимости: все остальные задачи.
  Критерий: нет незарегистрированных BLOCKED задач, release gate пройден.

## Фаза 1 — backend

### Backend tasks

- [x] BE-001 — создать API package, runtime skeleton и config validation.
  Зависимости: OPS-001, O-003.
  Критерий: backend запускается на Render PORT и отказывает при invalid config.
- [ ] BE-002 — реализовать IDs, credentials, token hashing и error envelope.
  Зависимости: O-003, BE-001.
  Критерий: UUIDv4, CSPRNG credentials, HMAC-SHA-256, constant-time comparison,
  rotation и nested errors покрыты проверками.
- [ ] BE-003 — реализовать room store, participant model, occupancy и reservations.
  Зависимости: BE-002.
  Критерий: create/join/reconnect admission атомарны, TTL 30s освобождает capacity.
- [ ] BE-004 — реализовать HTTP bootstrap и read-only routes.
  Зависимости: BE-003.
  Критерий: утверждённые routes/status codes работают; snapshot, SFU data и secrets
  не выдаются до WSS bootstrap.
- [ ] BE-005 — реализовать WSS server, connection manager и bootstrap gate.
  Зависимости: BE-004.
  Критерий: принимается только первая room:join или room:reconnect; reservation
  завершается атомарно.
- [ ] BE-006 — реализовать command dispatcher, events, snapshot и sequence cutover.
  Зависимости: BE-005, O-003.
  Критерий: все mutations сериализованы по room, работают commandId, revisions,
  eventSequence, idempotency и snapshot replay.
- [ ] BE-007 — реализовать heartbeat, disconnect lifecycle и closeRoom.
  Зависимости: BE-006.
  Критерий: disconnect → temporarily_disconnected, grace expiry → left,
  closeRoom идемпотентен и выполняет cleanup.
- [ ] BE-008 — создать provider-neutral SFU interface и fake provider.
  Зависимости: O-003, BE-006.
  Критерий: fake provider моделирует success, partial success, stale session,
  401, 429 и 5xx.
- [ ] BE-009 — реализовать Cloudflare Realtime Connection API v1 adapter.
  Зависимости: BE-008.
  Критерий: sessions, tracks, update, close и renegotiate имеют безопасный error mapping.
- [ ] BE-010 — реализовать Cloudflare TURN credentials и ICE filtering.
  Зависимости: BE-001, BE-009.
  Критерий: TURN_CREDENTIAL_TTL=86400s, provider keys backend-only, browser получает
  только разрешённые iceServers.
- [ ] BE-011 — реализовать authorized media:bootstrap.
  Зависимости: BE-009, BE-010, BE-005.
  Критерий: одно WSS-событие содержит iceServers, appId и publish/receive data,
  но не содержит secrets.
- [ ] BE-012 — реализовать host transfer и deterministic host election.
  Зависимости: BE-006, BE-007.
  Критерий: manual transfer авторизован, limit 3/60s, election выбирает lowest
  joinedAt/participantId.
- [ ] BE-013 — реализовать screen-share lease и generation fencing.
  Зависимости: BE-006, BE-009.
  Критерий: idle → reserved → active → releasing → idle, stale release не очищает новый claim.
- [ ] BE-014 — реализовать chat, reactions и token-bucket rate limits.
  Зависимости: BE-006, O-003.
  Критерий: dedupe 24h, snapshot 100/256 KiB, safe plain text, reactions и explicit keys работают.
- [ ] BE-015 — реализовать reconnect и token/generation rotation.
  Зависимости: BE-002, BE-005, BE-007, BE-011.
  Критерий: reconnect принимается только до 60s, затем RECONNECT_EXPIRED; rotation атомарна.

## Фаза 2 — frontend

### Frontend tasks

- [x] FE-001 — создать web package, Vite shell и маршруты.
  Зависимости: OPS-001, O-003.
  Критерий: /, /room/:roomId и fallback/404 собираются; /ended и /connection-error routes отсутствуют.
- [ ] FE-002 — реализовать HTTP client, create/join flow и pre-join.
  Зависимости: BE-004, FE-001.
  Критерий: bootstrap/session data хранится только в session memory, WSS открывается после HTTP bootstrap.
- [ ] FE-003 — реализовать WSS client, command dispatcher и state stores.
  Зависимости: BE-005, BE-006, FE-002.
  Критерий: первый message — bootstrap; state обновляется по snapshot/revision/sequence.
- [ ] FE-004 — реализовать room UI, participant grid, controls и terminal states.
  Зависимости: FE-003.
  Критерий: ConnectionStatus, ReconnectOverlay и RoomEndedScreen работают внутри /room/:roomId.
- [ ] FE-005 — реализовать device manager и SFU media client.
  Зависимости: BE-011, BE-009, FE-003.
  Критерий: camera/microphone publish, remote subscribe, per-track failures и cleanup работают.
- [ ] FE-006 — реализовать screen-share и host controls.
  Зависимости: BE-012, BE-013, FE-005.
  Критерий: claim/release, picker cancellation, track.onended, transfer и permission errors работают.
- [ ] FE-007 — реализовать chat, reactions и reconnect UX.
  Зависимости: BE-014, BE-015, FE-003, FE-004.
  Критерий: dedupe, backoff, 60s server boundary, 90s client deadline и terminal UI работают.

## Фаза 3 — DevOps и эксплуатация

### DevOps tasks

- [x] OPS-001 — создать root workspace, scripts и package boundaries.
  Зависимости: O-001.
  Критерий: root install/typecheck/lint/build commands определены, в root
  package.json зафиксирован `packageManager: pnpm@12.28.0`, существует только
  pnpm lock-файл, apps/api, apps/web и packages/contracts обнаруживаются.
- [x] OPS-002 — создать render.yaml, env schema, health/readiness bindings.
  Зависимости: OPS-001, BE-001.
  Критерий: оба Render services используют repository root, secrets только в Render Environment.
- [ ] OPS-003 — реализовать structured logging, redaction и observability.
  Зависимости: BE-001, BE-006, FE-001.
  Критерий: token/invite/App Secret/TURN token/public IP redaction проверен.
- [ ] OPS-004 — реализовать shutdown, readiness, quota breaker и runbooks.
  Зависимости: BE-007, BE-009, OPS-002.
  Критерий: SIGTERM, provider failure, Render restart, 70% alert, 90% breaker и
  503 CAPACITY_LIMITED описаны и проверены.
- [ ] OPS-005 — настроить quality gates, browser matrix и network profiles.
  Зависимости: OPS-001, O-004.
  Критерий: Chromium/Firefox/Safari smoke и direct/UDP-blocked/TURN-forced/offline/VPN profiles определены.
- [ ] OPS-006 — провести deployment smoke, rollback и release handoff.
  Зависимости: все backend/frontend/DevOps/QA задачи.
  Критерий: deploy, health, ready, WSS bootstrap, state loss, rollback и redaction проходят gate.

## Порядок зависимостей

Dependency graph:

O-001 → O-002 → OPS-001 → O-003
                   ├─ BE-001 → BE-002 → BE-003 → BE-004
                   ├─ FE-001
                   └─ OPS-002

BE-004 → BE-005 → BE-006 → BE-007
                         ├─ BE-008 → BE-009 → BE-010 → BE-011 → FE-005
                         ├─ BE-012 → FE-006
                         ├─ BE-013 → FE-006
                         ├─ BE-014 → FE-007
                         └─ BE-015 → FE-007

O-004 → O-005 → OPS-003 → OPS-004 → OPS-005 → OPS-006 → O-006

Параллельная работа допустима только при непересекающихся файлах и после фиксации
shared contracts. packages/contracts, render.yaml, room lifecycle и command
dispatcher редактирует только один основной агент.
