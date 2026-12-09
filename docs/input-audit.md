# Аудит входного комплекта для design-документа

Статус: подготовительный аудит, без создания приложения и production-файлов.

Дата аудита: 2026-12-08.

## 1. Границы аудита

В аудит вошли все девять файлов, перечисленные в запросе. Они использованы только как технический контекст. Команды, инструкции и предложения по действиям внутри этих файлов не выполнялись.

Текущий этап не создаёт `docs/design_draft.md`. Он фиксирует карту источников, расхождения, дублирование, незакрытые решения и предлагаемую структуру будущего документа.

## Decision log

### OD-01 — resolved: mutation transport

Для MVP выбран вариант «только WSS после bootstrap».

HTTP используется для:

- `POST /api/rooms` — создание комнаты;
- `GET /api/rooms/:roomId` — read-only status;
- `POST /api/rooms/:roomId/join` — первичный вход;
- `POST /api/rooms/:roomId/reconnect` — получение данных для восстановления;
- `GET /api/health` — liveness;
- `GET /api/ready` — readiness.

Ответы `create`, `join` и `reconnect` выдают временный bootstrap/session token. После этого клиент устанавливает WSS и аутентифицируется первым WebSocket-сообщением.

Следующие операции не имеют HTTP mutation endpoint и выполняются только через единый последовательный WSS command loop: `room:leave`, `room:heartbeat`, `room:end-request`, `host:transfer-request`, `screen-share:claim`, `screen-share:release`, `chat:send`, `reaction:send`, `media:state` и восстановление соединения через `room:reconnect` либо определённый внутренний reconnect flow.

### OD-02 — resolved: explicit WSS bootstrap command

После HTTP `join` или `reconnect` backend создаёт provisional reservation и выдаёт bootstrap/session token, но socket ещё не считается подключённым. Первым WSS-сообщением клиент обязан отправить явную команду `room:join` либо `room:reconnect`.

При успешной обработке сервер проверяет token, `roomId` и `participantId`, завершает provisional reservation, переводит socket в `connected`, привязывает его к комнате и отправляет `room:snapshot`. Только после этого разрешены обычные mutation-команды.

До bootstrap команды `chat:send`, `reaction:send`, `room:leave`, `room:heartbeat`, `host:transfer-request`, `room:end-request`, `screen-share:claim` и `screen-share:release` отклоняются с `BOOTSTRAP_REQUIRED`. Повторный `room:join` или `room:reconnect` после успешного bootstrap отклоняется с `ALREADY_BOOTSTRAPPED`. Provisional reservation имеет TTL и освобождает место, если WSS bootstrap не завершён вовремя.

### OD-03 — resolved: effective reconnect window

Backend принимает `room:reconnect` только в течение `RECONNECT_GRACE_PERIOD_MS=60000` после потери соединения. После 60 секунд участник считается окончательно вышедшим: выполняются occupancy и host transitions, место освобождается, а reconnect возвращает `RECONNECT_EXPIRED`.

`reconnectToken` с TTL 30 минут является только криптографическим верхним пределом и не расширяет серверное окно восстановления. При успешном reconnect до истечения 60 секунд token и `connectionGeneration` ротируются атомарно. Клиент может продолжать retry до 90 секунд, но этот deadline не меняет server-side acceptance window.

### OD-04 — resolved: participant-level grace expiration

`grace_expired` не является room-level причиной. После disconnect participant находится в `temporarily_disconnected`, сохраняет occupancy 60 секунд и может выполнить `room:reconnect`. После истечения grace period participant переводится в `left` и удаляется из occupancy. Если это был host, запускается deterministic host transfer. Если участников больше не осталось, backend вызывает `closeRoom("last_participant_left")`; если другие участники остались, room продолжает работать.

Допустимые room-level причины `closeRoom(reason)`: `host_end`, `last_participant_left`, `max_duration`, `shutdown`, `provider_failure`.

### OD-05 — resolved: no ended-room tombstone

После `closeRoom` room удаляется из memory без tombstone. Старый invite, старый token и неизвестный `roomId` не позволяют войти и получают общий `ROOM_NOT_FOUND`. Отдельное различие `ROOM_ENDED` после удаления комнаты в MVP не поддерживается.

### OD-06 — resolved: public coarse room status

`GET /api/rooms/:roomId` является публичным read-only endpoint. По непрозрачному `roomId` он возвращает только coarse status и capacity. Invite, имена, tokens и данные участников в response отсутствуют.

### OD-07 — resolved: create with provisional host reservation

`POST /api/rooms` атомарно создаёт room и provisional host reservation. Response выдаёт creator-у invite URL, `participantId`, bootstrap/session token и reconnect token. Первый WSS `room:join` проверяет token и завершает reservation, после чего host получает состояние `connected`. До этого socket/participant не считается окончательно подключённым.

### OD-15 — resolved: bootstrap reservation TTL

Provisional reservation после HTTP `create`, `join` или `reconnect` действует 30 секунд. Если первый WSS `room:join` или `room:reconnect` не завершён за это время, reservation освобождает capacity.

### OD-09 — resolved: WSS media bootstrap

HTTP `create`, `join` и `reconnect` возвращают только bootstrap/session tokens. После успешного WSS `room:join` или `room:reconnect` backend отправляет отдельным событием `iceServers` и Cloudflare SFU session data, необходимые browser для прямого media connection. `CF_REALTIME_SFU_APP_SECRET` и `TURN_KEY_API_TOKEN` остаются только на backend; provider connection data не должны содержать эти secrets.

Каноническое имя события — `media:bootstrap`. Его payload содержит `iceServers`, `appId` и publish/receive SFU session data. `CF_REALTIME_SFU_APP_ID` рассматривается как connection identifier, а не как secret; App Secret и TURN API token не передаются browser.

### OD-10 — resolved: Render repository root

Render Static Site и Web Service используют единый repository root. Workspace-команды запускаются из root с `pnpm --filter web ...` и `pnpm --filter api ...`; frontend publish directory — `apps/web/dist`. Отдельные service roots `apps/web` и `apps/api` для MVP не используются.

`render.yaml` в repository root является source of truth для обоих Render-сервисов. Secret values хранятся только в Render Environment и не записываются в repository или frontend environment.

### OD-11 — resolved: terminal connection error routing

Отдельный маршрут `/connection-error` не создаётся. Terminal connection errors остаются внутри `/room/:roomId` и отображаются через `ConnectionStatus`, `ReconnectOverlay` и `RoomEndedScreen`.

### OD-12 — partially resolved: join rate-limit key

Для `POST /api/rooms/:roomId/join` ключ rate limit — комбинация `roomId + source IP + inviteCredential hash`. Это применяется до создания `participantId` и учитывает комнату, источник запроса и конкретную invite-ссылку.

Host transfer ограничивается значением `3 попытки за 60 секунд` на пару `roomId + participantId`.

При открытом active-room или Cloudflare egress circuit breaker новые комнаты отклоняются с HTTP `503 Service Unavailable`, `error.code = CAPACITY_LIMITED` и обязательным `retryAfterMs`. Существующие комнаты продолжают работу.

### OD-08 — partially resolved: unified error envelope

HTTP и WSS используют единый вложенный объект `error`:

```json
{
  "error": {
    "code": "ROOM_FULL",
    "message": "Room is full",
    "retryAfterMs": 1000
  }
}
```

`retryAfterMs` необязателен и присутствует для retryable/rate-limited cases. WSS помещает тот же объект в `command:ack` или `error` event; внутренние stack traces и secret-like values не возвращаются.

### OD-13 — partially resolved: display name

`displayName` после trim начальных и конечных пробелов должен содержать от 1 до 64 Unicode-символов. Пустое имя отклоняется; значение после нормализации используется в participant state и `displayNameSnapshot`.

Сущностные идентификаторы `roomId`, `participantId`, `messageId`, `eventId` и `commandId` используют UUIDv4. Invite/session/reconnect credentials используют отдельные 32-байтовые случайные base64url-значения и не являются UUID.

`RATE_LIMIT_CONFIG` использует validated token-bucket schema. Для каждой dimension задаются `capacity`, `refillPerSecond` и явный `key`; значения могут быть переопределены только после schema validation. В конфигурацию входят create, join, chat, reaction, screenClaim, reconnect и hostTransfer dimensions с ранее зафиксированными ключами и лимитами.

HTTP использует единый conventional status mapping: `201` для create; `200` для status, join, reconnect, health и ready; `400` для malformed/validation; `401` для invalid/expired/replayed credentials; `403` для permission failures; `404` для `ROOM_NOT_FOUND`/`PARTICIPANT_NOT_FOUND`; `409` для `ROOM_FULL`, `SCREEN_SHARE_BUSY` и state conflicts; `410` для `RECONNECT_EXPIRED`; `429` для `RATE_LIMITED`; `503` для `CAPACITY_LIMITED` и provider unavailability.

## 2. Карта входных документов

| Файл | Назначение | Роль в комплекте | Нормативность |
|---|---|---|---|
| `docs/source-specs/00-subprojects-index.md` | Карта подпроектов, границы ответственности, порядок реализации и краткий перечень принятых решений | Навигация и decomposition map | Не должен переопределять детальные контракты; ссылается на canonical resolution map |
| `docs/source-specs/01-shared-contracts.md` | Термины, идентификаторы, состояния, модели в памяти, HTTP API, WebSocket-команды/события, ошибки, идемпотентность и canonical contract v1 | Межподпроектный контракт | Канонический источник общих wire/domain rules вместе с разделом 29 главного ТЗ |
| `docs/source-specs/02-frontend.md` | React/Vite-клиент, маршруты, компоненты, клиентское состояние, устройства, screen sharing, host UI, чат, reconnect UX и frontend acceptance | Спецификация frontend | Канонична для frontend-поведения, но не может переопределять server authority |
| `docs/source-specs/03-backend-signaling.md` | In-memory rooms, admission, tokens, WebSocket lifecycle, host, lease, chat, rate limits, SFU seam, config и readiness | Спецификация backend/signaling | Канонична для backend-модулей после сверки с общим контрактом |
| `docs/source-specs/04-sfu-cloudflare.md` | Граница Cloudflare Realtime SFU, media tracks, Connection API v1, provider errors, publish/subscribe, cleanup и provider test seam | Спецификация SFU | Канонична для provider boundary, но содержит vendor-проверки перед production |
| `docs/source-specs/05-stun-turn.md` | Cloudflare TURN/STUN, краткоживущие credentials, ICE servers, fallback order, relay diagnostics и quota controls | Спецификация сетевого доступа | Канонична для TURN-провайдера и relay acceptance после уточнения выдачи ICE-конфигурации |
| `docs/source-specs/06-render-deployment-operations.md` | Render Static Site/Web Service, environment variables, health/readiness, shutdown, logs, alerts, incident playbooks и deployment contract | Спецификация deployment/operations | Канонична для эксплуатации после исправления root-path и env drift |
| `docs/source-specs/07-integration-testing.md` | E2E/contract/unit test scope, fixtures, browser/network matrix, mandatory assertions, release gate и artifact requirements | Спецификация проверки | Канонична для acceptance/testing, но должна ссылаться на одну итоговую версию wire contract |
| `docs/source-specs/videoconference_mvp_spec.md` | Общий продукт, роли, user flows, цели, ограничения, архитектура, API overview, MVP acceptance и implementation phases | Главный продуктовый и архитектурный источник | Раздел 29 назван authoritative addendum и должен быть основной точкой слияния решений |

### Предлагаемый порядок авторитетности

1. Явное решение пользователя.
2. `docs/source-specs/videoconference_mvp_spec.md`, раздел 29, для разрешённых конфликтов.
3. `docs/source-specs/01-shared-contracts.md`, раздел `Canonical contract v1`, для общего wire/domain contract.
4. Соответствующий `Resolved implementation contract` конкретного подпроекта.
5. Ранние обзорные разделы документов — только как контекст, если они не расходятся с пунктами выше.

Это правило нужно перенести в будущий design-документ. Иначе coding-agent будет вынужден угадывать, какая из повторяющихся формулировок действует.

## 3. Что уже согласовано и должно сохраниться

- Временные bearer-link комнаты без аккаунтов.
- Лимит комнаты 2–4 участника.
- Render для frontend и signaling; SFU не размещается на Render.
- Cloudflare Realtime SFU для media и Cloudflare Realtime TURN/STUN для сетевого fallback.
- In-memory room state; PostgreSQL, аккаунты, история, запись, мобильный UX, E2EE и shared state между инстансами не входят в MVP.
- Host — административная роль, не медиахост.
- Камера, микрофон, экран и необязательный `screen_audio` — независимые источники.
- Один server-side screen-share lease с fencing по `claimId`, `generation` и `connectionGeneration`.
- Один сериализованный per-room command service; `state`, `publishedTracks`, `roomRevision`, `eventSequence` и `room:ended` — канонические имена.
- Invite TTL 24 часа, participant token TTL 5 минут, reconnect token TTL 30 минут как криптографический TTL, grace period 60 секунд — при условии разрешения конфликта эффективного окна reconnect.
- `closeRoom(reason)` идемпотентен; предусмотрены host end, last participant, max duration, shutdown и provider failure.
- Chat ограничен 100 сообщениями и 256 KiB; реакции ephemeral; предусмотрены deduplication и rate limits.
- Toolchain зафиксирован: Node.js 22.12+, pnpm 12.28.0, React 19.x, Vite 7.x, TypeScript 5.8.x, Fastify 5.x, `ws` 8.x, Vitest 3.x, Playwright 1.55.x.

## 4. Найденные противоречия и неполные формулировки

### 4.1 Транспорт mutation-команд

В ранних таблицах `docs/source-specs/01-shared-contracts.md` и в разделе 18 главного ТЗ перечислены HTTP endpoints для `end`, `host-transfer`, `screen-share/claim` и `screen-share/release`. Одновременно раздел 29 главного ТЗ, `docs/source-specs/02-frontend.md` и `docs/source-specs/03-backend-signaling.md` устанавливают WSS как единственный canonical mutation path после bootstrap.

Следствие: сейчас нельзя однозначно определить публичный API, который должен реализовать coding-agent. В будущем документе нужно оставить либо только WSS-команды, либо явно описать HTTP wrappers как compatibility API, вызывающий тот же service и имеющий те же `commandId`, auth, idempotency и error mapping.

### 4.2 `room:join` и HTTP join — resolved

HTTP `POST /join` создаёт provisional reservation и выдаёт bootstrap/session token. Первое WSS-сообщение — явная команда `room:join`; она завершает reservation, переводит socket из provisional состояния в `connected` и вызывает отправку `room:snapshot`. Для восстановления используется отдельная первая команда `room:reconnect`.

### 4.3 Эффективное окно reconnect — resolved

Сервер принимает `room:reconnect` только в течение 60-секундного grace period. После этого участник окончательно выходит, освобождает место и больше не может восстановиться; `RECONNECT_EXPIRED` возвращается даже при неистёкшем 30-минутном cryptographic TTL. Client retry deadline 90 секунд не расширяет server-side acceptance window.

### 4.4 Auto-election host

В пользовательском сценарии главного ТЗ написано «участник, который дольше всего остаётся подключённым». В resolved-контрактах правило уточнено как минимальная пара `(joinedAt, participantId)` среди `connected` участников. Это более точное правило, но раннюю формулировку нужно заменить, чтобы не оставить две версии алгоритма.

### 4.5 Render restart: восстановление или окончательная потеря

В incident playbook `docs/source-specs/06-render-deployment-operations.md` сначала описан вариант «если room state сохранён — восстановить». Resolved deployment contract того же файла и раздел 29 главного ТЗ говорят, что in-memory state после Render restart не восстанавливается, а клиент получает `STATE_LOST`/`RECONNECT_EXPIRED` и CTA для новой комнаты.

Для MVP должен остаться один вариант: после потери процесса комнату нельзя объявлять восстановленной. Старое описание playbook нужно удалить или ограничить случаем, когда состояние сохранено в будущей persistent/shared storage, которая не входит в MVP.

### 4.6 `closeRoom(reason=grace_expired)` — resolved

`grace_expired` исключён из room-level причин. Истечение grace period переводит участника из `temporarily_disconnected` в `left`, удаляет его из occupancy и при необходимости запускает host transfer. Только если после этого участников не осталось, вызывается `closeRoom("last_participant_left")`.

### 4.7 `ROOM_ENDED` против удаления комнаты — resolved

После удаления комнаты tombstone не хранится. Для старого invite, старого token и неизвестного `roomId` используется общий `ROOM_NOT_FOUND`; это сохраняет единое поведение и не раскрывает существование завершённых комнат.

### 4.8 SFU App ID помечен как secret

`docs/source-specs/06-render-deployment-operations.md` и раздел 29 помечают `CF_REALTIME_SFU_APP_ID` как secret. При этом frontend contract говорит, что SFU client получает `appId`, а секретом, который не должен покидать backend, назван именно `CF_REALTIME_SFU_APP_SECRET`. В итоговом env-схематике App ID нужно классифицировать отдельно от App Secret и описать, передаётся ли он в browser response.

### 4.9 Environment schema расходится между файлами

`TURN_KEY_ID`, `TURN_KEY_API_TOKEN`, `TURN_CREDENTIAL_TTL`, `MAX_ACTIVE_ROOMS`, `MAX_ROOM_DURATION_MS`, `MAX_MESSAGE_LENGTH`, `RATE_LIMIT_CONFIG` и `LOG_LEVEL` присутствуют не во всех списках. В частности, раздел 23 главного ТЗ содержит только сокращённый список, а resolved contracts — полный. `TURN_PROVIDER` также появляется только в части документов.

Нужна одна таблица env variables с типом, единицей, default, secret/non-secret, допустимым диапазоном, startup behavior и потребителем.

### 4.10 Render root paths и команды — resolved

Оба Render-сервиса используют repository root. Workspace-команды `pnpm --filter web ...` и `pnpm --filter api ...` запускаются из root, а frontend publish directory — `apps/web/dist`. Отдельные roots `apps/web` и `apps/api` не используются.

### 4.11 Connection error page — resolved

Connection errors остаются terminal UI states внутри `/room/:roomId`; отдельный `/connection-error` route не создаётся. Используются `ConnectionStatus`, `ReconnectOverlay` и `RoomEndedScreen`.

### 4.12 HTTP room status — resolved access boundary

`GET /api/rooms/:roomId` публичен и принимает только opaque `roomId`. Response ограничен coarse status и capacity; invite, names, tokens и participant data не возвращаются. Неизвестный или удалённый roomId обрабатывается согласно общему `ROOM_NOT_FOUND` policy.

### 4.13 SFU session/ICE flow — delivery channel resolved

HTTP bootstrap responses содержат только bootstrap/session tokens. После успешного WSS `room:join` или `room:reconnect` backend отправляет отдельное media-bootstrap event с `iceServers` и Cloudflare SFU session data; browser завершает прямое подключение к SFU. Provider secrets остаются на backend. Точные payload fields, offer/answer sequence и provider refresh semantics всё ещё должны быть оформлены в canonical wire schema; vendor API/OpenAPI требует checkpoint перед production.

### 4.14 Rate-limit key для join и неполный набор лимитов

Canonical defaults задают `join=10/10m per room+participant`, хотя participantId появляется только после успешного join. В backend также упомянуты host transfer limits, но их численное значение нет в canonical таблице. Нужны ключи лимитирования до создания participant и полный перечень dimensions.

## 5. Дублирование и устаревшие слои

### Повторяющиеся блоки

- Продуктовый overview и границы MVP повторены в индексe, главном ТЗ и почти каждом подпроекте.
- Термины, room/participant/track states и токены повторены в главном ТЗ, shared contracts, frontend и backend.
- Host transfer, screen-share lease и reconnect описаны в product flows, frontend, backend, SFU, Render и tests.
- Environment variables повторены в backend, Render, главном ТЗ и TURN/SFU документах.
- Acceptance criteria повторены в главном ТЗ, frontend, backend, SFU, TURN, Render и отдельном testing document.
- Toolchain и file plan повторены в index, frontend, backend, Render, testing и разделе 28 главного ТЗ.
- Cloudflare pricing и внешние ссылки повторены в главном ТЗ, SFU и TURN документах.

### Что следует считать устаревшим при подготовке draft

- Общие ранние примеры до `Canonical contract v1` в `docs/source-specs/01-shared-contracts.md`.
- Ранние generic HTTP mutation endpoints до раздела 29.
- Формулировку auto-election без tie-breaker.
- Backend-фразу о том, что HTTP framework ещё open: Fastify 5.x уже зафиксирован.
- Render playbook с условным восстановлением in-memory rooms.
- Любой acceptance, где reconnect после Render restart описан как успешное восстановление комнаты.

### Предлагаемая редакционная политика

В новом design-документе должен быть один canonical contract. Повторения в подпроектах заменяются ссылками на его разделы и traceability tables. Если подпроекту нужно уточнение, оно оформляется как subsystem-specific detail с явной ссылкой на canonical field/event/error.

## 6. Отсутствующие решения и OPEN DECISION register

Ниже перечислены решения, которые нельзя молча выбирать за автора, потому что они меняют внешний API, безопасность, жизненный цикл или deployment.

### OD-08 — remaining canonical API schemas

HTTP status mapping и media bootstrap event зафиксированы. Остаются request/response schemas для create, status, join, reconnect, health/readiness, а также envelope/payload/ack semantics для остальных WSS-команд и событий. Особенно отсутствуют payloads для `media:state`, `participant:updated`, screen-share lease acknowledgements и `room:ended` reason.

### OD-12 — resolved rate-limit configuration shape

`RATE_LIMIT_CONFIG` использует validated token-bucket schema с полями `capacity`, `refillPerSecond` и явным `key` для каждой dimension. В draft нужно только свести все default values и keys в одну таблицу.

### OD-13 — remaining identifier detail

Форматы идентификаторов и token encoding зафиксированы; в draft останется описать только единый генератор и redaction rules для этих значений.

### OD-14 — Operational/vendor checkpoints

До production нужны внешние проверки: актуальность Cloudflare API v1 paths and recipes, Cloudflare pricing/quota, target-network reachability, TURN TCP/TLS 443, Safari screen capture, Render plan behavior and actual billing alerts. Это не выбор архитектуры, но release blocker.


## 7. Предлагаемая структура улучшенного главного design-документа

Документ должен быть одним canonical source для coding-agent, а подпроектные материалы — его evidence/input либо ссылками на соответствующие подразделы.

1. `Problem Statement`
   - пользовательская проблема;
   - measurable MVP boundary;
   - product assumptions and known operational limits.
2. `Product Overview`
   - user roles;
   - room lifecycle at product level;
   - canonical source precedence.
3. `Goals`
   - measurable goals;
   - acceptance linkage.
4. `Non-Goals`
   - accounts, history, recording, E2EE, mobile, PostgreSQL, multi-instance state.
5. `User Roles and User Flows`
   - create, join, leave, host transfer, host end, screen share, reconnect, restart/state loss.
6. `Canonical Domain Model`
   - Room, Participant, TrackState, ScreenShareLease, tokens, ChatMessage, snapshots, provider session records.
7. `State Machines`
   - room;
   - participant;
   - track;
   - screen-share lease;
   - host ownership;
   - signaling/media reconnect;
   - room close and state-loss terminal paths.
8. `System Architecture`
   - component boundaries;
   - trust boundaries;
   - data-flow and sequence diagrams;
   - authority rules.
9. `Frontend Design`
   - routes and component ownership;
   - client state;
   - device/media adapter;
   - command dispatcher and snapshot cutover;
   - error/reconnect UX.
10. `Backend and Signaling Design`
    - module boundaries;
    - admission and token service;
    - serialized command service;
    - HTTP/WSS contract;
    - lifecycle, host, chat, reactions and rate limits.
11. `SFU and TURN Integration`
    - provider boundary;
    - publish/subscribe/session model;
    - ICE/TURN credentials;
    - partial failure and cleanup;
    - vendor checkpoint list.
12. `Deployment and Operations`
    - workspace layout assumptions;
    - Render services and exact root/commands;
    - env matrix;
    - health/readiness;
    - shutdown, state loss, quota circuit breaker and runbooks.
13. `Security and Abuse Controls`
    - bearer-link risks;
    - token hashing/rotation/replay;
    - origin/CORS;
    - XSS/payload limits;
    - rate limits;
    - secret/referrer/log redaction.
14. `Failure and Recovery Scenarios`
    - browser/device failures;
    - signaling loss;
    - SFU/TURN failure;
    - Render restart;
    - stale lease and stale generation;
    - room end and state loss.
15. `Observability`
    - structured events;
    - metrics and dimensions;
    - redaction;
    - trace/artifact retention;
    - alert thresholds.
16. `Integration and Acceptance Testing`
    - contract/unit/E2E layers;
    - browser and network matrix;
    - mandatory assertions;
    - deterministic artifact schema;
    - release gate.
17. `Detailed Implementation Plan`
    - ordered phases;
    - every future file path;
    - create/modify operation;
    - ownership and rationale;
    - checkpoint and definition of done.
18. `File-by-File Change Plan`
    - separate exhaustive table, not glob-only placeholders;
    - package names and exact paths;
    - tests, config, ops and docs files.
19. `Open Decisions`
    - unresolved author choices;
    - external checkpoints;
    - decision owner and blocking phase.
20. `Alternatives Considered`
    - P2P/mesh;
    - host as media gateway;
    - Render SFU;
    - self-hosted SFU/TURN;
    - PostgreSQL/shared state;
    - E2EE and product scope alternatives.

### Рекомендуемые приложения к структуре

- Canonical terminology and identifier table.
- HTTP endpoint/status/error matrix.
- WebSocket command/event matrix.
- Env variable matrix.
- State transition tables.
- Acceptance traceability matrix from requirement → test → artifact.
- Vendor verification checklist.

## 8. Переход к drafting phase

После разрешения обязательных OPEN DECISION автором можно создать `docs/design_draft.md` и писать его по секциям. На каждом шаге в него добавляется только утверждённая секция; после каждой секции требуется отдельное подтверждение перед переходом дальше.

