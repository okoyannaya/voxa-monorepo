# Техническое задание: временные видеоконференции

* **Версия:** 0.2 — исходный контур после EGM resolve
* **Дата:** 2026-12-08
* **Статус:** нормативный MVP-контракт; внешние vendor-проверки вынесены в отдельные checkpoint-ы
* **Автор исходной идеи:** okoyannaya
* **Код:** на этом этапе не пишется; документ предназначен для согласования и последующей реализации

## Декомпозиция реализации

Подробные требования разделены по подпроектам в отдельных файлах:

- [Индекс подпроектов](./00-subprojects-index.md)
- [Общие контракты](./01-shared-contracts.md)
- [Frontend](./02-frontend.md)
- [Backend и signaling](./03-backend-signaling.md)
- [Cloudflare Realtime SFU](./04-sfu-cloudflare.md)
- [STUN/TURN](./05-stun-turn.md)
- [Render и эксплуатация](./06-render-deployment-operations.md)
- [Интеграционное тестирование](./07-integration-testing.md)

## 1. Название проекта

Временные видеоконференции по ссылке.

## 2. Краткое описание

Веб-приложение позволяет без регистрации создать временную видеоконференцию, получить ссылку, пригласить других участников и общаться по видео, аудио и текстом.

В MVP поддерживаются комнаты на 2–4 участника. При создании комнаты пользователь выбирает максимальное количество участников в этом диапазоне.

Комната существует в памяти backend-процесса и доступна, пока в ней остаётся хотя бы один участник. Комната закрывается, когда последний участник вышел, или когда host явно завершил её для всех.

## 3. Цели проекта

| Цель | Статус |
|---|---|
| Быстро создать временную видеосессию по кнопке | Обязательно |
| Подключаться к сессии по уникальной ссылке | Обязательно |
| Поддерживать видео и аудио через WebRTC/SFU | Обязательно |
| Поддерживать включение и выключение камеры | Обязательно |
| Поддерживать включение и выключение микрофона | Обязательно |
| Поддерживать демонстрацию экрана | Обязательно |
| Разрешать только одного активного демонстратора | Обязательно |
| Поддерживать текстовый чат | Обязательно |
| Поддерживать реакции | Обязательно |
| Переживать краткий обрыв интернета или VPN через реконнект | Обязательно |
| Разместить frontend и signaling с минимальными затратами | Обязательно |
| Оставить архитектуру расширяемой для аккаунтов и истории | Желательно |

## 4. Пользовательские роли

### Администратор / host

Host — это административная роль комнаты, а не медиахост.

Host может:

- передать права другому участнику;
- завершить сессию для всех;
- видеть, кому переданы административные права.

Host не передаёт через свой браузер видео и аудио других участников.

### Участник

Участник может:

- подключиться по ссылке, если комната активна и лимит не достигнут;
- включать и выключать собственные камеру и микрофон;
- начать демонстрацию экрана, если другой участник её не ведёт;
- отправлять сообщения и реакции;
- покинуть комнату;
- восстановить соединение в пределах grace period.

## 5. Пользовательские сценарии

### Создание комнаты

1. Пользователь открывает главную страницу.
2. Нажимает «Начать сессию».
3. Выбирает лимит участников от 2 до 4.
4. Указывает отображаемое имя.
5. Backend создаёт случайный `roomId`, 32-byte `inviteCredential`, его HMAC hash и host session tokens.
6. Пользователь перенаправляется на страницу комнаты.
7. Пользователь получает bearer-ссылку `...?invite=<inviteCredential>`; invite действует 24 часа и отзывается при завершении комнаты.

### Подключение по ссылке

1. Пользователь открывает ссылку.
2. Вводит отображаемое имя.
3. Backend проверяет существование и активность комнаты, invite credential и имя.
4. В одной atomic операции backend резервирует место, создаёт participant/session/reconnect tokens и возвращает snapshot; `joining`, `connected` и `temporarily_disconnected` занимают место.
5. Клиент подключается к signaling WebSocket с participant token и отправляет `room:join`.
6. Клиент получает canonical snapshot и выполняет snapshot/live-event cutover.
7. Клиент подключается к Cloudflare Realtime SFU через publish/receive sessions.
8. Клиент публикует разрешённые медиатрейки и подписывается на доступные треки.

### Выход участника

1. Участник нажимает «Выйти» или закрывает вкладку.
2. Клиент отправляет `room:leave`, если соединение ещё доступно.
3. Backend удаляет участника после подтверждения выхода или окончания 60-секундного grace period.
4. Остальные получают `participant:left`.
5. Если участников больше нет, backend удаляет комнату из памяти.

### Завершение host для всех

1. Host нажимает «Завершить сессию».
2. Backend проверяет `hostParticipantId`.
3. Backend переводит комнату в состояние `ended`.
4. Всем участникам отправляется `room:ended`.
5. Backend закрывает media-сессию SFU.
6. Backend завершает cleanup и удаляет комнату из in-memory store.
7. После удаления новые подключения по старой ссылке получают `ROOM_NOT_FOUND`; tombstone не хранится.

### Передача host перед выходом

1. Host открывает список участников.
2. Выбирает участника.
3. Нажимает «Передать права администратора».
4. Backend проверяет полномочия текущего host.
5. Backend проверяет, что выбранный участник находится в комнате.
6. Backend атомарно заменяет `hostParticipantId`.
7. Старый host становится обычным участником.
8. Все участники получают `host:changed`.
9. После этого старый host может выйти.

### Автоматическая передача host после обрыва

1. Backend перестаёт получать heartbeat от host.
2. Запускается grace period.
3. Если host возвращается вовремя, роль сохраняется.
4. Если host не возвращается, backend выбирает нового host.
5. Правило выбора: участник, который дольше всего остаётся подключённым.
6. Все участники получают `host:changed`.

Grace period зафиксирован как 60 секунд (`RECONNECT_GRACE_PERIOD_MS`) и проверяется acceptance-тестами; это не решение implementer-а. `reconnectToken` действует 30 минут только как криптографический верхний TTL. После 60 секунд backend возвращает `RECONNECT_EXPIRED`, даже если token ещё формально не истёк.

### Демонстрация экрана

1. Участник нажимает «Демонстрировать экран».
2. Клиент запрашивает у backend право на screen sharing.
3. Backend атомарно создаёт lease `reserved` с `claimId` и TTL 15 секунд.
4. Только после lease ack браузер показывает системный диалог выбора экрана, окна или вкладки.
5. Клиент публикует отдельный screen-share video track в SFU; в течение 10 секунд lease становится `active`.
6. Cancel, denial, publish failure или timeout немедленно освобождают matching lease.
7. Остальные получают `screen-share:started` и подписываются на трек.
8. При остановке, `track.onended` или disconnect трек снимается, lease переходит в `releasing` и освобождается только для того же claim/generation.

Камера не выключается автоматически. Камера, микрофон и экран управляются независимо. Звук браузерной вкладки передаётся только в браузерах и сценариях, где это поддерживается.

## 6. Функциональные требования

### Главная страница

- Кнопка «Начать сессию» — **Обязательно**.
- Выбор лимита комнаты от 2 до 4 — **Обязательно**.
- Поле отображаемого имени — **Обязательно**.
- Информация о том, что регистрация не требуется — **Желательно**.

### Комната

- Список участников — **Обязательно**.
- Плитка видео каждого участника — **Обязательно**.
- Отдельная плитка screen sharing — **Обязательно**.
- Кнопки камеры и микрофона — **Обязательно**.
- Кнопка демонстрации экрана — **Обязательно**.
- Кнопка выхода — **Обязательно**.
- Кнопка завершения для host — **Обязательно**.
- Передача host другому участнику — **Обязательно**.
- Отображение текущего host — **Желательно**.
- Выбор камеры и микрофона — **Входит в acceptance после базовой media-интеграции; отдельный device picker не блокирует MVP**.
- Полноэкранный режим — **Желательно**.

### Чат

- Отправка текстового сообщения — **Обязательно**.
- Отображение имени отправителя — **Обязательно**.
- Ограничение длины сообщения — **Обязательно**.
- Сообщения хранятся только в активной памяти комнаты — **Обязательно**.
- Новому участнику передаётся текущий snapshot сообщений — **Обязательно**.
- После закрытия комнаты чат удаляется — **Обязательно**.
- История после завершения комнаты — **Не входит в MVP**.
- Файлы и изображения в чате — **Не входит в MVP**.

### Реакции

- Лайк — **Обязательно**.
- Дизлайк — **Обязательно**.
- Сердечко — **Обязательно**.
- Глаза — **Обязательно**.
- Реакция отображается всем участникам — **Обязательно**.
- Реакции не сохраняются после закрытия комнаты — **Обязательно**.
- Частота реакций ограничивается на backend — **Обязательно**.

## 7. Нефункциональные требования

- Интерфейс должен работать в современных desktop-браузерах — **Обязательно**.
- Для screen sharing требуется HTTPS — **Обязательно**.
- WebSocket должен использовать WSS в production — **Обязательно**.
- Backend должен выдерживать комнату на 2–4 участника — **Обязательно**.
- Состояния загрузки, реконнекта и завершения комнаты должны быть видимы пользователю — **Обязательно**.
- При сбое медиасоединения пользователь должен получить понятное сообщение — **Обязательно**.
- Архитектура должна позволять заменить memory storage на PostgreSQL позднее — **Желательно**.
- Архитектура не должна зависеть от браузера host как от медиашлюза — **Обязательно**.

## 8. Ограничения Render Free

Render Free используется для frontend и signaling.

Зафиксированные ограничения:

- сервис может уснуть после 15 минут без входящего HTTP-трафика или WebSocket-сообщений;
- пробуждение может занимать примерно минуту;
- бесплатный сервис может быть перезапущен или заменён;
- при перезапуске или замене инстанса WebSocket-соединения закрываются;
- состояние в памяти процесса будет потеряно при перезапуске;
- бесплатный сервис не используется как постоянное хранилище;
- Render Free не используется как размещение SFU;
- при активном звонке heartbeat и входящие сообщения поддерживают WebSocket активным, но не исключают перезапуск.

Render поддерживает публичные WebSocket-соединения и рекомендует клиентский reconnect с exponential backoff. [Render Free](https://render.com/docs/free), [Render WebSockets](https://render.com/docs/websocket)

## 9. Утверждённый технологический стек

| Область | Технология | Статус |
|---|---|---|
| Frontend | React + TypeScript | Обязательно |
| Frontend deployment | Render Static Site | Обязательно |
| Backend | Node.js + TypeScript | Обязательно |
| Signaling | WebSocket | Обязательно |
| Медиа | WebRTC через Cloudflare Realtime SFU | Обязательно |
| Контроль комнаты | Собственный Node.js signaling backend | Обязательно |
| Хранилище MVP | In-memory storage | Обязательно |
| Database | PostgreSQL в MVP не используется | Не входит в MVP |
| TURN/STUN | Cloudflare Realtime TURN/STUN | Принято для проверки |
| Authentication | Без аккаунтов; временные токены | Обязательно |
| Build tool | Vite 7.x + pnpm 12.28.0 | Зафиксировано |
| HTTP framework | Fastify 5.x | Зафиксировано |

## 10. Выбранный вариант SFU

Для MVP выбран Cloudflare Realtime SFU.

Причины выбора:

- SFU управляется отдельно от Render signaling;
- собственный backend может продолжить отвечать за комнаты, host, права и разрешения;
- браузеры подключаются к SFU по WebRTC;
- backend хранит секрет SFU и не передаёт его в браузер;
- Cloudflare документирует отдельную модель, где backend приложения отвечает за signaling и permissions, а Realtime SFU маршрутизирует медиа;
- первый 1 000 GB ежемесячного egress для SFU и TURN заявлен как бесплатный общий лимит;
- публикация медиа в SFU не тарифицируется как egress;
- после бесплатного лимита в документации указана ставка $0.05 за GB egress.

Cloudflare Realtime SFU не заменяет собственный signaling: он отвечает за медиамаршрутизацию, а приложение — за состояние комнаты, host, лимиты, screen-share lock и доступ. [Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/), [Cloudflare pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)

### Границы выбранного бесплатного варианта

- Бесплатный лимит SFU и TURN общий, а не отдельный для каждого сервиса.
- Нужно контролировать расход egress.
- Нужен Cloudflare account и SFU App ID/Secret.
- Секрет хранится только на backend.
- Доступность из целевых сетей нужно проверить.
- Условия и квоты необходимо перепроверить перед production-запуском.

## 11. Рассмотренные варианты архитектуры

| Вариант | Решение |
|---|---|
| Browser host как медиашлюз | Отклонён |
| Peer-to-peer для комнаты до 4 участников | Не выбран для основной модели |
| SFU на Render Free | Отклонён как размещение |
| Cloudflare Realtime SFU + Render signaling | Выбран |
| Self-hosted SFU на российской VM/VPS | Резерв для будущего или при изменении условий |
| PostgreSQL в MVP | Отклонён |
| In-memory состояние для временных комнат | Выбран |

P2P не выбран даже при лимите до четырёх участников: mesh увеличивает число uplink/downlink соединений, сильнее зависит от NAT и усложняет одинаковое качество, screen-share arbitration и reconnect. Self-hosted SFU не выбран для MVP: он требует отдельного публичного UDP/TCP ingress, bandwidth/CPU monitoring, patching и on-call; резервный coturn/SFU допускается только как отдельная будущая эксплуатационная ветка.

## 12. Принятые архитектурные решения

1. Render Free используется для frontend и signaling.
2. Cloudflare Realtime SFU используется для медиапотоков.
3. Host является административной ролью.
4. Браузер host не является медиасервером.
5. Host может вручную передать права.
6. При неожиданном обрыве host используется автоматическая передача после grace period.
7. Комната поддерживает 2–4 участников.
8. Screen sharing публикуется отдельным треком.
9. Камера не отключается автоматически при screen sharing.
10. Одновременно активен только один screen-share owner.
11. Состояние комнаты и чат хранятся в памяти.
12. Комната удаляется после выхода последнего участника.
13. Явное завершение host закрывает комнату для всех.
14. Реконнект является обязательной частью MVP.
15. Стандартное WebRTC-шифрование обязательно.
16. Полное E2EE от SFU не входит в MVP.

## 13. Отклонённые решения и причины отказа

### Host на клиенте как медиахост

Отклонено, потому что отключение браузера создателя могло бы оборвать медиасоединение всей комнаты. Кроме того, клиент не может быть источником доверия для административных прав.

### Render как SFU-хостинг

Отклонено для текущего MVP из-за требований SFU к постоянному медиатрафику, UDP/TCP-портам, публичному адресу, CPU, bandwidth и устойчивости. Render остаётся signaling-хостингом.

### PostgreSQL в MVP

Отклонено, потому что комнаты временные, история не сохраняется, а перезапуск Render допустим как причина завершения временной сессии.

### E2EE от SFU

Отложено, потому что оно требует отдельной модели управления ключами и дополнительного тестирования браузеров.

## 14. Архитектура frontend

### Страницы

- `/` — главная страница;
- `/room/:roomId` — комната, включая pre-join, terminal connection states и `RoomEndedScreen`;
- отдельный маршрут для завершённой комнаты и отдельная страница ошибки подключения не используются; состояния остаются внутри `/room/:roomId` через `ConnectionStatus`, `ReconnectOverlay` и `RoomEndedScreen`;
- страница 404 — **Желательно**.

### Основные компоненты

- `CreateRoomForm`;
- `JoinRoomForm`;
- `RoomLayout`;
- `ParticipantGrid`;
- `ParticipantTile`;
- `ScreenShareTile`;
- `ControlBar`;
- `ChatPanel`;
- `ReactionPicker`;
- `ParticipantList`;
- `HostTransferDialog`;
- `ConnectionStatus`;
- `RoomEndedScreen`;
- `DevicePermissionError`.

Этот список является кратким inventory. Полный frontend inventory и ownership компонентов находится в `docs/source-specs/02-frontend.md`; расхождение названий не допускается при реализации.

### Клиентские состояния

- состояние комнаты;
- список участников;
- текущий host;
- локальные media tracks;
- удалённые media tracks;
- состояние screen sharing;
- сообщения чата;
- реакции;
- состояние WebSocket;
- состояние WebRTC/SFU;
- состояние реконнекта.

### Медиапотоки

Клиент независимо публикует:

- microphone track;
- camera track;
- screen-share video track;
- optional screen-share audio track, если браузер его предоставил.

Выключение камеры или микрофона не уничтожает комнату и не прекращает screen sharing.

## 15. Архитектура backend

### Модули

- `config` — переменные окружения и проверка конфигурации;
- `http` — HTTP API;
- `ws` — WebSocket connection manager;
- `rooms` — создание, поиск, закрытие и очистка комнат;
- `participants` — участники, токены и heartbeat;
- `permissions` — host и screen-share lock;
- `chat` — проверка и рассылка сообщений;
- `reactions` — проверка и рассылка реакций;
- `sfu` — вызовы Cloudflare Realtime SFU API;
- `reconnect` — grace period и восстановление;
- `validation` — схемы входных сообщений;
- `rate-limit` — ограничения частоты;
- `logging` — структурированные логи без секретов.

### Обязанности backend

- создать комнату;
- выдать временный токен;
- проверить доступ к комнате;
- хранить состояние комнаты в памяти;
- хранить `hostParticipantId`;
- хранить server-side `screenShareLease` с claim/generation fencing;
- выдавать или отзывать права screen sharing;
- выдавать клиенту необходимые SFU session/track данные;
- рассылать signaling-события;
- контролировать heartbeat;
- обрабатывать передачу host;
- завершать комнату;
- ограничивать сообщения и подключения.

## 16. Архитектура базы данных

В MVP база данных не используется.

### Временные сущности в памяти

```text
Room
  roomId
  roomSecretHash
  maxParticipants
  status: active | ending | ended
  hostParticipantId
  screenShareLease: { claimId, generation, participantId, connectionGeneration, state, reservationExpiresAt, publicationAckDeadline } | null
  createdAt
  lastActivityAt
  roomRevision
  eventSequence
  participants
  chatMessages

Participant
  participantId
  displayName
  role: host | participant
  state
  joinedAt
  lastHeartbeatAt
  connectionGeneration
  reconnectTokenHash
  publishedTracks

ChatMessage
  messageId
  participantId
  displayNameSnapshot
  text
  createdAt

ScreenShareLock
  claimId
  generation
  participantId
  connectionGeneration
  state: idle | reserved | active | releasing
  reservationExpiresAt
  publicationAckDeadline
```

При будущем добавлении аккаунтов и истории эти сущности можно перенести в PostgreSQL. Схема базы в текущий MVP не входит.

## 17. WebRTC и signaling

### Что делает WebRTC

- захватывает камеру, микрофон и экран;
- кодирует аудио и видео;
- устанавливает медиасоединение с SFU;
- адаптирует качество к сети;
- сообщает о состоянии ICE и соединения.

### Что делает signaling

- создаёт и закрывает комнату;
- регистрирует участников;
- выдаёт временные токены;
- сообщает, какие треки доступны;
- передаёт состояния host и screen sharing;
- поддерживает чат и реакции;
- помогает восстановить состояние после реконнекта.

Signaling не передаёт через себя основное видео и аудио.

## 18. Структура HTTP API

| Метод | Путь | Назначение | Статус |
|---|---|---|---|
| POST | `/api/rooms` | Создать комнату с лимитом 2–4 | Обязательно |
| GET | `/api/rooms/:roomId` | Проверить доступность комнаты | Обязательно |
| POST | `/api/rooms/:roomId/join` | Atomic admission по `displayName + inviteCredential`, получить participant/reconnect tokens | Обязательно |
| POST | `/api/rooms/:roomId/reconnect` | Восстановить участника | Обязательно |
| GET | `/api/health` | Health check | Обязательно |
| GET | `/api/ready` | Readiness check | Обязательно |

После HTTP bootstrap все room mutations выполняются только через canonical WebSocket command service. HTTP compatibility wrappers для room mutations в MVP не используются.

## 19. Структура WebSocket-событий

### Клиент → backend

Первым сообщением нового socket обязательно является одна из команд:

- `room:join`;
- `room:reconnect`.

До успешного bootstrap обычные mutation-команды не принимаются. После успешного bootstrap повторные `room:join` и `room:reconnect` в том же socket отклоняются.

Обычные команды после bootstrap:

- `room:leave`;
- `room:heartbeat`;
- `host:transfer-request`;
- `room:end-request`;
- `screen-share:claim`;
- `screen-share:release`;
- `chat:send`;
- `reaction:send`;
- `media:state`.

### Backend → клиент

- `room:snapshot`;
- `participant:joined`;
- `participant:left`;
- `participant:updated`;
- `host:changed`;
- `room:ended`;
- `screen-share:started`;
- `screen-share:rejected`;
- `screen-share:stopped`;
- `chat:message`;
- `reaction:received`;
- `reconnect:accepted`;
- `reconnect:expired`;
- `error`.

Каждый command содержит `commandId`, `roomId`, `participantId`, optional `clientMessageId` и `expectedRoomRevision`; каждое событие содержит `eventId`, `eventSequence`, `roomRevision`, `roomId`, `commandId` (если есть), `createdAt` и payload. Входные сообщения проходят валидацию. `room:snapshot` содержит `schemaVersion`, `lastEventSequence`, canonical `state`, `publishedTracks` и bounded chat.

## 20. Модель данных и состояния

### Состояния комнаты

- `active` — участники могут входить;
- `ending` — выполняется завершение и отключение;
- `ended` — новые входы запрещены.

### Состояния участника

- `joining`;
- `connected`;
- `temporarily_disconnected`;
- `left`.

### Состояния screen sharing

- `idle`;
- `reserved`;
- `active`;
- `releasing`.

## 21. Безопасность

### Обязательные меры

- HTTPS и WSS;
- случайные идентификаторы комнат;
- временные токены подключения;
- хранение только HMAC-SHA-256 хэшей токенов;
- отсутствие SFU/TURN master secret во frontend;
- проверка host на backend;
- проверка screen-share lock на backend;
- ограничение размера сообщений;
- rate limit для сообщений, реакций и попыток входа;
- CORS только для домена приложения;
- защита от переполнения комнаты;
- ротация reconnect token при успешном восстановлении и отзыв всех token hashes при завершении комнаты;
- логирование событий без текста чата и секретов.

### Ограничения приватности

- регистрация отсутствует;
- ссылка является секретом доступа;
- история не сохраняется после завершения;
- стандартное WebRTC-шифрование не равно E2EE от SFU;
- E2EE не обещается в MVP.

## 22. Обработка ошибок и реконнект

### WebSocket

- heartbeat;
- ping/pong;
- backoff `1,2,4,8,16,30s` с full jitter, максимум 6 попыток/90 секунд; это client retry deadline, а не серверное окно принятия reconnect;
- восстановление по ротируемому reconnect token;
- snapshot cutover с буферизацией событий и gap detection.

### WebRTC/SFU

- отслеживание ICE state;
- ICE restart при сетевом переходе;
- повторная публикация треков;
- повторная подписка на удалённые треки;
- отображение состояния «медиа восстанавливается».

### Ошибки пользователя

- камера запрещена;
- микрофон запрещён;
- screen sharing отменён;
- комната переполнена;
- комната завершена;
- ссылка недействительна;
- истёк token;
- screen sharing уже занят другим участником.

## 23. Развёртывание

### Render

Создаются:

1. Render Static Site для frontend.
2. Render Free Web Service для Node.js signaling/API.

### Cloudflare

Создаётся Realtime SFU application.

Переменные окружения backend:

```text
APP_ORIGIN
PUBLIC_APP_URL
CF_REALTIME_SFU_APP_ID
CF_REALTIME_SFU_APP_SECRET
TURN_PROVIDER
TURN_CREDENTIAL_TTL
ROOM_TOKEN_TTL
RECONNECT_GRACE_PERIOD_MS
MAX_ROOM_PARTICIPANTS=4
```

Секреты не помещаются в frontend environment, который доступен браузеру.

### Команды

Команды сборки и запуска зафиксированы в разделе 28: pnpm 12.28.0, Node.js 22.12+, Vite 7.x и Fastify 5.x; Render использует `apps/web/dist`, `pnpm --filter web build` и `pnpm --filter api start`.

## 24. Ограничения MVP

- максимум 4 участника;
- нет регистрации;
- нет пользовательских аккаунтов;
- нет постоянной истории;
- нет восстановления комнаты после ухода всех;
- чат удаляется при закрытии комнаты;
- screen sharing только один одновременно;
- звук вкладки зависит от браузера;
- Render Free может перезапустить signaling;
- Cloudflare free allowance ограничен общим объёмом egress;
- E2EE от SFU не включено;
- отсутствие гарантии высокой доступности;
- grace period принят как 60 секунд и проверяется тестами;
- поддерживаемая desktop-матрица зафиксирована в разделе 29.8.

## 25. Идеи для будущих версий

- регистрация и аккаунты;
- сохранение комнат до 30 дней;
- история чатов;
- ручное удаление сохранённой комнаты;
- анонимные и общественные режимы;
- одноразовые пароли и приглашения;
- роли co-host;
- несколько параллельных демонстраций;
- запись конференции;
- E2EE;
- больше 4 участников;
- отдельный российский self-hosted coturn/SFU;
- PostgreSQL;
- Redis или другой shared state для нескольких signaling-инстансов;
- адаптивные профили качества;
- полноценные устройства и настройки браузера;
- мобильное приложение.

## 26. Открытые вопросы

| Вопрос | Статус |
|---|---|
| Точный SFU App ID и рабочий Cloudflare account | Требует настройки |
| Проверка доступности Cloudflare Realtime из целевых сетей | Acceptance checkpoint до production |
| Точный grace period host | Зафиксирован: 60 секунд |
| Список поддерживаемых браузеров | Зафиксирован: Chrome/Edge 124+, Firefox 125+, Safari 17.4+ best-effort |
| HTTP framework для Node.js | Зафиксирован: Fastify 5.x |
| Build tool frontend | Зафиксирован: Vite 7.x + pnpm 12.28.0 |
| Максимальное разрешение камеры | Зафиксировано: target 720p/30fps |
| Максимальное разрешение и FPS screen sharing | Зафиксировано: target 1080p/15fps |
| Политика лимитов Cloudflare egress | Требует настройки |
| Российский резервный coturn | Не входит в MVP; future option |

## 27. Критерии готовности MVP

MVP считается готовым, если:

1. Пользователь может создать комнату с лимитом 2, 3 или 4.
2. Комната получает уникальную ссылку.
3. Второй, третий и четвёртый участник могут войти до достижения лимита.
4. Пятый участник получает отказ с понятным сообщением.
5. Камера и микрофон работают через Cloudflare Realtime SFU.
6. Участник может отключить и снова включить камеру.
7. Участник может отключить и снова включить микрофон.
8. Один участник может демонстрировать экран.
9. Второй участник не может начать демонстрацию одновременно.
10. При остановке screen sharing другой участник может получить lock.
11. Host может передать права другому участнику.
12. Host может завершить комнату для всех.
13. При обрыве WebSocket запускается реконнект.
14. При успешном реконнекте состояние комнаты восстанавливается.
15. При окончательном выходе последнего участника комната удаляется.
16. Сообщения чата доставляются подключённым участникам.
17. Реакции доставляются подключённым участникам.
18. Сообщения и реакции ограничиваются по размеру и частоте.
19. Секреты Cloudflare не попадают в браузер.
20. Production использует HTTPS и WSS.
21. После перезапуска Render пользователю показывается понятное состояние, а не бесконечная загрузка.
22. Старая ссылка после завершения комнаты не позволяет войти снова.

## 28. План реализации

План ниже является исполнимым и не оставляет выбор toolchain или структуры файлов implementer-у. На момент подготовки документа исходного кода нет, поэтому все перечисленные пути имеют операцию `Create`.

| Фаза | Файлы и операция | Команды checkpoint | Definition of done |
|---|---|---|---|
| 1. Каркас | `package.json`, `pnpm-workspace.yaml`, `apps/web/**`, `apps/api/**`, `packages/contracts/**`, `render.yaml` — `Create` | `corepack pnpm install`; `pnpm typecheck`; `pnpm lint`; `pnpm build` | React/Vite и Node 22/Fastify приложения собираются; `/api/health` и `/api/ready` отвечают; публичные env отделены от secret env |
| 2. Контракты и admission | `packages/contracts/src/{ids,tokens,room,commands,events,errors}.ts`, `apps/api/src/{config,tokens,rooms,http,ws}/**` — `Create` | `pnpm test --filter @app/api -- admission`; `pnpm typecheck` | Invite → atomic join → session token → WSS → `room:join` работает; N+1 получает `ROOM_FULL`; cross-room/replay/expired credentials отклоняются |
| 3. Frontend room shell | `apps/web/src/{routes,components,state,api,ws}/**` — `Create` | `pnpm --filter web test`; `pnpm build` | Pre-join, snapshot, canonical command dispatcher, participant grid, ended/error screens работают без доверия к client state |
| 4. SFU adapter | `apps/api/src/sfu/cloudflare-connection-api.ts`, `apps/web/src/media/cloudflare-sfu-client.ts`, `apps/api/test/sfu/**` — `Create` | `pnpm test --filter @app/api -- sfu`; Cloudflare video-room smoke на 2/3/4 участниках | API v1 adapter выполняет `sessions/new`, `tracks/new`, `tracks/update`, `tracks/close`, `renegotiate`; partial success и retry/error mapping покрыты; App Secret не покидает backend |
| 5. Screen share и lifecycle | `apps/api/src/{screen-share,lifecycle,host}/**`, `apps/web/src/media/screen-share.ts` — `Create` | `pnpm test --filter @app/api -- lifecycle screen-share` | Lease `idle→reserved→active→releasing→idle`, stale release fencing, host transfer и idempotent `closeRoom(reason)` доказаны тестами |
| 6. Chat/reactions/reconnect | `apps/api/src/{chat,reactions,reconnect,rate-limit}/**`, `apps/web/src/{chat,reconnect}/**` — `Create` | `pnpm test --filter @app/api -- chat reconnect`; `pnpm --filter web test` | Ack/dedup/order, snapshot limits, rate-limit errors, reconnect rotation and terminal UI работают по контракту |
| 7. Render/TURN hardening | `apps/api/src/ready.ts`, `apps/api/src/shutdown.ts`, `apps/web/src/support-matrix.ts`, `ops/**` — `Create` | `pnpm test`; `pnpm build`; `pnpm e2e --project=chromium` | Env validation, readiness, graceful shutdown, TURN credential generation, browser capability gates и secret redaction проверены |
| 8. E2E acceptance | `tests/e2e/**`, `tests/fixtures/**`, `tests/network/**`, `playwright.config.ts` — `Create` | `pnpm e2e`; `pnpm e2e --project=firefox`; controlled TURN and restart runs | Все acceptance cases из раздела 27 имеют детерминированный pass/fail artifact; release gate не зависит от ручной интерпретации |

Toolchain: Node.js `22.12+`, pnpm `12.28.0`, React `19.x`, Vite `7.x`, Fastify `5.x`, `ws` `8.x`, Vitest `3.x`, Playwright `1.55.x`, TypeScript `5.8.x`. Версии фиксируются в `package.json`/lockfile до фазы 1; при несовместимости vendor SDK используется прямой HTTPS Connection API через native `fetch`, а не неподтверждённый SDK.

## 29. Нормативное дополнение после EGM resolve

Этот раздел является authoritative addendum для всех подпроектов. При конфликте с более ранней формулировкой действует этот раздел и соответствующий раздел `docs/source-specs/01-shared-contracts.md`.

### 29.1 Problem statement и measurable boundary

MVP решает одну задачу: дать 2–4 людям временную комнату по bearer-ссылке без аккаунтов, с независимыми camera/microphone/screen tracks и восстановлением краткого сетевого обрыва. Не входят регистрация, история, запись, мобильный UX, E2EE и многокинстансный shared state.

Измеримый успех: четыре участника проходят create/join, media и chat acceptance; пятый получает `ROOM_FULL`; второй screen-share claim получает `SCREEN_SHARE_BUSY`; после host end или last-participant cleanup старые credentials не работают; после Render restart клиент получает конечное состояние, а не бесконечный spinner.

### 29.2 Invite, admission и token model

Invite URL имеет форму `https://<APP_ORIGIN>/room/<roomId>?invite=<inviteCredential>`. `inviteCredential` — 32-byte random opaque bearer, хранится в backend только как HMAC-SHA-256 hash, TTL `24h`, привязан к `roomId`; он не является participant session token. Invite можно использовать для разных участников до закрытия комнаты, но каждый `POST /join` проходит единственный atomic capacity gate.

Типы токенов:

| Токен | TTL | Передача | Привязка и отзыв |
|---|---:|---|---|
| `inviteCredential` | 24h | query parameter только на pre-join URL; не логировать | `roomId`; отзывается при `room:ended`, rate-limited; повторное использование допустимо только для нового места |
| `participantToken` | 5m | JSON ответа `/create` или `/join`, затем `Authorization` при WSS handshake | `roomId + participantId + connectionGeneration`; одно активное соединение; старый generation отклоняется как `TOKEN_REPLAYED` |
| `reconnectToken` | 30m cryptographic upper TTL; server acceptance only 60s after disconnect | JSON ответа join/reconnect, хранить только в memory/session storage | `roomId + participantId`; hash в памяти; успешный reconnect атомарно ротирует token и generation |
| Cloudflare App Secret / TURN key | не выдаётся клиенту | только Render environment | startup validation и process memory; никогда не включается в browser response |

`POST /api/rooms/:roomId/join` принимает `{ displayName, inviteCredential }`. Внутри одной критической секции backend проверяет room status, credential hash, name, `activeParticipantCount + joiningCount + temporarilyDisconnectedCount < maxParticipants`, затем создаёт participant, hash-ы токенов и возвращает response. Ошибка до commit не оставляет участника и не занимает место.

Нормативные ошибки: отсутствующий/невалидный invite в существующей active-комнате — `INVITE_INVALID`; истёкший — `INVITE_EXPIRED`; повторный participant/reconnect generation — `TOKEN_REPLAYED`; credential другой комнаты — `TOKEN_CROSS_ROOM`; истёкший session — `TOKEN_EXPIRED`; комната в переходном состоянии `ending` — `ROOM_ENDED`; удалённая или неизвестная комната — `ROOM_NOT_FOUND`; занятое место — `ROOM_FULL`. После cleanup старый invite и случайный `roomId` намеренно не различаются. Внешнему клиенту возвращается только code/message, без причины hash-проверки.

### 29.3 Один command path и canonical wire schema

HTTP используется для bootstrap (`create`, `join`, `reconnect`), health/readiness и read-only room status. Все room mutations после WSS — canonical WebSocket command service; HTTP-обёртки, если появятся, обязаны вызывать тот же service и использовать тот же `commandId`, auth, idempotency и error mapping.

Каждый command:

```json
{
  "commandId": "opaque-command-id",
  "type": "chat:send",
  "roomId": "opaque-room-id",
  "participantId": "opaque-participant-id",
  "clientMessageId": "optional-client-id",
  "expectedRoomRevision": 12,
  "payload": {}
}
```

Каждый ack/event:

```json
{
  "eventId": "opaque-event-id",
  "eventSequence": 31,
  "roomRevision": 13,
  "type": "command:ack",
  "roomId": "opaque-room-id",
  "commandId": "opaque-command-id",
  "createdAt": "2026-12-08T12:00:00Z",
  "payload": { "ok": true }
}
```

`roomRevision` увеличивается на каждую принятую mutation; `eventSequence` монотонен в рамках process/room. Snapshot содержит `{ schemaVersion: 1, roomRevision, lastEventSequence, participants, publications, chat }`. Клиент применяет live events только после snapshot cutover: события с sequence выше `lastEventSequence` буферизуются и затем применяются по порядку; gap вызывает новый snapshot. Canonical field names: participant `state`, track `publishedTracks`, room event `room:ended`; `session-ended` не используется.

### 29.4 Cloudflare Realtime SFU contract

Provider spike зафиксирован на Cloudflare Realtime SFU Connection API v1, base URL `https://rtc.live.cloudflare.com/v1`, backend `Authorization: Bearer <CF_REALTIME_SFU_APP_SECRET>`, `Content-Type: application/json`; отдельный SDK не требуется. Используются официальные операции `POST /apps/{appId}/sessions/new`, `POST .../sessions/{sessionId}/tracks/new`, `PUT .../tracks/update`, `PUT .../tracks/close`, `PUT .../renegotiate`, `GET .../sessions/{sessionId}`. API/OpenAPI и recipes должны быть повторно проверены перед production deploy.

На participant создаются две backend-owned session records: `publishSessionId` и `receiveSessionId`; `correlationId` содержит `roomId:participantId:mediaGeneration` только для диагностики, но lookup выполняется по сохранённому `sessionId`. Track names: `camera`, `microphone`, `screen`, `screen_audio`; application publication key — `participantId + source + mediaGeneration`. Backend хранит mapping `roomId → participantId → sessionId → trackName → status` и публикует его только авторизованным room members.

Publish flow: create session → complete offer/answer → `tracks/new` with `location: local` → check HTTP/top-level/per-track result → persist only successful publication → broadcast `participant:updated`. Subscribe flow: authorized snapshot publication → receiving session `tracks/new` with `location: remote`, publisher `sessionId` and same `trackName` → complete negotiation → persist subscription. Partial success preserves successful entries and retries only failed entries after the documented negotiation ordering. `tracks/close` is idempotent from application perspective; on PeerConnection close, discard session record and let SFU reclaim resources after tracks are closed.

Provider error mapping: HTTP 401/403 → terminal `SFU_UNAVAILABLE` with credential alert; 408/429/5xx/network timeout → retryable `SFU_UNAVAILABLE` with bounded backoff; per-track error → only that publication/subscription `failed`; room end → no retry. Unit tests use `SfuConnectionApi` interface with fake responses for success, partial success, stale session, 401, 429 and 5xx; integration tests use a dedicated Cloudflare app and redact secrets.

### 29.5 Screen-share lease

Lock is a server lease, not a boolean. State machine: `idle → reserved → active → releasing → idle`. Record: `{ claimId, generation, participantId, connectionGeneration, trackNames, reservedAt, reservationExpiresAt, publicationAckDeadline, state }`.

`screen-share:claim` atomically creates `reserved` with reservation TTL `15s`. The client opens picker only after claim ack. Cancel, permission denial or picker failure sends `screen-share:release(claimId)` immediately; timeout also releases. Publication success within `10s` transitions to `active`; missing ack releases and broadcasts `screen-share:stopped`. `track.onended`, explicit stop and disconnect enter `releasing`; cleanup commits only if `claimId + generation + connectionGeneration` still match. A stale release cannot clear a newer claim. Reconnect does not inherit an active lease automatically: it must re-claim after the new session publishes successfully.

### 29.6 Lifecycle and reconnect

All room, host, lease and provider transitions are serialized per `roomId`. The only room terminator is idempotent `closeRoom(reason)` with reasons `host_end`, `last_participant_left`, `max_duration`, `shutdown`, `provider_failure`. `grace_expired` is not a room-level reason: expiry removes the temporarily disconnected participant at participant level, releases occupancy, and triggers host auto-election if needed; only when that removal leaves no participants does the service call `closeRoom(last_participant_left)`. It marks `ending`, rejects new commands, broadcasts `room:ended`, closes tracks, clears timers/leases, revokes token hashes and finally removes the room. Host auto-election is deterministic: lowest `(joinedAt, participantId)` among `connected` participants; returning host keeps role only before `RECONNECT_GRACE_PERIOD_MS=60000` expires.

Reconnect state machine: `connected → signaling_lost → reconnecting → restoring_snapshot → restoring_media → connected`; terminal transitions are `reconnect_expired`, `room_ended`, `state_lost`. Delays are `1s, 2s, 4s, 8s, 16s, 30s` plus full jitter `[0, delay]`, max 6 attempts or 90s client retry deadline. The server accepts `room:reconnect` only until `RECONNECT_GRACE_PERIOD_MS=60000`; attempts in the remaining token TTL are rejected as `RECONNECT_EXPIRED`. Token rotation occurs only after server acceptance. Signaling loss first restores WSS and snapshot; if the same SFU sessions are not connected, create new publish/receive sessions, republish enabled local tracks, subscribe to current publications, and close stale tracks. ICE restart is attempted once for a live session; a closed/expired SFU session always gets a new session. UI terminal codes are `RECONNECT_EXPIRED`, `ROOM_ENDED`, `STATE_LOST`.

### 29.7 Chat, reactions and limits

`ChatMessage = { messageId, clientMessageId, participantId, displayNameSnapshot, text, createdAt, roomRevision }`. Client sends `chat:send` with `clientMessageId`; server stores a bounded dedupe entry for `24h`, returns `command:ack` with the same id and server `messageId`, and broadcasts exactly one `chat:message`. Ordering is `(roomRevision, eventSequence)`; duplicate resend returns the original ack. Snapshot retains at most 100 messages and 256 KiB UTF-8 total, newest-first truncation is forbidden—oldest messages are evicted and `snapshot.truncated=true`.

Reaction wire enum is `like | dislike | heart | eyes`; `reaction:send` is ephemeral and acknowledged, never stored in chat snapshot. Rate limiter is token bucket in process: per IP `create=5/10m`, per `roomId + source IP + inviteCredential hash` `join=3/60s`, `chat=5/10s burst 10`, `reaction=10/10s burst 20`, `screenClaim=3/60s`, `reconnect=6/90s`. Exceeded limits return `RATE_LIMITED` with `{ dimension, retryAfterMs }`; values are overridden only by validated `RATE_LIMIT_CONFIG`.

### 29.8 Resource envelope, browser support and operations

Hard envelope: max 4 participants per room; max 2 active rooms per Free backend instance; max room lifetime 2h; idle grace after last temporary disconnect 60s; max 100 chat messages/256 KiB; camera target 720p/30fps, screen 1080p/15fps; no recording. New rooms are rejected with `CAPACITY_LIMITED` when active-room or Cloudflare egress circuit breaker is open; existing rooms continue until their normal limit or room end. Alert at 70% of the monthly SFU+TURN budget and open breaker at 90%; exact monetary/quota values are environment-configured before external testing.

Supported release matrix: Chrome 124+ and Edge 124+ on macOS 13+/Windows 11; Firefox 125+ on macOS 13+/Windows 11. Safari 17.4+ is best-effort: camera/mic required, screen share accepted only after smoke test; tab audio is optional. Mobile browsers are out of MVP and show a supported-desktop message. Missing `getDisplayMedia`, autoplay or permissions produce a degraded camera/mic-only state with explicit UI.

Required env contract: `NODE_ENV` enum, `PORT` Render-provided integer, `APP_ORIGIN` URL, `PUBLIC_APP_URL` URL, `CF_REALTIME_SFU_APP_ID` non-secret connection identifier, `CF_REALTIME_SFU_APP_SECRET` secret, `TURN_KEY_ID` secret, `TURN_KEY_API_TOKEN` secret, `ROOM_TOKEN_TTL=300s`, `RECONNECT_TOKEN_TTL=1800s`, `RECONNECT_GRACE_PERIOD_MS=60000`, `BOOTSTRAP_RESERVATION_TTL_MS=30000`, `TURN_CREDENTIAL_TTL=86400s`, `MAX_ROOM_PARTICIPANTS=4`, `MAX_ACTIVE_ROOMS=2`, `MAX_ROOM_DURATION_MS=7200000`, `MAX_MESSAGE_LENGTH=1000`, `RATE_LIMIT_CONFIG` JSON, `LOG_LEVEL` enum. Missing secret or malformed value fails startup. `/api/health` is liveness; `/api/ready` is readiness and returns 503 until config validation and provider connectivity check pass.

Token security is normative: generate with CSPRNG, store only HMAC-SHA-256 hashes, compare in constant time, bind to room/participant/generation, reject expired/replayed/cross-room tokens, rotate reconnect tokens on acceptance, revoke all hashes in `closeRoom`, and redact all token-like values from logs and error bodies.

### 29.9 Acceptance traceability

The E2E suite must run with Playwright `chromium`, `firefox`, and a WebRTC fake-device fixture for deterministic media; a dedicated real-browser smoke run covers permissions and `getDisplayMedia`. Cloudflare tests use a separate app/environment, never production credentials. Network controls use Playwright route/offline plus OS/VPN harness where available; Render restart is an explicit deploy/restart action and its artifact records socket close, state loss and terminal UI. Every test asserts HTTP status or `error.code`, event type, revision/sequence, track state, and final room state. Release is blocked by any failure in 2/3/4 participants, N+1 capacity, admission security, screen-share stale release, host lifecycle, chat dedupe/limit, reconnect terminal boundary, TURN relay, readiness, or secret redaction.

## 30. Финальная синхронизация с docs/design_draft.md

Этот раздел является итоговым contract для всех подпроектных файлов и supersedes earlier generic examples.

HTTP используется только для create, public coarse status, join, reconnect, health и ready. HTTP mutation wrappers отсутствуют. Create создаёт provisional host; join/reconnect создают reservation TTL 30 секунд; первым WSS message должны быть `room:join` или `room:reconnect`. До успеха `BOOTSTRAP_REQUIRED`, после этого повторный bootstrap `ALREADY_BOOTSTRAPPED`.

Public room status возвращает только coarse status/capacity. После cleanup tombstone нет, старый и неизвестный room ID получают `ROOM_NOT_FOUND`. Reconnect server window — 60 секунд; 30-minute token TTL и 90-second client retry deadline его не расширяют. `grace_expired` participant-level only; room reasons: `host_end`, `last_participant_left`, `max_duration`, `shutdown`, `provider_failure`.

Entity IDs — UUIDv4; credentials — 32-byte random base64url; display name — 1–64 Unicode chars after trim. Join key: `roomId + source IP + inviteCredential hash`; host transfer: 3/60s per `roomId + participantId`. `RATE_LIMIT_CONFIG` — validated token bucket.

После WSS bootstrap backend sends one `media:bootstrap` with `iceServers`, `appId`, publish/receive SFU session data. App ID is non-secret; App Secret/TURN API token backend-only. `render.yaml` in repository root is source of truth for both Render services, and secrets are stored only in Render Environment.

Nested error object and conventional HTTP status mapping are normative. Integration tests and vendor checkpoints must assert these rules before production.
