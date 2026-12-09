# Временные видеоконференции по ссылке — Design Draft

* **Автор исходной идеи:** okoyannaya
* **Статус:** Draft
* **Дата:** 2026-12-08
* **Основание:** согласованный аудит исходных документов и решения автора по открытым вопросам

> Этот документ создаётся поэтапно. Текущий шаг содержит только раздел `Problem Statement`. Production-код, директории приложения и конфигурация проекта на этом этапе не создаются.

## 1. Problem Statement

Пользователю нужна временная видеоконференция, которую можно создать без регистрации и передать другим людям одной ссылкой. Сессия должна поддерживать 2–4 участников, независимые камеру и микрофон, отдельную демонстрацию экрана, текстовый чат и реакции.

Основная техническая проблема состоит в согласовании нескольких независимых состояний в условиях временной комнаты:

- backend должен быть источником доверия для доступа, capacity, host и screen-share lease;
- основное аудио и видео должны идти напрямую между browser и внешним SFU, а не через Render signaling backend;
- reconnect после краткого сетевого обрыва должен сохранить участника только в течение ограниченного 60-секундного grace period;
- потеря Render-инстанса должна завершаться явно, потому что room state хранится только в памяти и не восстанавливается после restart;
- все room mutations должны проходить через единый последовательный WebSocket command loop, чтобы host transfer, room end, screen-share arbitration, chat и participant lifecycle не расходились по порядку.

MVP решает эту задачу через bearer-link комнаты без аккаунтов: Render обслуживает frontend и signaling, Cloudflare Realtime SFU передаёт media, Cloudflare TURN/STUN обеспечивает сетевой fallback, а backend хранит временное состояние комнаты в памяти.

Измеримая граница успеха:

- четыре участника могут пройти create/join и media acceptance;
- пятый участник получает `ROOM_FULL`;
- одновременно активен только один screen-share lease;
- host может передать права или завершить комнату для всех;
- участник может восстановиться только до истечения 60-секундного server-side grace period;
- после `last_participant_left` или `host_end` старая ссылка не восстанавливает комнату;
- после Render restart клиент получает конечное состояние `STATE_LOST`/`RECONNECT_EXPIRED`, а не бесконечную попытку восстановления;
- секреты Cloudflare и TURN не попадают в browser response, bundle, логи или error bodies.

## 2. Product Overview

### 2.1 Продуктовая модель

Продукт — это временная web-комната, доступная по bearer-ссылке. Пользователь создаёт комнату без аккаунта, указывает отображаемое имя и максимальный размер комнаты `2`, `3` или `4`, после чего получает invite URL. Invite можно использовать для новых участников, пока комната активна и в ней есть свободное место.

Комната не является постоянным объектом. Её состояние, участники, активные публикации, screen-share lease и chat находятся в памяти одного backend-процесса. Комната завершается, когда host явно вызывает завершение, когда после удаления последнего участника не остаётся участников, когда достигается максимальная длительность, при shutdown процесса или при provider failure согласно lifecycle policy.

После удаления комнаты tombstone не сохраняется. Старый invite и неизвестный `roomId` обрабатываются одинаково и получают `ROOM_NOT_FOUND`.

### 2.2 Роли

#### Host

Host — административная роль комнаты, а не медиашлюз. Host может:

- передать права подключённому участнику;
- завершить комнату для всех;
- видеть актуальное состояние host role.

Host не передаёт через свой browser media других участников и не является источником доверия для room state.

#### Participant

Participant может:

- войти по invite URL, если комната активна и capacity не исчерпана;
- управлять собственной камерой и микрофоном независимо;
- запросить screen-share lease;
- отправлять chat messages и реакции;
- покинуть комнату;
- восстановить соединение только до истечения 60-секундного server-side grace period.

### 2.3 Основной пользовательский путь

1. Создатель вызывает `POST /api/rooms` и получает invite URL, provisional host reservation, `participantId`, bootstrap/session token и reconnect token.
2. Создатель открывает WSS и первым сообщением отправляет `room:join`.
3. Backend валидирует token и provisional reservation, переводит host в `connected` и отправляет `room:snapshot`.
4. Backend отправляет отдельное `media:bootstrap` с `iceServers`, `appId` и publish/receive SFU session data.
5. Создатель и последующие участники публикуют локальные tracks и подписываются на разрешённые удалённые tracks через Cloudflare Realtime SFU.
6. Все дальнейшие изменения комнаты проходят через единый последовательный WSS command loop.
7. При disconnect участник получает `temporarily_disconnected`, сохраняет место на 60 секунд и может выполнить `room:reconnect`.
8. После успешного reconnect backend ротирует token и `connectionGeneration`, отправляет новый snapshot и media bootstrap data.
9. После окончательного ухода последнего участника backend выполняет `closeRoom("last_participant_left")` и удаляет комнату.

### 2.4 HTTP и WSS boundary

HTTP используется только для bootstrap и служебных операций:

- `POST /api/rooms`;
- `GET /api/rooms/:roomId`;
- `POST /api/rooms/:roomId/join`;
- `POST /api/rooms/:roomId/reconnect`;
- `GET /api/health`;
- `GET /api/ready`.

После HTTP bootstrap все room mutations идут через WSS. Первой командой после открытия socket должна быть `room:join` или `room:reconnect`. До успешного bootstrap обычные команды отклоняются с `BOOTSTRAP_REQUIRED`; повторный bootstrap отклоняется с `ALREADY_BOOTSTRAPPED`.

### 2.5 Нормативные источники

Для реализации действует следующая иерархия:

1. Явные решения автора в текущем design draft.
2. Этот design draft после подтверждения соответствующего раздела.
3. `docs/source-specs/videoconference_mvp_spec.md`, раздел 29, для уже разрешённых конфликтов.
4. `docs/source-specs/01-shared-contracts.md`, раздел `Canonical contract v1`, для общих domain и wire contracts.
5. Resolved implementation contract конкретного подпроекта.
6. Ранние обзорные разделы исходных файлов — только если они не расходятся с источниками выше.

Если будущая реализация обнаружит расхождение, coding-agent не должен выбирать вариант молча: он должен сверить его с этой иерархией и зафиксированными open decisions.

## 3. Goals

### 3.1 Продуктовые цели

- Дать пользователю возможность создать временную комнату без регистрации и получить invite URL одним bootstrap flow.
- Поддержать комнаты с выбранным лимитом `2`, `3` или `4` участника.
- Дать участникам возможность подключаться по invite URL до достижения capacity.
- Обеспечить независимое управление камерой, микрофоном и screen sharing.
- Обеспечить передачу media через Cloudflare Realtime SFU без использования host browser как медиашлюза.
- Разрешить только один активный screen-share lease одновременно.
- Дать host возможность передать административные права подключённому участнику.
- Дать host возможность завершить комнату для всех участников.
- Доставлять chat messages и реакции подключённым участникам без сохранения после закрытия комнаты.

### 3.2 Технические цели

- Сделать backend источником доверия для room lifecycle, participant admission, host, screen-share lease, credentials и capacity.
- Использовать HTTP только для bootstrap/read-only operations, а все room mutations проводить через один последовательный WSS command loop.
- Завершать WSS bootstrap явной первой командой `room:join` или `room:reconnect`.
- Обеспечить atomic admission с provisional reservation TTL 30 секунд и не допускать превышения выбранного лимита комнаты.
- Принимать reconnect на сервере только в течение 60-секундного grace period; ротировать reconnect token и `connectionGeneration` атомарно.
- Обеспечить snapshot cutover, `roomRevision`, `eventSequence` и gap detection для согласованного восстановления client state.
- Реализовать server-side screen-share lease с состояниями `idle → reserved → active → releasing → idle` и fencing по claim/generation.
- Не передавать `CF_REALTIME_SFU_APP_SECRET` и `TURN_KEY_API_TOKEN` browser-клиенту, в bundle, логи или error bodies.
- Завершать и очищать provider tracks, timers, leases и token hashes при любом допустимом `closeRoom(reason)`.

### 3.3 Deployment и эксплуатационные цели

- Разместить frontend как Render Static Site, а backend/signaling как Render Free Web Service из единого repository root.
- Использовать `render.yaml` в корне репозитория как source of truth для обоих Render-сервисов.
- Хранить secret values только в Render Environment.
- Предоставить `/api/health` для liveness и `/api/ready` для readiness с безопасными ответами без secret data.
- Обеспечить понятные terminal states при Render restart и потере in-memory room state.
- Ограничить MVP resource envelope: максимум 2 активные комнаты на backend instance, 4 участника в комнате, 2 часа жизни комнаты, 100 chat messages/256 KiB и отсутствие записи.
- Обеспечить Cloudflare egress circuit breaker: alert на 70%, отказ новых комнат с `503`/`CAPACITY_LIMITED` и обязательным `retryAfterMs` на 90%, без скрытого отключения существующих комнат.

### 3.4 Цели проверки

MVP должен иметь детерминированные acceptance tests для следующих результатов:

- create/join на 2, 3 и 4 участника;
- отказ пятого участника с `ROOM_FULL` без изменения participant count;
- независимые camera/microphone tracks и отдельный screen track;
- отказ второго screen-share claim с `SCREEN_SHARE_BUSY`;
- ручной и автоматический host transfer;
- host end и `last_participant_left` cleanup;
- chat deduplication, bounded snapshot, XSS-safe rendering и rate limits;
- reconnect до 60 секунд и terminal `RECONNECT_EXPIRED` после этого окна;
- Render state loss без ложного восстановления комнаты;
- direct ICE, forced relay и TCP/TLS 443 fallback;
- отсутствие secret leakage и корректные health/readiness responses.

## 4. Non-Goals

Следующие возможности не входят в MVP и не должны появляться в реализации, acceptance criteria или deployment plan без отдельного изменения scope:

- регистрация пользователей, аккаунты, профили и постоянная authentication identity;
- PostgreSQL, Redis или другое persistent/shared storage для room state;
- восстановление комнаты после потери Render-инстанса;
- восстановление комнаты после выхода последнего участника;
- постоянная история комнат, chat history или доступ к сообщениям после закрытия комнаты;
- запись аудио/видео, replay, cloud recording и export media;
- полное E2EE поверх Cloudflare SFU;
- более четырёх участников в комнате;
- несколько одновременных screen sharers;
- автоматическое отключение камеры при screen sharing;
- передача основного audio/video через Render backend;
- использование browser host как media gateway или trusted authority;
- мобильный UX и release support для мобильных браузеров;
- полноценный mobile application;
- production-ready self-hosted SFU или coturn как параллельный provider;
- co-host roles и сложная RBAC-модель;
- файлы, изображения и rich content в чате;
- сохранение реакций после закрытия комнаты;
- публичные или анонимные каталоги комнат;
- одноразовые пароли, дополнительные invite policies и пользовательские ACL сверх bearer-link contract;
- высокая доступность, multi-instance signaling и горизонтальное масштабирование;
- гарантия непрерывности комнаты при Render restart;
- отдельный `/connection-error` route;
- HTTP mutation wrappers для host transfer, room end, screen-share и chat;
- произвольные SDK-интеграции Cloudflare вместо зафиксированной provider boundary без отдельной проверки;
- обещание, что Safari screen sharing и tab audio работают на уровне Chrome/Edge/Firefox;
- обещание unlimited или permanently free Cloudflare SFU/TURN usage.

Если будущая задача требует любой из этих возможностей, она должна быть оформлена как отдельное изменение архитектуры и scope, а не как неявное расширение текущего MVP.

## 5. User Roles and User Flows

### 5.1 Роли и доверенные действия

| Роль | Разрешённые действия | Источник доверия |
|---|---|---|
| Создатель комнаты | Создать room, получить invite URL, завершить WSS bootstrap как provisional host | Backend admission и bootstrap token |
| Host | Передать host role подключённому участнику, завершить room для всех, использовать обычные participant capabilities | `hostParticipantId` на backend |
| Participant | Подключиться по invite, публиковать свои tracks, подписываться на remote tracks, chat, reactions, screen-share claim, leave | Backend participant/session token и room membership |
| Render/Cloudflare provider | Обеспечивать transport и media routing | Не имеет права принимать product decisions о host, capacity или screen-share ownership |

Клиентская видимость кнопок не является авторизацией. Каждая host, room lifecycle и screen-share operation повторно проверяется backend в текущем serialized room command context.

### 5.2 Создание комнаты

**Given:** пользователь открыл `/`, backend принимает новые rooms и Cloudflare egress circuit breaker закрыт.

**When:** пользователь вводит `displayName` и выбирает `maxParticipants` со значением `2`, `3` или `4`, затем отправляет форму.

**Then:** frontend вызывает `POST /api/rooms`. Backend:

1. валидирует и нормализует `displayName`;
2. применяет create rate limit и проверяет `MAX_ACTIVE_ROOMS`/capacity circuit breaker;
3. создаёт UUIDv4 `roomId`;
4. генерирует invite credential и хранит только его HMAC-SHA-256 hash;
5. создаёт provisional host reservation и host participant identity;
6. выдаёт invite URL, `participantId`, bootstrap/session token и reconnect token;
7. возвращает HTTP `201` с единым error envelope только при ошибке.

Reservation действует 30 секунд. Комната ещё не считает host подключённым, пока browser не завершит WSS `room:join`.

### 5.3 Первичный вход по invite URL

**Given:** у пользователя есть `roomId` и invite credential из URL, room status coarse-check не вернул terminal error.

**When:** пользователь вводит нормализуемое `displayName` и frontend вызывает `POST /api/rooms/:roomId/join`.

**Then:** backend в одном per-room critical section:

1. проверяет room existence/status и invite hash;
2. проверяет join rate limit по `roomId + source IP + inviteCredential hash`;
3. проверяет capacity с учётом `joining`, `connected` и `temporarily_disconnected` участников и provisional reservations;
4. создаёт participant с состоянием `joining`;
5. выдаёт participant bootstrap/session token и reconnect token;
6. создаёт provisional reservation TTL 30 секунд;
7. возвращает HTTP `200` с токенами и participant identity.

Failed admission не расходует capacity. Старый, cross-room, replayed или expired credential отклоняется единым `error` object с соответствующим `code` и не создаёт participant.

### 5.4 WSS bootstrap

**Given:** browser получил bootstrap/session token через HTTP и открыл WSS.

**When:** первым сообщением отправлено `room:join` для первичного входа или `room:reconnect` для восстановления.

**Then:** backend:

1. проверяет token, `roomId`, `participantId` и connection generation;
2. проверяет и завершает provisional reservation;
3. отклоняет просроченную reservation или неверный token до перехода в `connected`;
4. привязывает socket к room и participant;
5. переводит participant в `connected`;
6. отправляет `room:snapshot`;
7. отправляет `media:bootstrap` с `iceServers`, `appId`, publish session data и receive session data;
8. начинает принимать обычные mutation-команды.

До завершения bootstrap обычные команды отклоняются с `BOOTSTRAP_REQUIRED`. Повторный `room:join` или `room:reconnect` после успешного bootstrap отклоняется с `ALREADY_BOOTSTRAPPED`.

### 5.5 Media setup

После `media:bootstrap` browser напрямую подключается к Cloudflare Realtime SFU. Backend не передаёт через себя основное audio/video.

1. Browser создаёт или восстанавливает publish/receive peer connections с provider data.
2. Локальные camera и microphone tracks публикуются независимо.
3. Screen track публикуется только после успешного screen-share claim.
4. Browser сообщает media state через WSS `media:state`.
5. Backend публикует только авторизованным участникам metadata доступных tracks.
6. Получатели подписываются на remote publications через receive session.
7. Частичный provider failure помечает только затронутый track как `failed`; остальные tracks продолжают работать.

### 5.6 Передача host

**Given:** отправитель имеет server-confirmed host role, target существует, находится в `connected` и room active.

**When:** host подтверждает действие и отправляет `host:transfer-request`.

**Then:** serialized command service проверяет `commandId`, authorization, current host, target state, rate limit `3 попытки за 60 секунд` на `roomId + participantId` и optional `expectedRoomRevision`. При успехе backend атомарно меняет `hostParticipantId`, обновляет роли и рассылает `host:changed` всем участникам.

Старый host немедленно становится обычным participant. Если target не подключён, room завершён или current host уже изменился, команда отклоняется без частичного изменения состояния.

### 5.7 Автоматическая передача host

**Given:** host находится в `temporarily_disconnected`.

**When:** 60-секундный grace period истёк без успешного `room:reconnect`.

**Then:** host переводится в `left`, удаляется из occupancy, а backend выбирает нового host среди `connected` участников по минимальной паре `(joinedAt, participantId)`. Всем участникам отправляется `host:changed`.

Если host успевает выполнить reconnect до истечения grace period, роль сохраняется. Если после удаления host участников не осталось, вызывается `closeRoom("last_participant_left")`.

### 5.8 Screen sharing

**Given:** participant connected, room active, текущий screen-share lease свободен.

**When:** participant отправляет `screen-share:claim`.

**Then:** backend атомарно создаёт lease `reserved` с `claimId`, generation, connection generation, reservation TTL 15 секунд и publication acknowledgement deadline 10 секунд. Только после положительного claim ack browser открывает `getDisplayMedia()`.

При успешной публикации screen track lease становится `active`, а участники получают screen-share start metadata. Picker cancel, permission denial, publish failure, timeout, explicit stop, `track.onended` и disconnect переводят matching lease в `releasing`; cleanup принимается только при совпадении `claimId + generation + connectionGeneration`.

Второй claim получает `SCREEN_SHARE_BUSY`. Камера не отключается автоматически. После reconnect прежний lease не наследуется: participant должен получить новый claim после новой media publication.

### 5.9 Chat и reactions

**Given:** participant прошёл WSS bootstrap.

**When:** participant отправляет `chat:send` с уникальным `clientMessageId` или `reaction:send` с enum `like | dislike | heart | eyes`.

**Then:** backend проверяет membership, payload size, rate limit и command idempotency. Chat message получает server `messageId`, `displayNameSnapshot`, timestamp и room revision, сохраняется только в bounded in-memory snapshot и доставляется подключённым участникам. Повторный `clientMessageId` возвращает исходный ack без дубликата.

Reactions доставляются как ephemeral events и не попадают в chat snapshot. Frontend отображает chat text как text, а не как HTML.

### 5.10 Leave и закрытие комнаты

**Explicit leave:** participant отправляет `room:leave`; backend освобождает его occupancy, закрывает его provider tracks, освобождает matching screen lease и рассылает `participant:left`. Если участников больше не осталось, backend вызывает `closeRoom("last_participant_left")`.

**Unexpected disconnect:** participant переходит в `temporarily_disconnected`, сохраняет occupancy 60 секунд и получает возможность `room:reconnect`. После истечения grace period participant переводится в `left`; если это был host, запускается auto-election.

**Host end:** host отправляет `room:end-request`; backend вызывает идемпотентный `closeRoom("host_end")`, переводит room через `ending`, отклоняет новые commands, рассылает `room:ended`, закрывает provider tracks, очищает timers/leases, отзывает token hashes и удаляет room.

### 5.11 Reconnect

**Given:** participant потерял signaling или media connection, но server-side grace period ещё не истёк.

**When:** frontend выполняет bounded retry с задержками `1, 2, 4, 8, 16, 30` секунд и full jitter, не более 6 попыток и с client deadline 90 секунд.

**Then:** frontend вызывает HTTP reconnect flow для получения bootstrap/session token, открывает новый WSS и первым сообщением отправляет `room:reconnect`. Backend принимает его только до 60 секунд после disconnect, атомарно ротирует reconnect token и `connectionGeneration`, возвращает snapshot через WSS и отправляет новый `media:bootstrap`.

Если server-side grace period истёк, backend возвращает `RECONNECT_EXPIRED`, даже если cryptographic token TTL 30 минут ещё не истёк. После успешного signaling restore frontend восстанавливает media: выполняет один ICE restart для live session или создаёт новые publish/receive sessions, republish-ит enabled local tracks, подписывается на актуальные publications и удаляет stale remote tracks.

### 5.12 Render restart и state loss

**Given:** Render process restart или replacement закрыл WSS и уничтожил in-memory room state.

**When:** frontend запускает reconnect flow.

**Then:** backend не восстанавливает прежнюю комнату. Reconnect завершается `STATE_LOST` или `RECONNECT_EXPIRED`, UI выходит из бесконечного retry и показывает terminal state с CTA для создания новой комнаты. Старая invite-ссылка не создаёт прежнее состояние автоматически.

## 6. Canonical Domain Model

### 6.1 Общие правила модели

- Все timestamps передаются как UTC ISO 8601.
- `roomId`, `participantId`, `messageId`, `eventId` и `commandId` — UUIDv4.
- Invite/session/reconnect credentials — отдельные 32-байтовые random base64url values; в памяти backend хранятся только HMAC-SHA-256 hashes, кроме краткого момента выпуска исходного response.
- Все room mutations сериализуются по `roomId`.
- `roomRevision` увеличивается на каждую принятую room mutation.
- `eventSequence` монотонно увеличивается в рамках room/process и входит в каждый ack/event.
- Client не считается источником доверия для `role`, capacity, room status или screen-share ownership.

### 6.2 Room

| Поле | Тип/значение | Назначение |
|---|---|---|
| `roomId` | UUIDv4 | Непредсказуемый публичный identifier |
| `inviteCredentialHash` | HMAC-SHA-256 hash | Проверка bearer invite; исходный credential не хранится |
| `status` | `active \| ending \| ended` | Жизненный цикл room |
| `maxParticipants` | `2 \| 3 \| 4` | Capacity, выбранная при создании |
| `hostParticipantId` | UUIDv4 | Текущий host |
| `screenShareLease` | `ScreenShareLease \| null` | Единственный server-side lease |
| `participants` | map UUID → `Participant` | Все provisional, connected и temporary-disconnected identities |
| `provisionalReservations` | map reservation → reservation record | 30-секундные HTTP-to-WSS reservations |
| `chatMessages` | bounded list of `ChatMessage` | До 100 сообщений и 256 KiB UTF-8 |
| `chatDedupe` | bounded map by `clientMessageId` | 24-часовая idempotency window |
| `roomRevision` | integer | Версия принятого room state |
| `eventSequence` | integer | Последовательность ack/event |
| `createdAt` | UTC timestamp | Время создания |
| `lastActivityAt` | UTC timestamp | Cleanup/observability |
| `maxDurationDeadline` | UTC timestamp | 2-часовой hard room lifetime |

`roomSecretHash` из ранних черновых моделей не является отдельным wire concept. Для invite admission используется `inviteCredentialHash`; внутренние provider/token hashes хранятся в соответствующих bounded records.

### 6.3 Participant

| Поле | Тип/значение | Назначение |
|---|---|---|
| `participantId` | UUIDv4 | Identity участника внутри room |
| `displayName` | 1–64 Unicode-символа | Нормализованное отображаемое имя |
| `role` | `host \| participant` | Server-assigned administrative role |
| `state` | `joining \| connected \| temporarily_disconnected \| left` | Lifecycle участника |
| `joinedAt` | UTC timestamp | Tie-breaker для deterministic host election |
| `lastHeartbeatAt` | UTC timestamp | Liveness |
| `connectionGeneration` | integer | Fencing stale token/socket/reconnect operations |
| `participantTokenHash` | hash record | Проверка текущего WSS bootstrap token |
| `reconnectTokenHash` | hash record | Проверка reconnect до grace expiry |
| `publishedTracks` | list of `TrackState` | Актуальные local publications |
| `publishSessionId` | provider session identifier | Backend-owned publish session |
| `receiveSessionId` | provider session identifier | Backend-owned receive session |
| `socketBinding` | internal socket reference или null | Active WSS binding; не попадает в snapshot |

Участники в состояниях `joining`, `connected` и `temporarily_disconnected` занимают capacity. `left` не занимает capacity и удаляется из active participant map после cleanup.

### 6.4 Provisional reservation

Reservation связывает HTTP bootstrap response с первым WSS message и не является полноценным connected participant state.

| Поле | Назначение |
|---|---|
| `reservationId` | UUIDv4 internal identifier |
| `roomId` / `participantId` | Binding reservation к room и participant |
| `kind` | `create_host \| join \| reconnect` |
| `tokenHash` | Hash bootstrap/session token |
| `createdAt` / `expiresAt` | TTL 30 секунд |
| `expectedConnectionGeneration` | Fencing stale WSS bootstrap |
| `state` | `reserved \| consumed \| expired \| cancelled` |

Failed HTTP admission does not create a reservation. Expired reservation releases capacity and invalidates its bootstrap token.

### 6.5 TrackState

| Поле | Тип/значение | Назначение |
|---|---|---|
| `publicationId` | provider/application identifier | Mapping публикации |
| `providerSessionId` | provider session identifier | Publish/receive ownership |
| `trackName` | `camera \| microphone \| screen \| screen_audio` | Каноническое имя track |
| `source` | `camera \| microphone \| screen \| screen_audio` | Application source |
| `enabled` | boolean | Желаемое состояние source |
| `state` | `unpublished \| publishing \| published \| muted \| failed` | Provider/application state |
| `generation` | integer | Fencing старой publication после reconnect |

Camera, microphone, screen и `screen_audio` независимы. Ошибка одной publication не переводит остальные в `failed`.

### 6.6 ScreenShareLease

Screen sharing контролируется server lease, а не boolean `isSharing`.

| Поле | Тип/значение | Назначение |
|---|---|---|
| `claimId` | UUIDv4 | Уникальная попытка claim/release |
| `generation` | integer | Защита от stale cleanup |
| `participantId` | UUIDv4 | Текущий owner |
| `connectionGeneration` | integer | Привязка lease к конкретному соединению |
| `trackNames` | `screen`, optional `screen_audio` | Publications, связанные с lease |
| `state` | `idle \| reserved \| active \| releasing` | Lease state machine |
| `reservedAt` | UTC timestamp | Начало reservation |
| `reservationExpiresAt` | UTC timestamp | TTL 15 секунд |
| `publicationAckDeadline` | UTC timestamp | 10 секунд на provider publication acknowledgement |

Cleanup может изменить lease только при совпадении `claimId + generation + connectionGeneration`. Reconnect не наследует active lease автоматически.

### 6.7 ChatMessage

| Поле | Назначение |
|---|---|
| `messageId` | Server UUIDv4 |
| `clientMessageId` | Client-generated dedupe identifier |
| `participantId` | Автор message |
| `displayNameSnapshot` | Имя в момент server acceptance |
| `text` | Plain text после validation; HTML не является разрешённым форматом |
| `createdAt` | UTC timestamp |
| `roomRevision` | Версия room state при acceptance |

Chat snapshot bounded: максимум 100 сообщений и 256 KiB UTF-8. При переполнении удаляются самые старые сообщения, `snapshot.truncated=true`. Reactions не являются `ChatMessage` и не сохраняются.

### 6.8 Provider session records

На participant создаются backend-owned publish и receive session records. `correlationId` используется только для диагностики; authoritative lookup выполняется по сохранённому provider `sessionId`.

Каждая session record содержит:

- `roomId` и `participantId`;
- `mediaGeneration`;
- `providerSessionId`;
- session role `publish` или `receive`;
- active track mappings;
- negotiation/connection state;
- cleanup state.

Application publication mapping строится по `roomId + participantId + mediaGeneration + trackName`; provider session ID не заменяет application identity.

### 6.9 RoomSnapshot

`room:snapshot` — atomic read model для client state и содержит:

```text
schemaVersion: 1
roomRevision
lastEventSequence
room: { roomId, status, maxParticipants, hostParticipantId }
participants: Participant[]
publications: TrackState[]
chat: { messages: ChatMessage[], truncated: boolean }
```

Snapshot не содержит invite credential, bootstrap token, reconnect token, App Secret, TURN key или internal socket references. Media connection data приходит отдельным `media:bootstrap` event.

### 6.10 Command и event envelope

Все WSS commands несут `commandId`, `type`, `roomId`, `participantId`, optional `clientMessageId`, optional `expectedRoomRevision` и `payload`. Каждый ack/event несёт `eventId`, `eventSequence`, `roomRevision`, `type`, `roomId`, optional `commandId`, UTC `createdAt` и `payload` либо единый вложенный `error`.

HTTP и WSS errors используют одинаковый вложенный объект:

```text
error: {
  code,
  message,
  retryAfterMs?: number
}

## 7. State Machines

### 7.1 Room state

```text
active ── closeRoom(reason) ──> ending ── cleanup complete ──> ended ──> removed
active ── last participant removed ──> closeRoom("last_participant_left")
active ── host end ──> closeRoom("host_end")
active ── max duration ──> closeRoom("max_duration")
active ── process shutdown ──> closeRoom("shutdown")
active ── provider failure ──> closeRoom("provider_failure")
```

Правила:

- только `active` принимает новые bootstrap reservations и обычные room commands;
- `ending` немедленно отклоняет новые commands и admission;
- в `ending` backend рассылает `room:ended`, закрывает provider tracks, очищает timers/leases, отзывает token hashes и завершает sockets;
- после cleanup room удаляется из memory без tombstone;
- повторный `closeRoom` безопасен и не выполняет cleanup второй раз;
- после удаления любой старый invite, token и неизвестный `roomId` получают `ROOM_NOT_FOUND`.

### 7.2 Participant state

```text
HTTP admission ──> joining
joining ── WSS room:join success ──> connected
joining ── reservation TTL 30s ──> removed
connected ── explicit room:leave ──> left ──> removed
connected ── socket/media loss ──> temporarily_disconnected
temporarily_disconnected ── room:reconnect before 60s ──> connected
temporarily_disconnected ── grace expiry ──> left ──> removed
```

Правила:

- `joining`, `connected` и `temporarily_disconnected` занимают capacity;
- `left` не занимает capacity;
- explicit leave не получает grace period;
- disconnect запускает один grace timer, повторные close/heartbeat events не создают дубликаты timers;
- grace expiry — participant-level transition, а не room-level close reason;
- если после удаления participant capacity становится свободной, новый join может пройти atomic admission;
- если удалённый participant был host, запускается auto-election среди `connected` participants;
- если участников не осталось, вызывается `closeRoom("last_participant_left")`.

### 7.3 Host ownership

Host role хранится только в `room.hostParticipantId` и не выводится из client state.

```text
participant connected as host
  ├─ manual host transfer ──> target participant becomes host
  ├─ host reconnect before 60s ──> same host role retained
  ├─ host leaves explicitly ──> manual/defined successor policy
  └─ host grace expires ──> deterministic auto-election
```

Manual transfer:

- source must equal current `hostParticipantId`;
- target must be an existing `connected` participant;
- room must be `active`;
- operation is serialized and fenced by current host/revision;
- old host becomes `participant`, target becomes `host`, and all clients receive `host:changed`.

Automatic transfer:

- runs only after host leaves or host grace period expires;
- chooses the connected participant with the lowest `(joinedAt, participantId)`;
- if no connected participant remains, the room closes only when no participants remain;
- a host reconnect before grace expiry cancels pending host transfer.

### 7.4 Track state

Each source has its own state machine:

```text
unpublished ── publish requested ──> publishing
publishing ── provider ack ──> published
published ── local mute/disable ──> muted
muted ── re-enable ──> published
published ── unpublish/stop ──> unpublished_after_stop ──> unpublished
publishing/published ── provider error ──> failed
failed ── explicit retry/new generation ──> publishing
```

`camera`, `microphone`, `screen` и `screen_audio` переходят независимо. Ошибка screen publication не отключает camera или microphone. После reconnect local enabled tracks получают новую publication generation, а stale remote tracks удаляются после snapshot/media reconciliation.

### 7.5 Screen-share lease

```text
idle ── valid claim ──> reserved
reserved ── publication ack ≤10s ──> active
reserved ── picker cancel/denial/failure ──> releasing
reserved ── reservation TTL 15s ──> releasing
active ── explicit stop/track.onended/disconnect ──> releasing
releasing ── fenced cleanup ──> idle
```

Guards and effects:

- claim succeeds only when no newer active/reserved lease exists;
- claim creates `claimId` and increments `generation`;
- browser opens `getDisplayMedia()` only after `reserved` ack;
- publication success within 10 seconds changes state to `active`;
- release/cleanup is accepted only when `claimId`, `generation` and `connectionGeneration` match;
- stale release is ignored and cannot clear a newer claim;
- `screen-share:started` is emitted only after active publication is confirmed;
- `screen-share:stopped` is emitted after release cleanup;
- reconnect does not carry the old lease into a new connection generation.

### 7.6 WSS bootstrap state

```text
socket_opened ── first room:join/room:reconnect valid ──> bootstrapped
socket_opened ── other command ──> error(BOOTSTRAP_REQUIRED)
socket_opened ── invalid/expired token ──> error(INVALID_TOKEN/TOKEN_EXPIRED)
bootstrapped ── room:join/room:reconnect ──> error(ALREADY_BOOTSTRAPPED)
bootstrapped ── ordinary command ──> active command processing
```

Successful bootstrap consumes the provisional reservation, binds socket to participant, sends `room:snapshot` and `media:bootstrap`, and starts heartbeat handling. A failed bootstrap does not move participant to `connected`.

### 7.7 Signaling and media reconnect

```text
connected
  └─ signaling/media loss
      └─ signaling_lost
          └─ retry schedule
              └─ reconnecting
                  └─ WSS room:reconnect accepted
                      └─ restoring_snapshot
                          └─ restoring_media
                              └─ connected
```

Terminal transitions:

```text
reconnecting ── server grace expired ──> reconnect_expired
reconnecting ── room removed/ended ──> room_ended or state_lost
restoring_snapshot ── sequence gap unresolved ──> fresh snapshot request
restoring_media ── provider session closed ──> new publish/receive sessions
```

Client retry delays are `1, 2, 4, 8, 16, 30` seconds with full jitter, no more than 6 attempts and a 90-second client deadline. The server accepts reconnect only before the 60-second grace expiry. One ICE restart is allowed for a live SFU session; a closed or expired session gets new sessions.

### 7.8 `closeRoom(reason)` state transition

The only valid room-level reasons are:

```text
host_end
last_participant_left
max_duration
shutdown
provider_failure
```

`grace_expired` is not a room-level reason. The terminator executes this ordered sequence:

1. acquire the per-room serialization boundary;
2. if room is already `ending` or removed, return the existing idempotent result;
3. change `active → ending`;
4. reject new commands and admissions;
5. emit `room:ended` with the close reason;
6. close provider tracks and peer-connection resources;
7. release screen-share lease and clear timers/reservations;
8. revoke invite, participant and reconnect token hashes;
9. close WSS sockets;
10. change `ending → ended` internally;
11. remove room from memory.

Cleanup failure is logged and included in observability, but it does not reopen the room or allow new commands.

## 8. System Architecture

### 8.1 Component topology

```text
                                      ┌──────────────────────────────┐
                                      │ Render Static Site            │
                                      │ React + TypeScript frontend   │
                                      │ apps/web/dist                 │
                                      └──────────────┬───────────────┘
                                                     │ HTTPS / WSS
                                                     ▼
┌──────────────────────┐                 ┌──────────────────────────────┐
│ Browser              │  HTTP bootstrap │ Render Free Web Service      │
│                      ├─────────────────>│ Node.js + Fastify + ws       │
│ - UI/state           │  WSS commands    │ HTTP bootstrap/read-only      │
│ - device capture     ├─────────────────>│ serialized room command loop │
│ - SFU media client   │                  │ in-memory room state          │
└──────────┬───────────┘                  │ token/host/lease/chat         │
           │                              │ Cloudflare API adapter        │
           │ direct WebRTC                 └──────────┬───────────────────┘
           │                                         │ HTTPS provider API
           ▼                                         ▼
┌──────────────────────┐                 ┌──────────────────────────────┐
│ Cloudflare Realtime  │                 │ Cloudflare Realtime          │
│ SFU media transport  │                 │ TURN/STUN credential API     │
│ publish/subscribe    │                 │ ICE server generation        │
└──────────────────────┘                 └──────────────────────────────┘
```

Render does not carry the primary media path. Browser connects to the SFU directly using provider connection data issued after successful WSS bootstrap. Backend remains the authority for application state and provider credentials.

### 8.2 Component responsibilities

| Component | Owns | Must not own |
|---|---|---|
| Browser frontend | UI state, local devices, WebSocket client, media adapter, rendering, retry UX | Host authority, capacity, screen-share ownership, room existence |
| Render Static Site | Delivery of frontend assets over HTTPS | Secrets, room state, signaling decisions |
| Render backend | HTTP bootstrap, WSS auth, room state, admission, lifecycle, host, lease, chat, reactions, rate limits, provider calls | Primary audio/video forwarding |
| In-memory room store | Active room aggregates and bounded ephemeral data | Persistent history or cross-instance recovery |
| SFU adapter | Cloudflare Connection API v1 calls, publish/subscribe session mapping, provider error mapping | Product permissions, host election, room capacity |
| Cloudflare SFU | WebRTC media transport and routing | Room lifecycle, host, invite validation, screen-share arbitration |
| Cloudflare TURN/STUN | ICE server data and relay transport | Room state, authorization, host permissions |
| `render.yaml` | Declarative Render service/build/start configuration | Secret values |

### 8.3 Trust boundaries

1. **Untrusted browser input:** display names, room IDs, invite credentials, bootstrap tokens, WSS commands, media state and chat/reaction payloads are validated on backend.
2. **Authenticated room session:** after WSS bootstrap, socket is bound to `(roomId, participantId, connectionGeneration)`; commands are still authorized per operation.
3. **Backend trusted boundary:** App Secret, TURN API token, token hashes and room state remain on Render backend.
4. **Provider boundary:** Cloudflare receives provider API requests and media connection data but does not receive application host/room policy as its source of truth.
5. **Public deployment boundary:** Render Static Site and public coarse room status may be accessed without account authentication; responses exclude participant and secret data.

### 8.4 Admission and control-plane flow

```text
Browser
  │ POST /api/rooms or /join
  ▼
Render HTTP bootstrap
  │ validate, rate-limit, reserve capacity, create token hashes
  ▼
HTTP response: invite/identity/bootstrap token/reconnect token
  │
  │ open WSS; first command room:join or room:reconnect
  ▼
Serialized per-room command service
  │ validate token + reservation + generation
  │ consume reservation, bind socket, transition connected
  ├──> room:snapshot
  ├──> media:bootstrap
  └──> accepts ordinary mutations
```

HTTP operations do not create an alternate mutation path. `POST /api/rooms/:roomId/reconnect` only obtains the next bootstrap data; `room:reconnect` is the command that completes the WSS recovery.

### 8.5 Media-plane flow

```text
Backend ── provider API + App Secret ──> Cloudflare SFU
Backend ── TURN credential API ────────> Cloudflare TURN API
Backend ── media:bootstrap ────────────> authorized browser
Browser ── direct WebRTC publish/receive ──> Cloudflare SFU
Browser ── ICE candidates via returned iceServers ──> direct or TURN relay
Backend <── track metadata / media:state / provider status ──> browser
```

The provider API adapter persists publish/receive session IDs and track mappings. Browser receives only the data required to establish its own provider connection: `appId`, `iceServers`, publish session data and receive session data. App Secret and TURN API token never cross the backend boundary.

### 8.6 Mutation ordering and consistency

Every command enters one per-room serialized dispatcher. The dispatcher performs:

1. envelope/schema validation;
2. socket and token authentication;
3. room/participant authorization;
4. idempotency and optional `expectedRoomRevision` check;
5. state transition;
6. `roomRevision` increment;
7. event/ack creation with next `eventSequence`;
8. in-memory commit;
9. broadcast to authorized sockets;
10. provider side effects and cleanup according to command type.

Provider calls that require SDP negotiation are serialized per provider session as well. A provider failure never silently commits an application publication that was not acknowledged.

### 8.7 Snapshot cutover

When a client joins or reconnects:

1. backend takes a consistent room snapshot under the room serialization boundary;
2. client receives `room:snapshot` with `lastEventSequence`;
3. events above that sequence are buffered during cutover;
4. client applies the snapshot atomically;
5. buffered events are applied in sequence order;
6. any gap triggers a fresh snapshot request rather than best-effort merge.

This prevents a participant update, host change, chat message or track publication from being lost between HTTP bootstrap and live WSS processing.

### 8.8 Failure ownership

- Admission failure: backend returns an HTTP error and does not consume capacity.
- WSS bootstrap failure: backend leaves participant out of `connected` and returns `BOOTSTRAP_REQUIRED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `TOKEN_REPLAYED`, `TOKEN_CROSS_ROOM` or the applicable error.
- SFU failure: backend maps provider failure to `SFU_UNAVAILABLE`; signaling room may remain active if application policy permits.
- TURN credential failure: media bootstrap fails without changing room membership or host state.
- Render restart: in-memory room disappears; client receives terminal `STATE_LOST`/`RECONNECT_EXPIRED` and must create a new room.
- Cleanup failure: backend logs the failure, continues idempotent cleanup and never reopens a closed room.

## 9. Frontend Design

### 9.1 Frontend boundary

Frontend — React 19 + TypeScript приложение в `apps/web`, собираемое Vite 7.x и публикуемое как Render Static Site из `apps/web/dist`. Frontend отвечает за presentation, local device capture, client-side state, WebSocket transport, SFU media adapter и recovery UX. Он не принимает решений о host, room capacity, room existence или screen-share ownership.

### 9.2 Routes

| Route | Назначение | Terminal states |
|---|---|---|
| `/` | Create room form, display name и выбор capacity `2/3/4` | Validation/network/capacity errors |
| `/room/:roomId` | Public coarse status check, pre-join, WSS bootstrap, participant room, media, chat, reactions, reconnect UI и terminal presentation | `ROOM_NOT_FOUND`, `ROOM_FULL`, `STATE_LOST`, `RECONNECT_EXPIRED`, `ROOM_ENDED`, `SFU_UNAVAILABLE` |
| fallback/404 | Неподдерживаемый frontend route | Link to `/` |

Отдельный `/connection-error` route не создаётся. Connection errors остаются внутри `/room/:roomId` через `ConnectionStatus`, `ReconnectOverlay` и `RoomEndedScreen`.

### 9.3 Component ownership

| Component | Ownership |
|---|---|
| `CreateRoomForm` | display name/capacity validation и `POST /api/rooms` |
| `JoinRoomForm` | display name validation, invite extraction и `POST /join` |
| `PreJoinPanel` | camera/microphone preview, permission state и WSS bootstrap trigger |
| `RoomLayout` | composition of room state, participant grid, controls, chat and status |
| `ParticipantGrid` / `ParticipantTile` | layout of participant identities and camera/microphone tracks |
| `ScreenShareTile` | prominent screen publication rendering and stop state |
| `LocalPreview` | local camera/microphone preview before and after bootstrap |
| `ControlBar` | camera, microphone, screen share, leave and host actions |
| `DevicePermissionError` | camera/microphone/browser capability messages |
| `ParticipantList` | participant list, current host marker and transfer target selection |
| `HostTransferDialog` | confirmation and `host:transfer-request` dispatch |
| `EndRoomDialog` | confirmation and `room:end-request` dispatch |
| `ChatPanel` / `ChatMessageList` | plain-text chat, pending/failed ack states and bounded display |
| `ReactionPicker` | enum validation and click-rate UX |
| `ConnectionStatus` | separate signaling/media indicators and terminal messages |
| `ReconnectOverlay` | retry progress, deadline and retry cancellation/terminal state |
| `RoomEndedScreen` | explicit end/state-loss presentation and new-room CTA |

Components render server-confirmed state. A hidden button or optimistic local role value is never treated as authorization.

### 9.4 Client state domains

Frontend state is split into independently testable domains:

- `roomState`: room status, capacity, revision and event sequence;
- `participantState`: participant list, local participant identity and server-confirmed roles;
- `hostState`: current `hostParticipantId` and pending transfer ack;
- `localMediaState`: device permission, source enabled/muted/stopped and local tracks;
- `remoteTrackState`: publications, subscriptions, stale-track cleanup;
- `screenShareState`: lease claim, reservation, active publication and release;
- `chatState`: bounded messages, pending client messages, dedupe and failed sends;
- `reactionState`: ephemeral received reactions and local rate-limit feedback;
- `signalingState`: socket lifecycle, bootstrap state, last sequence and command acks;
- `sfuState`: publish/receive sessions, ICE/connection state and provider errors;
- `reconnectState`: attempt count, retry deadline, server terminal code and restoration phase;
- `uiErrorState`: user-facing code/message mapping without secrets.

The client stores participant/reconnect tokens only in session-scoped memory or session storage as explicitly bounded bootstrap data. Tokens are never rendered, logged or sent to error telemetry. Browser history and URLs are cleaned so credentials are not copied into new links after initial navigation.

### 9.5 HTTP client

HTTP client exposes only bootstrap/read-only operations:

- `createRoom(displayName, maxParticipants)` → invite URL, participant identity, bootstrap/session token and reconnect token;
- `getRoomStatus(roomId)` → coarse status and capacity only;
- `joinRoom(roomId, displayName, inviteCredential)` → provisional participant admission data;
- `prepareReconnect(roomId, participantId, reconnectToken)` → provisional reconnect reservation and bootstrap/session data;
- `getHealth()` and `getReady()` → operational checks.

The client maps status codes and nested error envelope consistently:

```text
HTTP status + { error: { code, message, retryAfterMs? } }
```

HTTP client never calls room mutation endpoints because none exist in the MVP contract.

### 9.6 WSS client and command dispatcher

The WSS client opens after HTTP bootstrap and sends exactly one first command:

- `room:join` for create/primary join;
- `room:reconnect` for recovery.

The dispatcher rejects local attempts to send ordinary commands before bootstrap. Backend remains authoritative, but client validation prevents avoidable malformed sends.

Every command gets a UUIDv4 `commandId`, room/participant identity, optional `clientMessageId`, optional `expectedRoomRevision` and payload. The dispatcher tracks pending acks, maps nested errors, applies events by `eventSequence` and updates state only through canonical reducers.

Snapshot cutover:

1. buffer live events received during snapshot application;
2. apply `room:snapshot` atomically;
3. discard duplicate events at or below `lastEventSequence`;
4. apply buffered events in sequence order;
5. request a fresh snapshot on a gap.

Commands are idempotent at the client boundary where possible. Chat retries preserve `clientMessageId`; a repeated server ack updates the existing optimistic row rather than adding a second message.

### 9.7 Media adapter

`cloudflare-sfu-client.ts` is the only frontend boundary to Cloudflare media. It consumes `media:bootstrap` and exposes application-level operations:

- create/restore publish session;
- create/restore receive session;
- publish one source at a time;
- subscribe to a publication;
- close tracks/session resources;
- perform one ICE restart for a live session;
- report per-track success/failure and connection state.

The adapter never receives App Secret or TURN API token. It uses canonical track names `camera`, `microphone`, `screen`, `screen_audio`, checks every provider result and does not let a partial failure corrupt unrelated sources.

### 9.8 Device and media UX

Camera and microphone are independent. The UI distinguishes:

- permission pending;
- permission granted;
- permission denied;
- device unavailable;
- track publishing;
- track published;
- track muted/stopped;
- retry available.

Permission denial does not prevent room admission. The participant can enter with one or both sources disabled and retry locally. Browser capability failures produce explicit messages and do not masquerade as signaling failures.

Screen-share UI follows the server lease:

1. user clicks screen share;
2. dispatcher sends `screen-share:claim`;
3. browser opens picker only after `reserved` ack;
4. picker cancel/denial calls matching release;
5. successful publication changes UI to `active`;
6. stop button and `track.onended` call release;
7. stale local ownership indicators are cleared when server sends stopped/rejected state.

The camera remains enabled during screen sharing. Tab audio is optional and displayed only when the browser provided `screen_audio`.

### 9.9 Reconnect UX

Signaling and media indicators remain separate:

- `connected`;
- `signaling_lost`;
- `reconnecting`;
- `restoring_snapshot`;
- `restoring_media`;
- `connected` after recovery;
- terminal `RECONNECT_EXPIRED`, `ROOM_ENDED`, `STATE_LOST` or `SFU_UNAVAILABLE`.

The overlay shows current phase, attempt number, next retry when known and a terminal CTA. It never silently creates a new room. After successful snapshot restore, stale remote tracks are removed and local enabled tracks are republished according to the new media generation.

### 9.10 Chat/reaction UX and security

- Chat input applies the same 1000-character validation boundary as backend.
- Pending chat rows remain pending until matching ack.
- `RATE_LIMITED`, `MESSAGE_TOO_LONG` and terminal disconnect mark the pending row failed without duplicating it.
- Chat text is rendered as text; HTML, script-like payloads and unsafe URL handling are not interpreted as markup.
- Reactions use only `like`, `dislike`, `heart`, `eyes` and are not represented as persisted chat messages.
- Token-like values are excluded from console logs, rendered URLs after navigation, telemetry and screenshots/artifacts.

### 9.11 Browser and responsive boundary

Release targets are Chrome/Edge 124+ and Firefox 125+ on macOS 13+ and Windows 11. Safari 17.4+ is best-effort after real-browser smoke validation, with camera/microphone as the baseline and screen capture/tab audio subject to capability checks. Mobile browsers are outside MVP and show a supported-desktop message.

Desktop is the primary layout. Narrow screens must preserve camera, microphone, leave and screen-share controls; chat may move to a drawer or bottom sheet. Complex mobile optimization is not part of this design.

## 10. Backend and Signaling Design

### 10.1 Backend boundary and runtime

Backend — Node.js 22.12+ + TypeScript service in `apps/api`, using Fastify 5.x for HTTP and `ws` 8.x for WebSocket transport. Он запускается как Render Free Web Service из repository root. Состояние rooms и bounded ephemeral data находятся в памяти текущего процесса.

Backend не передаёт primary audio/video. Он управляет application control plane: admission, credentials, room lifecycle, host, screen-share lease, chat, reactions, rate limits, provider calls и signaling events.

### 10.2 Module boundaries

```text
config/          env parsing, defaults, validation, redaction
http/            create/status/join/reconnect/health/ready routes
ws/              socket auth, bootstrap gate, connection manager
rooms/           room aggregate, capacity, revision, event sequence
participants/    participant lifecycle, heartbeat, socket binding
tokens/          random credentials, HMAC hashes, TTL, rotation/revocation
permissions/     host authorization and screen-share lease fencing
host/            manual transfer and deterministic auto-election
screen-share/    claim/release/ack deadline/cleanup
chat/            validation, bounded snapshot, dedupe, ack
reactions/       enum validation and ephemeral broadcast
reconnect/       grace timers, token rotation, snapshot/media restore
sfu/             SfuConnectionApi and Cloudflare adapter
turn/            Cloudflare TURN credentials and iceServers
validation/      HTTP/WSS schemas and normalized errors
rate-limit/      token buckets and explicit keys
logging/         structured events and secret redaction
errors/          error codes, HTTP mapping, WSS error payloads
lifecycle/       closeRoom(reason), shutdown and cleanup ordering
app.ts           composition root
server.ts        process/server startup and shutdown
```

Modules depend on domain interfaces and services, not directly on Fastify route objects or provider SDK types. The Cloudflare production adapter uses native `fetch` against the pinned Connection API v1 boundary; tests inject `FakeSfuConnectionApi`.

### 10.3 Environment and startup

Required configuration is validated before accepting traffic:

| Variable | Type/default | Secret | Consumer |
|---|---|---:|---|
| `NODE_ENV` | enum, `production` | no | runtime |
| `PORT` | Render-provided integer | no | HTTP/WSS server |
| `APP_ORIGIN` | required HTTPS URL | no | invite URL, origin/CORS |
| `PUBLIC_APP_URL` | required HTTPS URL | no | public link generation |
| `CF_REALTIME_SFU_APP_ID` | required provider identifier | no | media bootstrap/provider adapter |
| `CF_REALTIME_SFU_APP_SECRET` | required string | yes | SFU API authorization |
| `TURN_KEY_ID` | required string | yes | TURN credential API |
| `TURN_KEY_API_TOKEN` | required string | yes | TURN API authorization |
| `ROOM_TOKEN_TTL` | `300s` | no | participant token |
| `RECONNECT_TOKEN_TTL` | `1800s` | no | cryptographic reconnect token upper TTL |
| `RECONNECT_GRACE_PERIOD_MS` | `60000` | no | participant reconnect acceptance |
| `BOOTSTRAP_RESERVATION_TTL_MS` | `30000` | no | HTTP-to-WSS reservation |
| `MAX_ROOM_PARTICIPANTS` | `4`, range `2..4` | no | room capacity ceiling |
| `MAX_ACTIVE_ROOMS` | `2` | no | process admission |
| `MAX_ROOM_DURATION_MS` | `7200000` | no | max-duration cleanup |
| `MAX_MESSAGE_LENGTH` | `1000` UTF-8 chars | no | chat validation |
| `TURN_CREDENTIAL_TTL` | `86400s` | no | TURN credentials |
| `RATE_LIMIT_CONFIG` | validated JSON | no | token buckets |
| `LOG_LEVEL` | `info` | no | structured logging |

Malformed or missing required values fail startup. `/api/health` is liveness; `/api/ready` returns `503` until config validation and provider configuration check pass.

### 10.4 HTTP bootstrap API

All HTTP responses use the nested error envelope on failure:

```json
{
  "error": {
    "code": "ROOM_FULL",
    "message": "Room is full",
    "retryAfterMs": 1000
  }
}
```

#### `POST /api/rooms`

Creates room and provisional host reservation. Request:

```json
{
  "displayName": "Anna",
  "maxParticipants": 4
}
```

Success is HTTP `201` and returns:

```json
{
  "roomId": "uuid-v4",
  "joinUrl": "https://app.example/room/<roomId>?invite=<base64url-credential>",
  "participantId": "uuid-v4",
  "participantToken": "short-lived-bootstrap-token",
  "reconnectToken": "short-lived-reconnect-token",
  "role": "host",
  "expiresAt": "UTC ISO timestamp",
  "reconnectExpiresAt": "UTC ISO timestamp",
  "reservationExpiresAt": "UTC ISO timestamp"
}
```

The response does not include `iceServers`, SFU session data, App Secret or TURN API token. A failed create does not leave a room or capacity reservation.

#### `GET /api/rooms/:roomId`

Public coarse status. It returns only status/capacity data, for example:

```json
{
  "roomId": "uuid-v4",
  "status": "active",
  "capacity": {
    "maxParticipants": 4,
    "occupied": 2,
    "available": 2
  }
}
```

It never returns invite credentials, participant names, participant IDs, tokens, tracks or chat. Unknown/removed rooms use `ROOM_NOT_FOUND` and HTTP `404`.

#### `POST /api/rooms/:roomId/join`

Request:

```json
{
  "displayName": "Ivan",
  "inviteCredential": "base64url-credential"
}
```

Success is HTTP `200` and returns `participantId`, `participantToken`, `reconnectToken`, `role`, expiration timestamps and `reservationExpiresAt`. It creates a `joining` participant and a 30-second provisional reservation; it does not mark the socket connected. Admission is atomic and failed requests do not consume capacity.

#### `POST /api/rooms/:roomId/reconnect`

Request:

```json
{
  "participantId": "uuid-v4",
  "reconnectToken": "base64url-credential"
}
```

Success is HTTP `200` and returns a new bootstrap/session token, rotated reconnect token, current `connectionGeneration` and a 30-second reconnect reservation. It is accepted only before the 60-second server-side grace expiry. HTTP reconnect does not itself bind a WSS socket; the first WSS command must be `room:reconnect`.

#### Health/readiness

`GET /api/health` returns HTTP `200` for a live process and safe counters such as service, build ID, uptime and participant/room counts without identities or secrets. `GET /api/ready` returns HTTP `200` only when startup validation and provider configuration checks pass; otherwise it returns HTTP `503`.

### 10.5 HTTP status mapping

| Status | Error categories |
|---:|---|
| `201` | successful create |
| `200` | successful status, join, reconnect, health, ready |
| `400` | malformed payload, invalid display name, invalid max participants |
| `401` | invalid, expired, replayed or cross-room credential |
| `403` | `NOT_HOST` and other permission failures |
| `404` | `ROOM_NOT_FOUND`, `PARTICIPANT_NOT_FOUND` |
| `409` | `ROOM_FULL`, `SCREEN_SHARE_BUSY`, `ALREADY_BOOTSTRAPPED`, revision/state conflicts |
| `410` | `RECONNECT_EXPIRED` |
| `429` | `RATE_LIMITED` with `retryAfterMs` |
| `503` | `CAPACITY_LIMITED`, `SFU_UNAVAILABLE`, readiness unavailable |

### 10.6 WebSocket authentication and bootstrap gate

The WSS handshake carries the short-lived participant/bootstrap token in the configured authorization channel. The first application message must be one of:

```text
room:join
room:reconnect
```

The server validates token binding to `roomId`, `participantId` and `connectionGeneration`, checks the 30-second reservation and consumes it atomically. Before this succeeds, all ordinary commands are rejected with `BOOTSTRAP_REQUIRED`. After success, a repeated bootstrap command is rejected with `ALREADY_BOOTSTRAPPED`.

### 10.7 Canonical commands

| Command | Authorization and effect |
|---|---|
| `room:join` | Consume create/join reservation, bind socket, transition to connected, send snapshot/media bootstrap |
| `room:reconnect` | Consume reconnect reservation within grace, rotate generation, bind new socket, send snapshot/media bootstrap |
| `room:leave` | Idempotently leave, close participant resources and update occupancy |
| `room:heartbeat` | Refresh liveness; does not change host/capacity authority by itself |
| `room:end-request` | Current host only; invokes `closeRoom("host_end")` |
| `host:transfer-request` | Current host to connected target; token-bucket limited and serialized |
| `screen-share:claim` | Connected participant; creates one server lease or returns `SCREEN_SHARE_BUSY` |
| `screen-share:release` | Matching owner/generation or server cleanup; stale release is ignored |
| `chat:send` | Connected participant; validates text, deduplicates `clientMessageId`, broadcasts one message |
| `reaction:send` | Connected participant; validates enum and broadcasts ephemeral event |
| `media:state` | Authenticated participant reports source/publication state; backend validates binding and never treats arbitrary client role data as authority |

Every command is validated before it reaches domain logic. Unknown command types and oversized payloads return a safe nested error and do not increment `roomRevision`.

### 10.8 Canonical events

| Event | Purpose |
|---|---|
| `room:snapshot` | Atomic state read model with `schemaVersion`, revision and sequence |
| `media:bootstrap` | `iceServers`, `appId`, publish session data and receive session data after WSS bootstrap |
| `participant:joined` | New connected participant |
| `participant:left` | Explicit/grace-expired participant removal |
| `participant:updated` | Validated participant/track metadata change |
| `host:changed` | Manual or automatic host transition |
| `room:ended` | Room terminal event with one valid room close reason |
| `screen-share:started` | Lease became active and publication acknowledged |
| `screen-share:rejected` | Claim/publish was refused, with safe error code |
| `screen-share:stopped` | Matching lease cleanup completed |
| `chat:message` | One accepted/deduplicated chat message |
| `reaction:received` | Ephemeral validated reaction |
| `reconnect:accepted` | Optional explicit acknowledgement before snapshot/media bootstrap |
| `reconnect:expired` | Terminal server-side reconnect refusal |
| `error` | Protocol/domain error outside a command ack |

Every event has `eventId`, `eventSequence`, `roomRevision`, `roomId`, optional `commandId`, `createdAt` and payload/error. Events are sent only to authorized room members.

### 10.9 Command processing

The `commandDispatcher` is the only mutation entry point. It:

1. validates the envelope and payload;
2. authenticates socket/participant/generation;
3. checks room status and command authorization;
4. checks `commandId`, `clientMessageId` and `expectedRoomRevision` idempotency/conflict rules;
5. applies the domain transition under the room serialization boundary;
6. increments `roomRevision` and `eventSequence` as applicable;
7. commits in-memory state;
8. emits one ack and the corresponding broadcast events;
9. executes provider/timer cleanup with generation fencing.

HTTP wrappers are not present for these mutations. Any future wrapper would be a separately approved architecture change.

### 10.10 Host, heartbeat and lifecycle

Heartbeat timeout changes a participant to `temporarily_disconnected` and starts the 60-second grace timer. It does not immediately remove occupancy. A successful reconnect before expiry preserves identity and host role; after expiry the participant becomes `left`, occupancy is released and host auto-election uses the lowest `(joinedAt, participantId)` among connected participants.

`closeRoom(reason)` is idempotent and accepts only `host_end`, `last_participant_left`, `max_duration`, `shutdown` or `provider_failure`. It rejects commands, broadcasts `room:ended`, closes provider tracks, releases leases, clears timers, revokes token hashes, closes sockets and removes the room.

### 10.11 Chat, reactions and rate limits

Chat is plain text, bounded to 100 messages and 256 KiB UTF-8. `clientMessageId` deduplicates retries for 24 hours. Reactions are limited to `like`, `dislike`, `heart`, `eyes` and are not persisted.

`RATE_LIMIT_CONFIG` is validated token-bucket JSON. Every dimension defines `capacity`, `refillPerSecond` and an explicit key:

| Dimension | Default behavior | Key |
|---|---|---|
| `create` | 5 per 10 minutes | source IP |
| `join` | 3 per 60 seconds | roomId + source IP + invite credential hash |
| `chat` | 5 per 10 seconds, burst capacity 10 | roomId + participantId |
| `reaction` | 10 per 10 seconds, burst capacity 20 | roomId + participantId |
| `screenClaim` | 3 per 60 seconds | roomId + participantId |
| `reconnect` | 6 per 90 seconds | roomId + participantId/source IP as configured |
| `hostTransfer` | 3 per 60 seconds | roomId + participantId |

Exceeded limits return HTTP `429` where applicable or WSS nested `error` with `code=RATE_LIMITED` and mandatory `retryAfterMs`.

### 10.12 Security controls

- Validate all HTTP and WSS schemas before domain processing.
- Bind every token to room, participant and applicable generation.
- Store only HMAC-SHA-256 hashes, compare in constant time and rotate reconnect credentials atomically.
- Reject cross-room, replayed, expired and wrong-generation credentials.
- Validate WSS origin against `APP_ORIGIN` and configure CORS only for the public application origin.
- Apply payload size limits and plain-text chat rendering.
- Redact token-like values, App Secret, TURN API token, invite query values and chat contents from logs/telemetry.
- Do not return stack traces, provider authorization details or hash comparison reasons.
- Revoke all room credentials during `closeRoom`.

## 11. SFU and TURN Integration

### 11.1 Provider boundary

Cloudflare Realtime SFU отвечает только за WebRTC media transport, publication и subscription. Cloudflare TURN/STUN предоставляет ICE server data и relay transport. Ни один provider не является источником product policy для room status, host, participant capacity или screen-share ownership.

Render backend владеет:

- Cloudflare App Secret и TURN API token;
- provider session creation and cleanup;
- mapping room/participant/generation/track → provider publication;
- application permission checks;
- `media:bootstrap` выдачей только authorized participant;
- error mapping, retry policy and operational alerts.

Browser получает только `appId`, `iceServers`, publish session data и receive session data после успешного WSS bootstrap. Browser подключается к SFU напрямую; backend не становится media relay.

### 11.2 Cloudflare Connection API v1

Production adapter использует native `fetch` и base URL:

```text
https://rtc.live.cloudflare.com/v1
```

Authorization:

```text
Authorization: Bearer <CF_REALTIME_SFU_APP_SECRET>
Content-Type: application/json
```

Используемые provider operations:

```text
POST /apps/{appId}/sessions/new
POST /apps/{appId}/sessions/{sessionId}/tracks/new
PUT  /apps/{appId}/sessions/{sessionId}/tracks/update
PUT  /apps/{appId}/sessions/{sessionId}/tracks/close
PUT  /apps/{appId}/sessions/{sessionId}/renegotiate
GET  /apps/{appId}/sessions/{sessionId}
```

Перед production deploy эти paths, request/response shapes и negotiation recipes проходят отдельную vendor verification checkpoint. Неподтверждённый SDK не добавляется вместо documented provider boundary.

### 11.3 Session model

Каждый participant имеет две backend-owned session records:

- `publishSessionId` — session для local publication;
- `receiveSessionId` — session для subscriptions.

`correlationId` содержит `roomId:participantId:mediaGeneration` только для diagnostics. Authoritative lookup использует сохранённый provider `sessionId`.

Application publication mapping:

```text
roomId + participantId + mediaGeneration + trackName
```

Canonical track names:

```text
camera
microphone
screen
screen_audio
```

Provider session IDs and track metadata are disclosed only to authorized room members through snapshot/media events. App Secret never appears in browser response, bundle, logs or errors.

### 11.4 Media bootstrap sequence

```text
HTTP create/join/reconnect
  └─ bootstrap/session token only
WSS room:join or room:reconnect
  └─ token + reservation + generation validated
Backend provider adapter
  ├─ ensure publish session
  ├─ ensure receive session
  ├─ obtain/refresh TURN iceServers
  └─ build authorized media bootstrap data
WSS media:bootstrap
  └─ { appId, iceServers, publishSessionData, receiveSessionData }
Browser
  ├─ connects publish session
  ├─ connects receive session
  ├─ publishes enabled local tracks
  └─ subscribes to authorized remote publications
```

Media bootstrap is sent after the snapshot so the client has the room/publication context before starting provider negotiation. If credential generation or session preparation fails, backend returns `SFU_UNAVAILABLE` for media without changing participant role or room membership.

### 11.5 Publish flow

1. Browser supplies local media to the frontend adapter.
2. Adapter creates or uses the backend-issued publish session.
3. Offer/answer negotiation completes according to the verified provider recipe.
4. Adapter calls provider `tracks/new` with `location: local`.
5. Backend/provider boundary validates HTTP status, top-level errors and every per-track result.
6. Only successful publications are persisted and announced via `participant:updated`.
7. Each failed source becomes `TrackState.state=failed` without corrupting other sources.

Camera and microphone can publish independently. Screen publication is allowed only after application lease `reserved` ack and is linked to the matching claim/generation.

### 11.6 Subscribe flow

1. Snapshot or `participant:updated` exposes an authorized publication mapping.
2. Frontend selects the matching receive session.
3. Adapter requests provider `tracks/new` with `location: remote`, publisher session ID and canonical track name.
4. Negotiation completes and the remote track is attached to the appropriate participant/screen tile.
5. Successful subscription is tracked by media generation.
6. Unpublish, room close or stale generation removes the remote track and its UI binding.

Mutations on one provider session are serialized until the required SDP exchange completes. A partial response preserves successful resources; only failed entries are retried when provider ordering permits.

### 11.7 Provider error mapping

| Provider condition | Application behavior |
|---|---|
| `401`/`403` | Terminal `SFU_UNAVAILABLE`, operational credential alert, no secret details in response |
| `408`, `429`, `5xx`, network timeout | Retryable `SFU_UNAVAILABLE` with bounded backoff |
| Per-track failure | Only matching publication/subscription becomes `failed` |
| Stale/closed session | Reconnect path creates a new publish/receive session |
| Room close | Close without retry; discard provider records after cleanup |
| TURN credential generation failure | Media bootstrap failure; signaling membership remains unchanged |

Provider retries are limited to network/408/429/5xx cases and are not used after `closeRoom` begins. Retryable errors never create duplicate application publications.

### 11.8 Screen-share/provider boundary

Application backend, not SFU, enforces one screen sharer.

```text
screen-share:claim
  └─ server lease reserved
      └─ browser getDisplayMedia()
          └─ publish screen/screen_audio
              └─ provider acknowledgement ≤10s
                  └─ lease active
```

Picker cancel, permission denial, publish failure, timeout, browser `track.onended`, explicit stop and disconnect release the exact `claimId + generation + connectionGeneration`. A stale release cannot clear a newer lease. Reconnect starts a new claim after the new publication succeeds.

### 11.9 Cloudflare TURN/STUN

Backend stores `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` only in Render Environment and calls the provider credential endpoint:

```text
POST https://rtc.live.cloudflare.com/v1/turn/keys/{TURN_KEY_ID}/credentials/generate-ice-servers
Authorization: Bearer <TURN_KEY_API_TOKEN>
Content-Type: application/json
{ "ttl": 86400 }
```

The provider `iceServers` array is returned to the authorized browser through `media:bootstrap`, removing provider diagnostics that are not needed by the browser. The browser never receives the TURN key or API token. Credentials refresh before expiry during a valid reconnect/media restoration flow.

### 11.10 ICE and relay behavior

The browser/provider connection attempts the following effective path, subject to provider SDK/recipe behavior:

1. direct host/srflx ICE where available;
2. TURN/UDP;
3. ICE/TCP;
4. TURN/TLS on port 443;
5. terminal media connection failure.

Frontend reports `iceConnectionState`, `connectionState`, selected candidate type, transport, connect time, packet loss, RTT and bitrate where available. Public IPs are not stored as diagnostics without an explicit privacy policy.

### 11.11 Media reconnect

After signaling recovery and a fresh snapshot:

- if the current SFU sessions are live, attempt one ICE restart;
- if a session is closed or expired, create new publish/receive sessions;
- republish enabled local tracks under a new `mediaGeneration`;
- subscribe to current authorized publications;
- remove stale remote tracks and old provider mappings;
- do not automatically restore an old screen-share lease.

Media recovery is independent from signaling status. A live WSS with unavailable SFU shows a media error without falsely marking the room disconnected.

### 11.12 Provider cleanup

On explicit stop, participant leave, grace expiry, room end or shutdown:

1. stop application publication/subscription operations;
2. close provider tracks through `tracks/close`;
3. close browser peer-connection resources through the client protocol;
4. discard session records and track mappings;
5. clear lease/timer references;
6. do not retry room-close operations.

Provider resource reclamation after tracks and connections close is monitored but does not keep the application room alive.

### 11.13 Quota and cost controls

- Cloudflare SFU and TURN share the configured egress budget.
- Alert at 70% of the configured monthly budget.
- Open circuit breaker at 90% and reject new rooms with HTTP `503`, `CAPACITY_LIMITED` and mandatory `retryAfterMs`.
- Existing rooms continue until normal room lifetime or explicit close.
- Enforce maximum 2 active rooms per backend instance, 4 participants per room and 2-hour room lifetime.
- Limit camera target to 720p/30fps and screen target to 1080p/15fps.
- Do not record media.
- Monitor for unclosed sessions, tracks and relay allocations.

### 11.14 Vendor and network release checkpoints

Before production release, verify:

- current Cloudflare Connection API v1 paths and response/negotiation recipes;
- dedicated non-production Cloudflare app and credentials;
- direct/srflx run where possible;
- forced relay run reporting `candidateType=relay`;
- UDP-blocked run succeeding over TCP/TLS 443;
- SFU smoke tests with 2, 3 and 4 participants;
- publication/subscription names and cleanup;
- no App Secret or TURN API token in browser responses/bundle/logs;
- Cloudflare pricing/quota and billing alerts in the current account;
- Safari screen capture/tab-audio behavior after smoke validation.

## 12. Deployment and Operations

### 12.1 Deployment topology

MVP разворачивается из единого repository root через `render.yaml`, который является source of truth для обоих Render-сервисов:

1. **Render Static Site** — frontend из `apps/web`, результат `apps/web/dist`.
2. **Render Free Web Service** — backend из `apps/api`, HTTP API, WSS signaling, in-memory rooms и Cloudflare adapters.

Render не размещает SFU и не передаёт primary media. Secret values задаются только в Render Environment; они не записываются в repository, `render.yaml`, frontend bundle или публичные environment variables.

### 12.2 Fixed toolchain and Render commands

Repository uses Node.js `22.12+` and pnpm `12.28.0` from repository root.

Static Site:

```text
Root directory: repository root
Build command: corepack pnpm install --frozen-lockfile && pnpm --filter web build
Publish directory: apps/web/dist
```

Web Service:

```text
Root directory: repository root
Build command: corepack pnpm install --frozen-lockfile && pnpm --filter api build
Start command: pnpm --filter api start
```

The exact service definitions, build/start commands, health paths and environment bindings are committed to root `render.yaml`. Dashboard edits are not a second source of truth; secret values remain managed through Render Environment.

### 12.3 Environment matrix

| Variable | Default/unit | Secret | Startup behavior |
|---|---:|---:|---|
| `NODE_ENV` | `production` | no | reject unknown enum |
| `PORT` | Render integer | no | required |
| `APP_ORIGIN` | HTTPS URL | no | required; origin/CORS |
| `PUBLIC_APP_URL` | HTTPS URL | no | required; invite URL |
| `CF_REALTIME_SFU_APP_ID` | provider identifier | no | required |
| `CF_REALTIME_SFU_APP_SECRET` | provider secret | yes | required; never exposed |
| `TURN_KEY_ID` | provider key ID | yes | required |
| `TURN_KEY_API_TOKEN` | provider API token | yes | required; never exposed |
| `ROOM_TOKEN_TTL` | `300s` | no | parse and validate |
| `RECONNECT_TOKEN_TTL` | `1800s` | no | parse and validate; not acceptance window |
| `RECONNECT_GRACE_PERIOD_MS` | `60000` | no | parse and validate |
| `BOOTSTRAP_RESERVATION_TTL_MS` | `30000` | no | parse and validate |
| `MAX_ROOM_PARTICIPANTS` | `4`, range `2..4` | no | reject out of range |
| `MAX_ACTIVE_ROOMS` | `2` | no | reject new rooms at limit |
| `MAX_ROOM_DURATION_MS` | `7200000` | no | schedule `max_duration` close |
| `MAX_MESSAGE_LENGTH` | `1000` UTF-8 chars | no | reject invalid |
| `TURN_CREDENTIAL_TTL` | `86400s` | no | validate provider TTL |
| `RATE_LIMIT_CONFIG` | validated JSON | no | fail startup if invalid |
| `LOG_LEVEL` | `info` | no | reject unknown enum |

`MAX_ROOM_PARTICIPANTS` is a deployment ceiling; each room still uses its own selected limit `2`, `3` or `4`. Missing/malformed required values fail startup before readiness.

### 12.4 Health and readiness

`GET /api/health` is liveness. It returns process status, service name, build ID, uptime and safe aggregate room/participant counters. It does not expose names, IDs, tokens, invite values or provider secrets.

`GET /api/ready` is readiness. It returns HTTP `503` until:

- environment schema is valid;
- required provider identifiers and credentials are present;
- Cloudflare provider configuration check has passed;
- server can accept HTTP/WSS connections.

Readiness failure does not fabricate room recovery and does not expose provider authorization details.

### 12.5 Process lifecycle and shutdown

On `SIGTERM` backend:

1. marks itself not ready;
2. stops accepting new room creation and bootstrap reservations;
3. best-effort broadcasts `room:ended` with reason `shutdown`;
4. closes provider tracks and peer-connection resources;
5. releases screen-share leases and clears timers;
6. revokes in-memory token hashes;
7. closes WSS sockets;
8. flushes safe structured shutdown log;
9. exits without persisting rooms to PostgreSQL.

Shutdown is idempotent. Cleanup failures are reported but do not keep the process falsely ready.

### 12.6 Render behavior and state loss

Render Free may sleep after inactivity, cold start slowly, restart or replace an instance, and close WebSockets. Heartbeats help maintain an active connection but do not guarantee uptime. Because room state is in memory, a restart destroys rooms and chat.

After restart:

- existing WSS sockets close;
- frontend enters reconnect UI;
- backend cannot restore the old room;
- reconnect terminates with `STATE_LOST`/`RECONNECT_EXPIRED` or `ROOM_NOT_FOUND` according to the point of failure;
- frontend shows terminal state and new-room CTA;
- no stale chat, host role or screen-share lease is presented as restored.

### 12.7 Logging and redaction

Structured logs include:

- process startup/shutdown and build version;
- readiness and health failures;
- room create/end reasons and aggregate counts;
- participant join/leave/reconnect outcomes;
- host changes;
- screen-share claim/release outcomes;
- SFU/TURN operation class and safe error category;
- selected candidate type/transport summary where available;
- rate-limit events;
- quota circuit-breaker state;
- cleanup duration and failure count.

Logs must not contain:

- App Secret or TURN API token;
- invite, participant, session or reconnect credentials;
- full token-like query values;
- full chat text;
- audio/video content;
- public IPs unless a separately approved privacy policy permits them.

### 12.8 Metrics and alerts

Minimum operational signals:

- `/api/health` failure rate;
- `/api/ready` unavailable duration;
- HTTP error rate by safe error code;
- WSS connection close rate;
- bootstrap failure rate;
- reconnect attempts/successes/expiry;
- SFU session/publication/subscription failure;
- TURN credential and relay failures;
- ICE relay ratio, RTT, packet loss and bitrate aggregates;
- active rooms/participants and room duration;
- memory pressure and cleanup backlog;
- chat/reaction/screen-claim rate-limit activity;
- Cloudflare egress budget usage.

Alerts:

- Cloudflare shared SFU/TURN budget at 70%;
- admission circuit breaker at 90%;
- health/readiness failure;
- elevated WebSocket close/reconnect expiry;
- provider 401/403 credential failure;
- provider 429/5xx spike;
- unclosed provider sessions or tracks;
- unexpected room creation burst;
- memory pressure.

### 12.9 Capacity and quota circuit breaker

Admission checks both `MAX_ACTIVE_ROOMS` and the Cloudflare egress circuit-breaker state. If either is open, `POST /api/rooms` returns HTTP `503`:

```json
{
  "error": {
    "code": "CAPACITY_LIMITED",
    "message": "New rooms are temporarily unavailable",
    "retryAfterMs": 60000
  }
}
```

Existing rooms are not silently disconnected. The circuit breaker does not close or mutate existing rooms; it blocks only new room admission until the configured condition clears.

### 12.10 Incident runbooks

#### Render restart/state loss

1. Confirm process restart and WSS close spike.
2. Confirm room memory is empty on the new process.
3. Keep readiness independent from old room recovery.
4. Verify clients reach terminal `STATE_LOST`/`RECONNECT_EXPIRED`.
5. Verify no stale chat, host or lease appears.
6. Offer new-room CTA; do not recreate rooms automatically.

#### Cloudflare SFU unavailable

1. Keep signaling available if backend is healthy.
2. Map provider failure to `SFU_UNAVAILABLE`.
3. Retry only bounded network/408/429/5xx operations that are not room close.
4. Do not expose provider authorization details.
5. Verify existing room membership is not accidentally removed.

#### TURN/relay failure

1. Verify credential endpoint and provider quota.
2. Preserve signaling state.
3. Expose media-only failure/recovery state.
4. Record candidate/transport diagnostics without public IPs.
5. Re-run direct, forced relay and TCP/TLS 443 checks.

#### Quota/capacity warning

1. Verify 70% alert or 90% circuit-breaker threshold.
2. Inspect egress per room and unclosed provider resources.
3. Reject new rooms with `CAPACITY_LIMITED` when breaker opens.
4. Keep current rooms running within normal lifecycle limits.
5. Do not disable existing sessions without a separately approved incident decision.

### 12.11 Rollback and change safety

Frontend and backend deployments must be independently rollbackable through Render using the committed repository revision and `render.yaml`. A rollback must not claim to recover in-memory rooms from the previous process. After rollback, operators verify health/readiness, WSS bootstrap, secret redaction, provider connectivity and terminal behavior for rooms created before the deployment change.

## 13. Security and Abuse Controls

Нормативная security model использует bearer-link access без аккаунтов. Backend является единственным источником доверия для room existence/status, membership, host role, screen-share lease, credentials и provider permissions.

Обязательные controls:

- CSPRNG 32-byte base64url invite/session/reconnect credentials;
- HMAC-SHA-256 hash storage, constant-time comparison, token binding, rotation and revocation;
- UUIDv4 identifiers для room/participant/message/event/command;
- HTTP/WSS origin checks, HTTPS/WSS production boundary и CORS только для `APP_ORIGIN`;
- atomic admission, 30-second reservation, 60-second reconnect acceptance и token-bucket rate limits;
- plain-text chat, payload limits, XSS-safe rendering и enum validation для reactions;
- screen-share lease с claim/generation fencing;
- отсутствие App Secret, TURN API token, credentials, full chat и media content в browser, logs, telemetry и error bodies;
- safe nested error envelope без hash/provider/stack-trace details;
- privacy boundary без аккаунтов, persistent history, public IP retention или E2EE promise.

Полная детализация находится в `Appendix A — Security and Abuse Controls`, приведённом в конце документа.

## 14. Failure and Recovery Scenarios

Recovery policy разделяет signaling и media, использует bounded retry и не создаёт новую комнату автоматически. Основные правила:

- invalid room/invite, full room, invalid token и terminal provider errors завершаются явным nested error;
- pre-bootstrap commands получают `BOOTSTRAP_REQUIRED`, повторный bootstrap — `ALREADY_BOOTSTRAPPED`;
- signaling loss переводит participant в `temporarily_disconnected`, а reconnect принимается только до 60 секунд;
- media-only failure не удаляет participant, а выполняет ICE restart или создаёт новые provider sessions;
- stale socket, token, lease и publication operations блокируются generation fencing;
- Render restart приводит к `STATE_LOST`/`RECONNECT_EXPIRED`, а не к ложному восстановлению;
- `host_end`, `last_participant_left`, `max_duration`, `shutdown` и `provider_failure` проходят idempotent `closeRoom`;
- terminal UI показывает понятное состояние и new-room CTA без автоматического создания новой комнаты.

Полная failure matrix и recovery sequences находятся в `Appendix B — Failure and Recovery Scenarios`.

## 15. Observability

### 15.1 Observability goals

Observability должна отвечать на четыре вопроса без чтения secret или media content:

1. Создалась ли комната и прошёл ли participant bootstrap?
2. Где именно отказал control plane или media plane?
3. Был ли reconnect принят сервером в пределах grace period?
4. Не остались ли provider sessions, tracks, timers или leases после cleanup?

### 15.2 Structured log events

Каждая запись содержит безопасные поля: `timestamp`, `level`, `service`, `buildId`, `eventName`, `operation`, safe error code, duration, result, aggregate counts и protocol diagnostics (`roomRevision`, `eventSequence`, generations) только в разрешённой форме.

Обязательные события:

```text
room.created
room.close.started
room.close.completed
participant.admission.accepted
participant.admission.rejected
participant.bootstrap.accepted
participant.bootstrap.rejected
participant.disconnected
participant.reconnected
participant.grace.expired
host.changed
screen_share.claimed
screen_share.released
chat.accepted
chat.deduplicated
rate_limit.exceeded
sfu.session.created
sfu.track.published
sfu.track.subscribed
sfu.operation.failed
turn.credentials.generated
reconnect.attempted
reconnect.expired
provider.cleanup.completed
process.shutdown
```

### 15.3 Redaction policy

Redact before logger serialization:

- invite query values;
- participant/bootstrap/reconnect token values;
- App Secret, TURN API token and provider authorization headers;
- full chat text and media content;
- public IPs unless separately approved;
- stack traces in client-facing response bodies.

Redaction applies to thrown errors, provider response fragments, query strings, test artifacts and Render logs. A failed redaction test blocks release.

### 15.4 Metrics

#### Admission and lifecycle

- rooms created/closed by safe reason;
- admission success/failure by `error.code`;
- occupied capacity and provisional reservation count;
- room and participant lifetime;
- host transfer and screen-share claim/release outcomes;
- chat/reaction counts and deduplication ratio.

#### Signaling and recovery

- WSS opens, closes and bootstrap failures;
- `BOOTSTRAP_REQUIRED` and `ALREADY_BOOTSTRAPPED` counts;
- reconnect attempts, acceptance, expiry and recovery time;
- snapshot gaps and fresh snapshot requests;
- revision conflicts, command latency and command error rate.

#### Media and operations

- SFU session/publication/subscription success/failure;
- per-track failure rate;
- ICE connection time and state transitions;
- direct/srflx/relay candidate ratios;
- RTT, packet loss and bitrate aggregates;
- TURN credential failures, provider retries and cleanup latency;
- readiness, restarts, memory pressure, unclosed resources and egress usage.

### 15.5 Correlation and privacy

Use a diagnostic correlation ID to join backend, provider and test artifacts without treating it as authoritative identity. Provider `correlationId` is diagnostic only; persisted provider session IDs remain authoritative for lookup.

Observability must support `commandId → eventId → roomRevision/eventSequence → provider operation`, while excluding token values, invite values, full chat and media content. Retention period follows the selected Render/provider policy and must be configured before production testing.

### 15.6 Dashboards and alerts

Minimum dashboards cover admission/capacity, WSS/bootstrap/reconnect, SFU/TURN/media, cleanup/resource leaks, Cloudflare egress/quota and secret-redaction/security failures. Alerts map to the runbooks in `Deployment and Operations`: readiness outage, provider credential failures, reconnect expiry spike, relay failure spike, memory pressure, cleanup backlog, egress at 70% and circuit-breaker activation at 90%.

## 16. Integration and Acceptance Testing

### 16.1 Test layers

| Layer | Scope | External services |
|---|---|---|
| Contract | HTTP status/envelopes, WSS commands/events, snapshots, errors | None |
| Unit | State machines, tokens, reservations, leases, rate limits, lifecycle, fake SFU | `FakeSfuConnectionApi` |
| Backend integration | Fastify routes, WSS and in-memory lifecycle | Optional fake provider |
| Browser E2E | Create/join, media UI, chat, host, reconnect, terminal states | Dedicated test backend/provider |
| Media smoke | Real permissions, SFU publish/subscribe, screen capture | Dedicated Cloudflare app |
| Network | Direct, forced relay, UDP-blocked TCP/TLS 443, offline/VPN | Controlled harness |
| Deployment | Health/readiness, restart, logs, rollback, redaction | Render test services |

### 16.2 Commands and layout

```text
pnpm test
pnpm e2e
pnpm e2e --project=chromium
pnpm e2e --project=firefox
```

Required paths:

```text
tests/contracts/**
tests/unit/**
tests/e2e/**
tests/fixtures/**
tests/network/**
playwright.config.ts
```

CI stores trace, video, screenshot, backend log and JSON event artifacts on failure. Artifacts redact token-like values, App Secret, TURN API token, invite query values and public IPs.

### 16.3 Deterministic fixtures

Fixtures provide isolated in-memory rooms, deterministic participant identities, fake camera/microphone streams, fake provider responses for success/partial success/stale session/401/429/5xx, bounded clocks for 15-second lease/30-second bootstrap/60-second grace/2-hour duration, a separate Cloudflare app for provider runs and real-browser permission/screen-capture smoke fixtures.

Production App Secret and TURN API token are never used by unit or contract tests.

### 16.4 Required assertions

- create/join with limits 2, 3 and 4 returns the specified status and provisional data;
- first WSS `room:join` consumes reservation and sends snapshot/media bootstrap;
- pre-bootstrap ordinary command returns `BOOTSTRAP_REQUIRED`, repeated bootstrap returns `ALREADY_BOOTSTRAPPED`;
- fifth participant returns HTTP `409`/`ROOM_FULL` without count change;
- invalid, expired, replayed and cross-room credentials do not consume capacity;
- participant states, occupancy and host election follow the canonical machines;
- explicit leave, grace expiry, last-participant close and host end are distinct outcomes;
- screen-share claim/lease/release fencing and `SCREEN_SHARE_BUSY` are deterministic;
- chat dedupe, bounded snapshot, `MESSAGE_TOO_LONG`, XSS-safe rendering and rate limits work;
- reconnect is accepted only before 60 seconds, rotates credentials and restores snapshot/media;
- Render restart produces state loss, not false restoration;
- direct ICE, forced relay and TCP/TLS 443 fallback are captured;
- no App Secret, TURN API token, invite or token-like value appears in response, bundle, logs or artifacts.

### 16.5 Browser and network matrix

Release browser projects: Chrome/Chromium 124+, Edge-equivalent Chromium 124+, Firefox 125+ and Safari 17.4+ smoke after screen-share confirmation. Required desktop OS targets are macOS 13+ and Windows 11. Mobile browsers are outside MVP and show a supported-desktop message.

Network profiles are `direct`, `UDP-blocked`, `TURN-forced`, `offline-10s`, `VPN-switch` and `backend-restart`. Each profile records the control method and expected terminal state. Forced relay must report `candidateType=relay`; UDP-blocked must pass through TCP/TLS 443 when the provider/network checkpoint supports it.

### 16.6 Release gate

Release is blocked by any failure in 2/3/4 participant create/join/SFU smoke, N+1 capacity, admission security, WSS bootstrap, canonical errors, host lifecycle, screen-share stale-release fencing, chat dedupe/limits, reconnect terminal boundary, TURN relay, readiness/restart/state-loss behavior or secret redaction.

Every mandatory assertion produces a deterministic artifact with expected HTTP status or `error.code`, event type, revision/sequence, track/lease state and final room state. Subjective statements such as “works quickly” or “may reconnect” are not release criteria.

## 17. Detailed Implementation Plan

Проект на момент drafting не существует. Все пути ниже имеют операцию `Create`; этот документ не создаёт их и не содержит production code.

### Phase 1 — Repository and workspace foundation

Create:

- `package.json` — root scripts, pinned Node/pnpm toolchain and workspace commands;
- `pnpm-workspace.yaml` — workspaces `apps/*` and `packages/*`;
- `pnpm-lock.yaml` — reproducible dependency graph;
- `tsconfig.base.json` — shared TypeScript strictness and path policy;
- `render.yaml` — source of truth for both Render services, root commands, health paths and environment bindings;
- `README.md` — local setup, architecture links, safe environment setup and test commands;
- `.gitignore` — excludes secrets, build output, traces and local artifacts;
- `.env.example` — names/types only, no usable secrets.

Definition of done: workspace installs from repository root; package filters resolve; no secret is committed; Render configuration uses repository root.

### Phase 2 — Shared contracts and admission

Create shared contract files:

- `packages/contracts/package.json`;
- `packages/contracts/tsconfig.json`;
- `packages/contracts/src/ids.ts`;
- `packages/contracts/src/tokens.ts`;
- `packages/contracts/src/room.ts`;
- `packages/contracts/src/commands.ts`;
- `packages/contracts/src/events.ts`;
- `packages/contracts/src/errors.ts`;

Create backend foundation:

- `apps/api/package.json`;
- `apps/api/tsconfig.json`;
- `apps/api/src/config/env.ts`;
- `apps/api/src/config/types.ts`;
- `apps/api/src/errors/error-codes.ts`;
- `apps/api/src/errors/error-envelope.ts`;
- `apps/api/src/validation/http-schemas.ts`;
- `apps/api/src/validation/ws-schemas.ts`;
- `apps/api/src/tokens/credential-generator.ts`;
- `apps/api/src/tokens/hash-store.ts`;
- `apps/api/src/tokens/token-service.ts`;
- `apps/api/src/rooms/room-store.ts`;
- `apps/api/src/rooms/room-service.ts`;
- `apps/api/src/participants/participant-service.ts`;
- `apps/api/src/participants/reservation-service.ts`;
- `apps/api/src/http/rooms-routes.ts`;
- `apps/api/src/http/status-route.ts`;
- `apps/api/src/http/health-route.ts`;
- `apps/api/src/http/ready-route.ts`;
- `apps/api/src/app.ts`;
- `apps/api/src/server.ts`.

Purpose: implement UUIDv4 identifiers, credential hashing, 30-second provisional reservation, atomic create/join/reconnect admission, public coarse status, conventional HTTP status mapping and startup validation.

### Phase 3 — WSS bootstrap and canonical command loop

Create:

- `apps/api/src/ws/socket-server.ts` — WSS transport and origin checks;
- `apps/api/src/ws/connection-manager.ts` — socket/participant bindings;
- `apps/api/src/ws/bootstrap-gate.ts` — first-message `room:join`/`room:reconnect` enforcement;
- `apps/api/src/ws/command-dispatcher.ts` — sole mutation entry point;
- `apps/api/src/ws/event-publisher.ts` — envelope creation and authorized broadcast;
- `apps/api/src/rooms/snapshot-service.ts` — atomic snapshot and sequence cutover;
- `apps/api/src/participants/heartbeat-service.ts` — liveness and disconnect transition;
- `apps/api/src/lifecycle/room-close-service.ts` — idempotent `closeRoom(reason)`;
- `apps/api/src/lifecycle/shutdown-service.ts` — SIGTERM handling.

Purpose: enforce WSS-first bootstrap, per-room serialization, revisions/sequences, idempotency, heartbeat, lifecycle and cleanup ordering.

### Phase 4 — Frontend room shell and control plane

Create frontend foundation:

- `apps/web/package.json`;
- `apps/web/tsconfig.json`;
- `apps/web/vite.config.ts`;
- `apps/web/index.html`;
- `apps/web/src/main.tsx`;
- `apps/web/src/App.tsx`;
- `apps/web/src/routes.tsx`;
- `apps/web/src/routes/home.tsx`;
- `apps/web/src/routes/room.tsx`;
- `apps/web/src/api/http-client.ts`;
- `apps/web/src/ws/socket-client.ts`;
- `apps/web/src/ws/command-dispatcher.ts`;
- `apps/web/src/ws/protocol.ts`;
- `apps/web/src/state/room-store.ts`;
- `apps/web/src/state/participant-store.ts`;
- `apps/web/src/state/signaling-store.ts`;
- `apps/web/src/state/reconnect-store.ts`;
- `apps/web/src/state/chat-store.ts`;
- `apps/web/src/state/media-store.ts`;
- `apps/web/src/state/error-store.ts`;
- `apps/web/src/support-matrix.ts`;
- `apps/web/src/styles.css`.

Create components:

- `apps/web/src/components/CreateRoomForm.tsx`;
- `apps/web/src/components/JoinRoomForm.tsx`;
- `apps/web/src/components/PreJoinPanel.tsx`;
- `apps/web/src/components/RoomLayout.tsx`;
- `apps/web/src/components/ParticipantGrid.tsx`;
- `apps/web/src/components/ParticipantTile.tsx`;
- `apps/web/src/components/ScreenShareTile.tsx`;
- `apps/web/src/components/LocalPreview.tsx`;
- `apps/web/src/components/ControlBar.tsx`;
- `apps/web/src/components/DevicePermissionError.tsx`;
- `apps/web/src/components/ParticipantList.tsx`;
- `apps/web/src/components/HostTransferDialog.tsx`;
- `apps/web/src/components/EndRoomDialog.tsx`;
- `apps/web/src/components/ChatPanel.tsx`;
- `apps/web/src/components/ChatMessageList.tsx`;
- `apps/web/src/components/ReactionPicker.tsx`;
- `apps/web/src/components/ConnectionStatus.tsx`;
- `apps/web/src/components/ReconnectOverlay.tsx`;
- `apps/web/src/components/RoomEndedScreen.tsx`.

Purpose: create/join/pre-join UI, canonical state reducers, WSS command flow, room rendering, terminal states and no-trust client UX.

### Phase 5 — Media, SFU and TURN

Create backend provider files:

- `apps/api/src/sfu/sfu-connection-api.ts` — provider-neutral interface;
- `apps/api/src/sfu/cloudflare-connection-api.ts` — native-fetch Connection API v1 adapter;
- `apps/api/src/sfu/session-service.ts` — publish/receive records and media generation;
- `apps/api/src/sfu/publication-service.ts` — publication mapping and provider result handling;
- `apps/api/src/turn/cloudflare-turn-client.ts` — credential generation and `iceServers` filtering;
- `apps/api/src/sfu/media-bootstrap-service.ts` — authorized `media:bootstrap` payload.

Create frontend media files:

- `apps/web/src/media/device-manager.ts` — camera/microphone permissions and local tracks;
- `apps/web/src/media/cloudflare-sfu-client.ts` — direct browser/SFU adapter;
- `apps/web/src/media/screen-share.ts` — getDisplayMedia and lease-linked publication;
- `apps/web/src/media/track-reconciler.ts` — snapshot/media-generation reconciliation.

Purpose: direct media path, per-track failure handling, ICE/TURN fallback, media bootstrap and provider cleanup.

### Phase 6 — Host, lease, chat, reactions and reconnect

Create backend files:

- `apps/api/src/host/host-service.ts`;
- `apps/api/src/host/host-election.ts`;
- `apps/api/src/screen-share/lease-service.ts`;
- `apps/api/src/screen-share/lease-cleanup.ts`;
- `apps/api/src/chat/chat-service.ts`;
- `apps/api/src/chat/chat-dedupe.ts`;
- `apps/api/src/reactions/reaction-service.ts`;
- `apps/api/src/reconnect/reconnect-service.ts`;
- `apps/api/src/reconnect/grace-timer-service.ts`;
- `apps/api/src/rate-limit/token-bucket.ts`;
- `apps/api/src/rate-limit/rate-limit-config.ts`;

Create frontend files:

- `apps/web/src/chat/chat-controller.ts`;
- `apps/web/src/reconnect/reconnect-controller.ts`;
- `apps/web/src/reconnect/reconnect-backoff.ts`;

Purpose: implement approved state machines, host transfer/election, screen lease fencing, chat deduplication, reactions, bounded reconnect and validated token buckets.

### Phase 7 — Operations hardening

Create:

- `apps/api/src/logging/logger.ts`;
- `apps/api/src/logging/redaction.ts`;
- `apps/api/src/observability/metrics.ts`;
- `apps/api/src/observability/events.ts`;
- `apps/api/src/ready.ts`;
- `apps/api/src/shutdown.ts`;
- `apps/web/src/telemetry/redaction.ts`;
- `ops/README.md`;
- `ops/runbooks/render-restart.md`;
- `ops/runbooks/sfu-unavailable.md`;
- `ops/runbooks/turn-failure.md`;
- `ops/runbooks/quota-circuit-breaker.md`;
- `ops/runbooks/rollback.md`.

Purpose: safe logs, metrics, readiness/shutdown, incident response, quota controls and rollback documentation.

### Phase 8 — Tests and release gate

Create:

- `playwright.config.ts`;
- `tests/contracts/http-contracts.test.ts`;
- `tests/contracts/ws-contracts.test.ts`;
- `tests/contracts/snapshot-contracts.test.ts`;
- `tests/unit/tokens.test.ts`;
- `tests/unit/admission.test.ts`;
- `tests/unit/state-machines.test.ts`;
- `tests/unit/host-election.test.ts`;
- `tests/unit/screen-share-lease.test.ts`;
- `tests/unit/chat-and-rate-limits.test.ts`;
- `tests/unit/reconnect.test.ts`;
- `tests/unit/sfu-adapter.test.ts`;
- `tests/fixtures/fake-media.ts`;
- `tests/fixtures/fake-sfu.ts`;
- `tests/fixtures/room-fixture.ts`;
- `tests/fixtures/redaction-fixture.ts`;
- `tests/e2e/create-join.spec.ts`;
- `tests/e2e/media.spec.ts`;
- `tests/e2e/screen-share.spec.ts`;
- `tests/e2e/host-lifecycle.spec.ts`;
- `tests/e2e/chat-reactions.spec.ts`;
- `tests/e2e/reconnect.spec.ts`;
- `tests/e2e/render-restart.spec.ts`;
- `tests/e2e/security-redaction.spec.ts`;
- `tests/network/direct.profile.ts`;
- `tests/network/udp-blocked.profile.ts`;
- `tests/network/turn-forced.profile.ts`;
- `tests/network/offline-vpn.profile.ts`;

Purpose: deterministic contract/unit/integration/E2E coverage and release artifacts for every mandatory acceptance row.

## 18. File-by-File Change Plan

Все перечисленные операции — `Create`, потому что исходного проекта нет. Ниже приведён exhaustive inventory будущих файлов; glob-only placeholders не используются.

### 18.1 Repository and package files

| File | Purpose |
|---|---|
| `package.json` | Root scripts, toolchain versions and workspace commands |
| `pnpm-workspace.yaml` | Workspace package discovery |
| `pnpm-lock.yaml` | Reproducible dependency lockfile |
| `tsconfig.base.json` | Shared strict TypeScript configuration |
| `render.yaml` | Render source of truth for Static Site and Web Service |
| `README.md` | Setup, architecture, commands and operational links |
| `.gitignore` | Secret/build/test artifact exclusions |
| `.env.example` | Non-secret configuration names and examples |
| `packages/contracts/package.json` | Shared contract package metadata |
| `packages/contracts/tsconfig.json` | Shared contract TypeScript build |
| `apps/api/package.json` | Backend scripts/dependencies |
| `apps/api/tsconfig.json` | Backend TypeScript build |
| `apps/web/package.json` | Frontend scripts/dependencies |
| `apps/web/tsconfig.json` | Frontend TypeScript build |
| `apps/web/vite.config.ts` | Vite build and alias configuration |
| `apps/web/index.html` | Static frontend entry document |

### 18.2 Shared contracts

| File | Purpose |
|---|---|
| `packages/contracts/src/ids.ts` | UUIDv4 identifier schemas and validators |
| `packages/contracts/src/tokens.ts` | Token kinds, TTL metadata and safe token references |
| `packages/contracts/src/room.ts` | Room, participant, track, lease and snapshot models |
| `packages/contracts/src/commands.ts` | WSS command envelope and payload schemas |
| `packages/contracts/src/events.ts` | WSS event/ack envelope and payload schemas |
| `packages/contracts/src/errors.ts` | Error codes, nested error object and HTTP mapping |

### 18.3 Backend runtime and HTTP

| File | Purpose |
|---|---|
| `apps/api/src/app.ts` | Compose config, routes, WSS and domain services |
| `apps/api/src/server.ts` | Start HTTP/WSS server on Render `PORT` |
| `apps/api/src/config/env.ts` | Parse/validate environment variables |
| `apps/api/src/config/types.ts` | Typed runtime configuration |
| `apps/api/src/http/rooms-routes.ts` | Create/join/reconnect bootstrap routes |
| `apps/api/src/http/status-route.ts` | Public coarse room status |
| `apps/api/src/http/health-route.ts` | Liveness response |
| `apps/api/src/http/ready-route.ts` | Readiness response |
| `apps/api/src/errors/error-codes.ts` | Canonical error code registry |
| `apps/api/src/errors/error-envelope.ts` | Safe nested error serialization |
| `apps/api/src/validation/http-schemas.ts` | HTTP request/response validation |
| `apps/api/src/validation/ws-schemas.ts` | WSS command/event validation |

### 18.4 Backend room, token and lifecycle services

| File | Purpose |
|---|---|
| `apps/api/src/rooms/room-store.ts` | In-memory room aggregate storage |
| `apps/api/src/rooms/room-service.ts` | Create/find/admit room operations |
| `apps/api/src/rooms/snapshot-service.ts` | Atomic snapshot and gap recovery |
| `apps/api/src/participants/participant-service.ts` | Participant states and occupancy |
| `apps/api/src/participants/reservation-service.ts` | 30-second provisional reservations |
| `apps/api/src/participants/heartbeat-service.ts` | Liveness, disconnect and grace timer trigger |
| `apps/api/src/tokens/credential-generator.ts` | CSPRNG base64url credentials and UUIDs |
| `apps/api/src/tokens/hash-store.ts` | HMAC hash storage and revocation |
| `apps/api/src/tokens/token-service.ts` | Issue, bind, validate and rotate tokens |
| `apps/api/src/lifecycle/room-close-service.ts` | Idempotent closeRoom and cleanup order |
| `apps/api/src/lifecycle/shutdown-service.ts` | SIGTERM stop-admission and cleanup |
| `apps/api/src/ready.ts` | Provider/config readiness check |
| `apps/api/src/shutdown.ts` | Process shutdown composition |

### 18.5 Backend WSS and domain features

| File | Purpose |
|---|---|
| `apps/api/src/ws/socket-server.ts` | WSS server and origin check |
| `apps/api/src/ws/connection-manager.ts` | Socket bindings and close handling |
| `apps/api/src/ws/bootstrap-gate.ts` | First-message join/reconnect gate |
| `apps/api/src/ws/command-dispatcher.ts` | Per-room serialized mutation path |
| `apps/api/src/ws/event-publisher.ts` | Authorized ack/event broadcast |
| `apps/api/src/host/host-service.ts` | Manual host transfer |
| `apps/api/src/host/host-election.ts` | Deterministic automatic election |
| `apps/api/src/screen-share/lease-service.ts` | Claim/release state machine |
| `apps/api/src/screen-share/lease-cleanup.ts` | TTL, disconnect and generation cleanup |
| `apps/api/src/chat/chat-service.ts` | Plain-text validation and bounded chat |
| `apps/api/src/chat/chat-dedupe.ts` | 24-hour client message dedupe |
| `apps/api/src/reactions/reaction-service.ts` | Reaction enum and ephemeral broadcast |
| `apps/api/src/reconnect/reconnect-service.ts` | Reconnect acceptance and rotation |
| `apps/api/src/reconnect/grace-timer-service.ts` | 60-second server grace handling |
| `apps/api/src/rate-limit/token-bucket.ts` | Token-bucket implementation |
| `apps/api/src/rate-limit/rate-limit-config.ts` | Validated capacity/rate/key config |

### 18.6 SFU, TURN, logging and observability

| File | Purpose |
|---|---|
| `apps/api/src/sfu/sfu-connection-api.ts` | Provider-neutral SFU interface |
| `apps/api/src/sfu/cloudflare-connection-api.ts` | Cloudflare Connection API v1 implementation |
| `apps/api/src/sfu/session-service.ts` | Publish/receive session records |
| `apps/api/src/sfu/publication-service.ts` | Track publication/subscription mapping |
| `apps/api/src/sfu/media-bootstrap-service.ts` | Authorized media bootstrap payload |
| `apps/api/src/turn/cloudflare-turn-client.ts` | TURN credential generation |
| `apps/api/src/logging/logger.ts` | Structured logging |
| `apps/api/src/logging/redaction.ts` | Secret/token/chat redaction |
| `apps/api/src/observability/metrics.ts` | Metrics emission |
| `apps/api/src/observability/events.ts` | Operational event definitions |

### 18.7 Frontend routes, transport, state and media

| File | Purpose |
|---|---|
| `apps/web/src/main.tsx` | Frontend entry |
| `apps/web/src/App.tsx` | Application composition |
| `apps/web/src/routes.tsx` | Route registration |
| `apps/web/src/routes/home.tsx` | Create room page |
| `apps/web/src/routes/room.tsx` | Pre-join, room, reconnect and terminal states, including `RoomEndedScreen` |
| `apps/web/src/api/http-client.ts` | Bootstrap/read-only HTTP client |
| `apps/web/src/ws/socket-client.ts` | WSS transport |
| `apps/web/src/ws/command-dispatcher.ts` | Command IDs, pending acks and cutover |
| `apps/web/src/ws/protocol.ts` | Shared wire envelope handling |
| `apps/web/src/state/room-store.ts` | Room state/revision/sequence |
| `apps/web/src/state/participant-store.ts` | Participant and host state |
| `apps/web/src/state/signaling-store.ts` | Socket/bootstrap state |
| `apps/web/src/state/reconnect-store.ts` | Retry and recovery state |
| `apps/web/src/state/chat-store.ts` | Pending/accepted/failed chat rows |
| `apps/web/src/state/media-store.ts` | Local/remote track and SFU state |
| `apps/web/src/state/error-store.ts` | User-facing errors and terminal state |
| `apps/web/src/media/device-manager.ts` | Camera/microphone permissions and tracks |
| `apps/web/src/media/cloudflare-sfu-client.ts` | Direct browser/SFU adapter |
| `apps/web/src/media/screen-share.ts` | getDisplayMedia and lease flow |
| `apps/web/src/media/track-reconciler.ts` | Track generation and stale cleanup |
| `apps/web/src/chat/chat-controller.ts` | Chat command/ack behavior |
| `apps/web/src/reconnect/reconnect-controller.ts` | HTTP/WSS/media recovery |
| `apps/web/src/reconnect/reconnect-backoff.ts` | Full-jitter retry schedule |
| `apps/web/src/support-matrix.ts` | Browser and capability gates |
| `apps/web/src/telemetry/redaction.ts` | Frontend telemetry filtering |
| `apps/web/src/styles.css` | Responsive desktop-first styling |

### 18.8 Frontend components

| File | Purpose |
|---|---|
| `apps/web/src/components/CreateRoomForm.tsx` | Create form and capacity selection |
| `apps/web/src/components/JoinRoomForm.tsx` | Invite join form |
| `apps/web/src/components/PreJoinPanel.tsx` | Device preview and bootstrap entry |
| `apps/web/src/components/RoomLayout.tsx` | Room composition |
| `apps/web/src/components/ParticipantGrid.tsx` | Participant layout |
| `apps/web/src/components/ParticipantTile.tsx` | Camera/mic participant tile |
| `apps/web/src/components/ScreenShareTile.tsx` | Screen publication tile |
| `apps/web/src/components/LocalPreview.tsx` | Local preview |
| `apps/web/src/components/ControlBar.tsx` | Camera/mic/screen/leave controls |
| `apps/web/src/components/DevicePermissionError.tsx` | Permission/device errors |
| `apps/web/src/components/ParticipantList.tsx` | Participant and host list |
| `apps/web/src/components/HostTransferDialog.tsx` | Transfer confirmation |
| `apps/web/src/components/EndRoomDialog.tsx` | Host end confirmation |
| `apps/web/src/components/ChatPanel.tsx` | Chat input/panel |
| `apps/web/src/components/ChatMessageList.tsx` | Safe chat rendering |
| `apps/web/src/components/ReactionPicker.tsx` | Reaction controls |
| `apps/web/src/components/ConnectionStatus.tsx` | Signaling/media status |
| `apps/web/src/components/ReconnectOverlay.tsx` | Retry and terminal recovery UX |
| `apps/web/src/components/RoomEndedScreen.tsx` | End/state-loss screen |

### 18.9 Tests and operations

| File | Purpose |
|---|---|
| `playwright.config.ts` | Browser projects, traces and artifacts |
| `tests/contracts/http-contracts.test.ts` | HTTP status/envelope contract |
| `tests/contracts/ws-contracts.test.ts` | Command/event contract |
| `tests/contracts/snapshot-contracts.test.ts` | Snapshot/revision/sequence contract |
| `tests/unit/tokens.test.ts` | Credential binding, rotation and replay |
| `tests/unit/admission.test.ts` | Capacity, reservation and join limits |
| `tests/unit/state-machines.test.ts` | Room/participant/track transitions |
| `tests/unit/host-election.test.ts` | Manual/automatic host behavior |
| `tests/unit/screen-share-lease.test.ts` | TTL and generation fencing |
| `tests/unit/chat-and-rate-limits.test.ts` | Bounded chat, dedupe and token buckets |
| `tests/unit/reconnect.test.ts` | Grace window and recovery |
| `tests/unit/sfu-adapter.test.ts` | Fake provider mappings/retries |
| `tests/fixtures/fake-media.ts` | Deterministic camera/mic streams |
| `tests/fixtures/fake-sfu.ts` | Fake `SfuConnectionApi` |
| `tests/fixtures/room-fixture.ts` | Isolated room and participant setup |
| `tests/fixtures/redaction-fixture.ts` | Secret leakage assertions |
| `tests/e2e/create-join.spec.ts` | Create/join/capacity flows |
| `tests/e2e/media.spec.ts` | Camera/microphone/SFU flows |
| `tests/e2e/screen-share.spec.ts` | Lease and screen publication |
| `tests/e2e/host-lifecycle.spec.ts` | Transfer/election/end |
| `tests/e2e/chat-reactions.spec.ts` | Chat/reactions/security |
| `tests/e2e/reconnect.spec.ts` | Signaling/media reconnect |
| `tests/e2e/render-restart.spec.ts` | State loss and terminal UI |
| `tests/e2e/security-redaction.spec.ts` | Browser/log/artifact secret checks |
| `tests/network/direct.profile.ts` | Direct ICE profile |
| `tests/network/udp-blocked.profile.ts` | TCP/TLS fallback profile |
| `tests/network/turn-forced.profile.ts` | Relay profile |
| `tests/network/offline-vpn.profile.ts` | Offline/VPN transition profile |
| `ops/README.md` | Operational entry point |
| `ops/runbooks/render-restart.md` | Render restart/state-loss procedure |
| `ops/runbooks/sfu-unavailable.md` | SFU incident procedure |
| `ops/runbooks/turn-failure.md` | TURN/relay procedure |
| `ops/runbooks/quota-circuit-breaker.md` | Cost/capacity procedure |
| `ops/runbooks/rollback.md` | Deployment rollback procedure |

## 19. Open Decisions

Все авторские архитектурные решения, выявленные на этапе аудита, закрыты в этом draft. Не следует добавлять новые implementation choices без изменения соответствующего подтверждённого раздела.

Остаются внешние release checkpoints, а не решения автора:

- повторно проверить актуальность Cloudflare Realtime SFU Connection API v1 paths, payloads и negotiation recipes;
- проверить актуальность Cloudflare SFU/TURN pricing, shared egress allowance и billing behavior;
- настроить и проверить Cloudflare billing alerts на 70% и circuit breaker на 90%;
- проверить доступность Cloudflare Realtime из целевых сетей;
- подтвердить TURN forced relay и TCP/TLS 443 в контролируемых сетевых профилях;
- выполнить Safari 17.4+ smoke test для screen sharing и tab audio;
- подтвердить реальное поведение Render Free, cold start, WebSocket restart и `render.yaml` schema в целевом account;
- определить фактическую retention policy логов/тестовых артефактов в Render/provider tooling до production.

Если checkpoint не пройден, это не разрешает implementer-у самостоятельно менять provider, transport или room lifecycle. Нужно остановить соответствующую release phase и зарегистрировать отдельное архитектурное изменение.

## 20. Alternatives Considered

### 20.1 Browser host как media gateway

**Pros:** меньше provider-side coordination в простом прототипе.

**Cons:** уход создателя может оборвать media всей комнаты; browser не является trusted authority; host transfer и reconnect становятся зависимыми от конкретного клиента.

**Reason for rejection:** не соответствует требованию отделить administrative host от media transport.

### 20.2 Peer-to-peer mesh

**Pros:** отсутствие отдельного SFU для маленькой комнаты; прямые соединения между browser.

**Cons:** растёт число uplink/downlink connections, сильнее зависимость от NAT, сложнее одинаковое качество, screen-share arbitration, reconnect и bandwidth control.

**Reason for rejection:** не выбран для основной модели даже при лимите 4 участника.

### 20.3 SFU на Render Free

**Pros:** единый deployment surface.

**Cons:** Render Free не является подходящей средой для устойчивого SFU media traffic, UDP/TCP ingress, bandwidth/CPU и lifecycle requirements.

**Reason for rejection:** Render используется только для frontend и signaling; SFU вынесен в Cloudflare Realtime.

### 20.4 Self-hosted SFU/TURN

**Pros:** больше контроля над provider, сетями и потенциальной стоимостью.

**Cons:** требуются публичный UDP/TCP ingress, VM/CPU/bandwidth, patching, monitoring, firewall и on-call.

**Reason for rejection:** не входит в MVP; остаётся future/reserve option после отдельного operational design.

### 20.5 PostgreSQL/shared state в MVP

**Pros:** recovery across restart, multi-instance readiness и persistent storage.

**Cons:** дополнительные сервисы, schema/migrations, retention/privacy obligations и scope, не нужный для временной комнаты.

**Reason for rejection:** MVP допускает потерю комнаты при Render restart; persistent/shared state отложен.

### 20.6 E2EE поверх SFU

**Pros:** меньше доверия к SFU provider для media confidentiality.

**Cons:** отдельная key management model, browser compatibility, rotation/recovery complexity и дополнительные tests.

**Reason for rejection:** standard WebRTC encryption принят; full E2EE не входит в MVP.

### 20.7 HTTP mutation wrappers

**Pros:** проще вызывать отдельные операции без постоянного WSS.

**Cons:** два mutation paths, сложнее ordering/idempotency/revision semantics и риск расхождения HTTP/WSS authorization.

**Reason for rejection:** после bootstrap все room mutations идут через единый последовательный WSS command loop.

### 20.8 Tombstone для завершённых комнат

**Pros:** можно различать `ROOM_ENDED` и неизвестный roomId, улучшая UX старой ссылки.

**Cons:** дополнительное состояние и retention, потенциальное раскрытие факта существования комнаты.

**Reason for rejection:** MVP не хранит tombstone; после удаления старые и неизвестные room IDs получают общий `ROOM_NOT_FOUND`.

### 20.9 Отдельный connection-error route

**Pros:** отдельный URL для terminal connection failure.

**Cons:** теряется room context, добавляется маршрут без продуктовой необходимости и усложняется navigation.

**Reason for rejection:** terminal connection states остаются внутри `/room/:roomId`.

## Appendix A — Security and Abuse Controls

### A.1 Security model

MVP использует bearer-link access без аккаунтов. Invite URL является секретом доступа к комнате; любой, кто получил действующий invite credential, может попытаться войти до закрытия комнаты и при наличии capacity. Поэтому безопасность строится на высокой энтропии credentials, коротких session TTL, rate limits, server-side authorization и отсутствии лишних данных в public responses.

Backend является единственным источником доверия для room existence/status, participant membership, host role, screen-share lease, token validity/generation и publication mapping/provider permissions.

### A.2 Credential generation and storage

- `roomId`, `participantId`, `messageId`, `eventId`, `commandId` генерируются как UUIDv4.
- Invite/session/reconnect credentials генерируются CSPRNG как 32-байтовые random base64url values.
- Backend хранит invite, participant и reconnect credentials только как HMAC-SHA-256 hashes.
- Сравнение hash выполняется constant-time способом.
- Каждый participant token привязан к `roomId`, `participantId` и `connectionGeneration`.
- Reconnect token привязан к `roomId` и `participantId`, ротируется атомарно после успешного reconnect и становится недействительным после rotation.
- Invite TTL — 24 часа, participant/bootstrap token TTL — 5 минут, reconnect token cryptographic TTL — 30 минут, но server acceptance window — только 60 секунд.
- Bootstrap reservation TTL — 30 секунд и не продлевает token TTL.
- `closeRoom` отзывает все hashes и уничтожает room memory.

Token-like values не попадают в URL после initial navigation, console logs, structured logs, telemetry, screenshots, error bodies или exception messages. Invite query value не должен записываться в access logs/referrer data без redaction policy.

### A.3 HTTP and WSS authentication

HTTP:

- `POST /api/rooms` authenticates by rate limit and validated input;
- `GET /api/rooms/:roomId` public but coarse and non-sensitive;
- `POST /join` validates invite hash, room status, capacity and normalized display name;
- `POST /reconnect` validates reconnect hash, participant identity, room membership and grace window;
- health/readiness expose only safe operational data.

WSS:

- origin is checked against `APP_ORIGIN`;
- participant/bootstrap token is checked at WSS authentication boundary;
- first application command must be `room:join` or `room:reconnect`;
- socket binding is `(roomId, participantId, connectionGeneration)`;
- commands from another room, participant or generation are rejected;
- ordinary commands before bootstrap return `BOOTSTRAP_REQUIRED`;
- repeated bootstrap returns `ALREADY_BOOTSTRAPPED`;
- closing a socket never grants host or screen-share rights to a replacement socket without successful reconnect validation.

### A.4 Origin, CORS and browser policy

- Production frontend is HTTPS-only.
- Production signaling is WSS-only.
- CORS allowlist is limited to `APP_ORIGIN`.
- WebSocket origin allowlist is checked independently of CORS.
- `APP_ORIGIN` and `PUBLIC_APP_URL` are validated as HTTPS URLs at startup.
- Browser security headers include a restrictive `Referrer-Policy` so invite credentials are not forwarded to unrelated origins.
- After initial navigation, frontend removes or replaces invite query data where this does not break the active bootstrap flow.
- The application does not expose a public participant directory, chat history or provider diagnostics.

### A.5 Admission and abuse controls

Admission is atomic within one room serialization boundary. It validates:

1. room status;
2. invite hash and TTL;
3. join rate limit key `roomId + source IP + inviteCredential hash`;
4. normalized `displayName` length `1..64`;
5. participant/provisional reservation counts;
6. selected room limit and `MAX_ROOM_PARTICIPANTS` ceiling;
7. circuit-breaker and `MAX_ACTIVE_ROOMS` capacity.

Default token buckets:

| Dimension | Capacity/rate | Key |
|---|---|---|
| `create` | 5 per 10 minutes | source IP |
| `join` | 3 per 60 seconds | roomId + source IP + invite credential hash |
| `chat` | refill 5 per 10 seconds, burst capacity 10 | roomId + participantId |
| `reaction` | refill 10 per 10 seconds, burst capacity 20 | roomId + participantId |
| `screenClaim` | 3 per 60 seconds | roomId + participantId |
| `reconnect` | 6 per 90 seconds | roomId + participantId/source IP as configured |
| `hostTransfer` | 3 per 60 seconds | roomId + participantId |

Rate-limit settings are validated from `RATE_LIMIT_CONFIG`. Exceeded limits return `RATE_LIMITED` and mandatory `retryAfterMs`.

### A.6 Command safety and idempotency

- Every command has UUIDv4 `commandId`.
- Chat uses `clientMessageId` to deduplicate retries for 24 hours.
- `room:end-request` is idempotent through `closeRoom`.
- `screen-share:release` is safe to repeat and fenced by claim/generation.
- Host transfer checks current `hostParticipantId` and optional `expectedRoomRevision`.
- Replayed participant/reconnect token generations are rejected as `TOKEN_REPLAYED`.
- Cross-room credentials are rejected as `TOKEN_CROSS_ROOM`.
- Unknown or oversized commands do not mutate `roomRevision`.
- A command that fails authorization or validation does not partially update room state.

### A.7 Chat and content safety

- Chat accepts plain text only.
- Backend enforces `MAX_MESSAGE_LENGTH=1000` UTF-8 characters and snapshot limit 100 messages/256 KiB.
- Frontend renders text using safe text nodes; it does not interpret HTML or script-like payloads.
- Links are not auto-executed and must be handled without unsafe HTML injection.
- Chat payloads are never logged in full.
- Reactions accept only `like`, `dislike`, `heart`, `eyes`.
- Files, images and rich content are rejected as out of scope.

### A.8 Screen-share abuse controls

- Screen sharing requires an active server lease.
- Browser picker opens only after `reserved` ack.
- Only one lease can be `reserved` or `active` at a time.
- Reservation expires after 15 seconds; publication acknowledgement must arrive within 10 seconds.
- Release checks `claimId + generation + connectionGeneration`.
- A stale participant cannot release a newer participant's lease.
- Disconnect and browser `track.onended` trigger cleanup.
- Reconnect cannot inherit a lease automatically.
- Screen share stops during room close and provider cleanup.

### A.9 Media and provider secret safety

Browser may receive `appId`, `iceServers`, publish/receive SFU session data required for direct media connection and authorized publication metadata.

Browser must never receive:

- `CF_REALTIME_SFU_APP_SECRET`;
- `TURN_KEY_API_TOKEN`;
- TURN key ID when not required by the returned provider payload;
- universal admin credentials;
- another participant's token or private provider diagnostics.

Provider 401/403 details are mapped to safe `SFU_UNAVAILABLE`; internal authorization responses and stack traces are not forwarded.

### A.10 Privacy boundaries

- No account identity, profile or persistent user record is created.
- Room state and chat disappear after room removal.
- Invite URL is treated as a bearer secret; UI should warn users not to publish it publicly if product copy includes security guidance.
- Standard WebRTC encryption is used; this does not provide E2EE from SFU.
- Public IPs and detailed network identifiers are not persisted without an approved privacy policy.
- Observability retains aggregate connection/provider metrics and redacted error categories, not media or full chat content.
- Test artifacts redact tokens, invite values, App Secret, TURN API token and public IPs.

### A.11 Security failure responses

All failure responses use safe nested errors:

```json
{
  "error": {
    "code": "TOKEN_REPLAYED",
    "message": "The session credential is no longer valid"
  }
}
```

The public message must not reveal whether a hash existed, which room member owns a credential, which provider credential failed, or where an internal stack trace originated.

## Appendix B — Failure and Recovery Scenarios

### B.1 Recovery principles

- Ошибка одного слоя не должна маскироваться под ошибку другого слоя.
- Signaling и media status отображаются отдельно.
- Retry применяется только к transient failures с bounded backoff.
- Ни один retry не создаёт новую комнату автоматически.
- Любой terminal state должен иметь явный пользовательский outcome и не оставлять бесконечный spinner.
- Server-side state и credentials всегда важнее optimistic client state.
- Cleanup должен быть idempotent и fenced by generation, claim или room lifecycle.

### B.2 Failure matrix

| Сценарий | Detection | Backend behavior | Frontend behavior | Terminal outcome |
|---|---|---|---|---|
| Invalid/unknown room | `GET status`/join returns `ROOM_NOT_FOUND` | Не создаёт participant/reservation | Показывает room unavailable | New-room CTA |
| Expired/invalid invite | Join validation | HTTP `401` + nested `INVITE_EXPIRED`/`INVITE_INVALID` | Показывает invalid link | No retry without new link |
| Room full | Atomic admission | HTTP `409` + `ROOM_FULL`, capacity unchanged | Показывает room full | User may create another room |
| Capacity circuit breaker | Admission check | HTTP `503` + `CAPACITY_LIMITED` + `retryAfterMs` | Показывает temporary unavailability | Retry create after delay |
| WSS opened, wrong first command | Bootstrap gate | WSS nested `BOOTSTRAP_REQUIRED` | Does not send ordinary commands | Retry correct bootstrap |
| WSS invalid token | Auth/generation check | Rejects socket/command with safe token error | Ends bootstrap flow | New join/reconnect required |
| Replayed token | Generation/hash check | `TOKEN_REPLAYED`, no state mutation | Clears stale session and reports failure | New bootstrap required |
| Permission denied camera | `getUserMedia` | Room membership remains valid | Shows device-specific error, allows join without camera | Media source disabled |
| Permission denied microphone | `getUserMedia` | Room membership remains valid | Shows microphone error, camera can continue | Media source disabled |
| Screen picker cancelled | Browser API | Releases exact reserved lease | Returns to idle screen-share UI | Next claim allowed |
| Screen publish failure | Provider result/timeout | Lease enters releasing; other tracks unchanged | Shows media error and release state | Next claim after cleanup |
| Second screen claim | Lease state | `SCREEN_SHARE_BUSY`, no picker opened | Shows owner-busy message | Retry after stopped event |
| Stale screen release | Claim/generation mismatch | Ignore release; keep newer lease | Reconcile from server event | No user-visible corruption |
| Signaling connection loss | WSS close/heartbeat timeout | Participant becomes temporary disconnected; grace timer starts | `signaling_lost` → reconnecting | Recover or `RECONNECT_EXPIRED` |
| Media connection loss only | ICE/peer state | Keep room/signaling state; issue media recovery | `media-reconnecting` | Restore or `SFU_UNAVAILABLE` |
| Reconnect before 60s | HTTP reconnect + WSS command | Rotate token/generation and restore snapshot | Restore snapshot then media | Connected |
| Reconnect after 60s | Grace timer/command validation | `RECONNECT_EXPIRED`, participant left, host transfer if needed | Terminal reconnect overlay | New-room CTA |
| Render restart | Process restart/state absence | Old room cannot be restored | `STATE_LOST`/`RECONNECT_EXPIRED`, no false chat | New-room CTA |
| SFU `401/403` | Provider response | `SFU_UNAVAILABLE`, credential alert | Media error; signaling may remain | Operational intervention |
| SFU `408/429/5xx` | Provider/network response | Bounded retry, no duplicate publications | Media recovering state | Error if retry exhausted |
| TURN credential failure | Credential API error | Media bootstrap failure, room remains | Media-only failure | Retry within room policy |
| UDP blocked | ICE candidate result | No application mutation | Browser tries TCP/TLS fallback | Relay connection or media error |
| Host disconnect | Heartbeat/grace | Keep host role during 60s | Show host temporarily disconnected | Auto-election after expiry |
| Host returns before grace | Reconnect accepted | Preserve host role | Reconcile host state | Connected as host |
| Host grace expiry | Grace timer | Participant left; deterministic auto-election | All clients receive host change | Room continues if others remain |
| Explicit host end | `room:end-request` auth | `closeRoom("host_end")` and cleanup | All clients show ended screen | No old-link recovery |
| Last participant leaves | Occupancy transition | `closeRoom("last_participant_left")` | Remaining sockets none | Room removed |
| Max room duration | Timer | `closeRoom("max_duration")` | Room ended message | New-room CTA |
| Backend shutdown | `SIGTERM` | Stop admission, close rooms/tracks/sockets | Terminal state if socket closes | New-room CTA |
| Chat rate limit | Token bucket | `RATE_LIMITED` + `retryAfterMs` | Pending row fails with retry feedback | User may retry |
| Chat too long/XSS-like | Validation/rendering | `MESSAGE_TOO_LONG`/safe text handling | Displays error or plain text | No state corruption |
| Provider cleanup failure | Cleanup telemetry | Continue idempotent cleanup; log alert | Do not claim media restored | Operational follow-up |

### B.3 Signaling failure recovery

1. Browser detects socket close, missed heartbeat or transport error.
2. Frontend preserves local UI context but marks signaling unavailable.
3. Backend marks participant `temporarily_disconnected` once the socket is considered lost.
4. Frontend calls HTTP reconnect only while the 60-second server window may still be open.
5. Backend creates a 30-second reconnect reservation and returns fresh bootstrap/session token.
6. First WSS message is `room:reconnect`.
7. Backend rotates reconnect token and `connectionGeneration` atomically.
8. Backend sends snapshot and media bootstrap.
9. Frontend applies snapshot cutover, then restores media.

If the server window closes during the client retry deadline, the final result is `RECONNECT_EXPIRED`, not a late successful restore.

### B.4 Media failure recovery

Media failure does not automatically remove participant membership when signaling is healthy.

1. Track/provider adapter identifies source and session affected.
2. Frontend reports per-source status and keeps unaffected tracks.
3. For live sessions, attempt one ICE restart.
4. For closed sessions, create new publish/receive sessions from fresh `media:bootstrap` data.
5. Republish enabled local sources under a new generation.
6. Resubscribe to current authorized publications.
7. Remove stale remote tracks after reconciliation.

If media remains unavailable, show `SFU_UNAVAILABLE` or device-specific error while keeping signaling status accurate.

### B.5 Stale generation and race recovery

Generation fencing handles races such as:

- old socket closes after a new reconnect is accepted;
- old screen-share release arrives after a newer claim;
- old publication result arrives after a new media generation;
- duplicate host transfer arrives after current host changed;
- delayed provider cleanup runs after room close.

Every such operation checks the relevant room, participant, connection, claim or media generation. Stale operations are ignored or return a safe conflict; they never overwrite newer state.

### B.6 Terminal state rules

The frontend must stop retrying and show a terminal state when it receives:

- `ROOM_NOT_FOUND`;
- `ROOM_FULL`;
- `ROOM_ENDED` before removal, if received during active lifecycle;
- `RECONNECT_EXPIRED`;
- `STATE_LOST`;
- non-retryable `SFU_UNAVAILABLE`;
- invalid/replayed/cross-room credentials;
- unsupported browser capability required by the attempted action.

Terminal screens offer a new-room CTA but never silently call `POST /api/rooms` on behalf of the user.

### B.7 Recovery acceptance assertions

Every recovery test records:

- triggering event and simulated failure mode;
- HTTP status and nested `error.code` where applicable;
- WSS event/ack types;
- `roomRevision` and `eventSequence` before/after recovery;
- participant, track and lease state;
- final room state;
- retry count and elapsed deadline;
- absence of token/provider secret leakage.
