# Подпроект Frontend

> Status: resolved by EGM. The canonical transport and state rules below are normative.

## 1. Назначение

React + TypeScript-приложение для создания комнаты, подключения к ней, управления локальными устройствами, отображения медиатреков SFU, чата, реакций, host-полномочий и состояний реконнекта.

Frontend не является источником доверия для host, лимитов комнаты и screen-share lock.

## 2. Среда

- React + TypeScript — **Обязательно**.
- Render Static Site — **Обязательно**.
- HTTPS — **Обязательно**.
- WebSocket по WSS в production — **Обязательно**.
- Build tool — Vite 7.x + pnpm 12.28.0 — **Зафиксировано**.
- Поддержка современных desktop-браузеров — **Обязательно**.
- Точная матрица браузеров — Chrome/Edge 124+, Firefox 125+, Safari 17.4+ best-effort — **Зафиксировано**.

## 3. Страницы и маршруты

### `/`

- кнопка «Начать сессию»;
- поле отображаемого имени;
- выбор лимита 2, 3 или 4;
- сообщение о работе без регистрации;
- состояния ошибки создания.

### `/room/:roomId`

- проверка комнаты;
- форма имени, если пользователь ещё не вошёл;
- pre-join состояние;
- сетка участников;
- screen-share tile;
- control bar;
- чат;
- реакции;
- список участников;
- host controls.

Состояния завершённой, недоступной комнаты и terminal connection errors остаются внутри `/room/:roomId`. Они отображаются через `ConnectionStatus`, `ReconnectOverlay` и `RoomEndedScreen`, без отдельного маршрута; экран может предложить создать новую комнату.

## 4. Компоненты

- `CreateRoomForm`;
- `JoinRoomForm`;
- `PreJoinPanel`;
- `RoomLayout`;
- `ParticipantGrid`;
- `ParticipantTile`;
- `ScreenShareTile`;
- `LocalPreview`;
- `ControlBar`;
- `DevicePermissionError`;
- `ParticipantList`;
- `HostTransferDialog`;
- `EndRoomDialog`;
- `ChatPanel`;
- `ChatMessageList`;
- `ReactionPicker`;
- `ConnectionStatus`;
- `RoomEndedScreen`;
- `ReconnectOverlay`;

## 5. Клиентское состояние

Минимальные домены состояния:

- `roomState`;
- `participantState`;
- `hostState`;
- `localMediaState`;
- `remoteTrackState`;
- `screenShareState`;
- `chatState`;
- `reactionState`;
- `signalingState`;
- `sfuState`;
- `reconnectState`;
- `uiErrorState`.

Нельзя хранить в state как доверенные значения:

- право host без серверного подтверждения;
- право screen sharing без server-side lock;
- доступность комнаты без snapshot/API ответа;
- окончательное состояние участника только по `beforeunload`.

## 6. Создание комнаты

Frontend отправляет `POST /api/rooms` с именем и лимитом 2–4.

Проверки:

- имя не пустое;
- длина имени ограничена;
- лимит равен 2, 3 или 4;
- повторное нажатие не создаёт дубликат из-за состояния loading;
- ошибка сети отображается пользователю;
- полученный participant token не выводится в UI и не попадает в логи.

## 7. Подключение

Последовательность:

1. Получить room status.
2. Запросить join bootstrap token.
3. Открыть WSS в состоянии `socket-connecting`.
4. Первым сообщением отправить `room:join`.
5. Получить `room:snapshot` только после успешной серверной валидации.
6. Инициализировать SFU-сессию.
7. Запросить разрешения камеры и микрофона.
8. Опубликовать включённые локальные треки.
9. Подписаться на удалённые треки.
10. Перевести UI в `connected`.

Если камера или микрофон запрещены, пользователь может войти без соответствующего источника.

## 8. Локальные устройства

Камера и микрофон управляются независимо.

Обязательные состояния:

- permission pending;
- permission granted;
- permission denied;
- device unavailable;
- track published;
- track muted;
- track stopped;
- retry available.

При повторном включении клиент публикует новый трек или восстанавливает существующий в зависимости от API SFU.

## 9. Screen sharing

Используется `getDisplayMedia()` в HTTPS-контексте.

Порядок:

1. Нажать кнопку.
2. Запросить `screen-share:claim`.
3. Если сервер отказал, не открывать системный picker.
4. Если сервер выдал lock, вызвать browser screen picker.
5. Опубликовать screen track.
6. Отобразить большую плитку.
7. При `track.onended` автоматически вызвать release.
8. При закрытии вкладки попытаться отправить release, но полагаться также на серверный timeout.

Камера не отключается автоматически. Screen share — отдельный track. Звук вкладки отображается как отдельная возможность только если браузер его предоставил.

## 10. Host UI

Кнопки host отображаются только после серверного подтверждения роли.

Передача host:

- открыть список участников;
- выбрать подключённого участника;
- показать подтверждение;
- отправить запрос;
- дождаться `host:changed`;
- обновить интерфейс у всех.

Завершение комнаты:

- показать подтверждение;
- отправить `room:end-request`;
- после `room:ended` закрыть media и WebSocket;
- показать страницу завершённой комнаты.

## 11. Чат и реакции

Чат передаётся через WebSocket backend, а не через локальное состояние.

Frontend обязан:

- ограничить длину сообщения до значения backend;
- блокировать отправку во время reconnect;
- показывать optimistic message только с последующим подтверждением или статусом ошибки;
- дедуплицировать сообщения по `messageId`;
- не отображать HTML как HTML;
- безопасно обрабатывать ссылки и спецсимволы;
- ограничить частоту кликов реакций;
- не считать реакцию сохранёнными данными.

## 12. Reconnect UI

Состояния:

- `connected`;
- `signaling-reconnecting`;
- `media-reconnecting`;
- `restoring-state`;
- `reconnect-expired`;
- `room-ended`.

При реконнекте:

- не создавать новую комнату автоматически;
- открыть новый WSS;
- первым сообщением отправить `room:reconnect` с reconnect token;
- получить новый snapshot;
- восстановить подписки SFU;
- восстановить локальные треки;
- очистить устаревшие remote tracks.

Клиент может выполнять retry до 90 секунд, но сервер принимает reconnect только в течение 60-секундного grace period. После этого UI останавливает попытки восстановления и показывает `RECONNECT_EXPIRED`; оставшиеся 30 секунд token TTL не являются доступным окном восстановления.

Если token истёк или Render потерял комнату, показать понятное сообщение и кнопку новой комнаты.

## 13. Ошибки UX

Обязательные сообщения:

- «Комната не найдена»;
- «Сессия уже завершена»;
- «Комната заполнена»;
- «Не удалось получить доступ к камере»;
- «Не удалось получить доступ к микрофону»;
- «Демонстрацию экрана уже ведёт другой участник»;
- «Соединение прервано, пытаемся восстановить»;
- «Сессия потеряла состояние после перезапуска сервера»;
- «Медиасервис временно недоступен».

## 14. Адаптивность

- desktop-first — **Обязательно**;
- узкие экраны должны сохранять управление камерой, микрофоном, выходом и screen sharing — **Обязательно**;
- чат может переходить в drawer/bottom sheet — **Желательно**;
- сложная мобильная оптимизация — **Вне MVP; мобильный браузер показывает supported-desktop message**.

## 15. Frontend acceptance criteria

- пользователь создаёт комнату с лимитом 2–4;
- участник входит по ссылке;
- камера и микрофон включаются независимо;
- экран публикуется отдельной плиткой;
- камера остаётся включённой во время screen sharing;
- второй screen-share запрос отклоняется;
- host controls видны только host;
- передача host отражается у всех;
- закрытие комнаты переводит всех на ended screen;
- чат не допускает XSS через текст;
- реконнект не создаёт новую комнату автоматически;
- старый token не позволяет войти после завершения комнаты.

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- HTTP используется только для bootstrap/read-only routes; mutations идут через WSS.
- Первое WSS message — `room:join` или `room:reconnect`; reservation TTL 30 секунд; до bootstrap обычные команды не отправляются.
- Public status не содержит invite, names, tokens или participant data; после cleanup старый invite получает `ROOM_NOT_FOUND`.
- `displayName` после trim: 1–64 Unicode chars; entity IDs UUIDv4; credentials 32-byte random base64url.
- После bootstrap frontend получает одно `media:bootstrap` с `iceServers`, `appId`, publish/receive session data; App Secret/TURN API token не передаются.
- Server reconnect window — 60 секунд; token TTL 30 минут и client retry deadline 90 секунд его не расширяют.
- Terminal connection errors остаются внутри `/room/:roomId`; отдельного `/connection-error` route нет.

## 16. Resolved implementation contract

### Toolchain and support boundary

Use Node.js 22.12+, pnpm 12.28.0, React 19.x, Vite 7.x, TypeScript 5.8.x and Playwright 1.55.x. The browser support target is Chrome/Edge 124+ and Firefox 125+ on macOS 13+/Windows 11. Safari 17.4+ is best-effort after smoke test; mobile browsers are out of MVP and show a supported-desktop message. The frontend package is `apps/web`, with build command `pnpm --filter web build` and output `apps/web/dist`.

### Admission sequence

The invite link contains `?invite=<inviteCredential>`. The pre-join form sends `displayName` and `inviteCredential` to `POST /api/rooms/:roomId/join`. Only after the atomic success response does the client store the participant and reconnect tokens in session memory, open WSS with the 5-minute participant token, and send `room:join`. A `ROOM_NOT_FOUND`, `ROOM_FULL`, `INVITE_INVALID`, `INVITE_EXPIRED`, `TOKEN_REPLAYED`, `TOKEN_CROSS_ROOM` or `ROOM_ENDED` response ends pre-join with a specific message and does not retry blindly. `ROOM_NOT_FOUND` is shown as an unavailable/ended-link state; the client must not claim whether the room was previously active.

### Canonical state and commands

The client uses `state`, `publishedTracks`, `roomRevision` and `eventSequence` exactly as defined in `docs/source-specs/01-shared-contracts.md`. All mutations go through one `commandDispatcher` with `commandId` and `expectedRoomRevision`; chat additionally requires `clientMessageId`. The client applies a snapshot atomically, buffers events above `lastEventSequence`, detects gaps and requests a fresh snapshot. Optimistic chat rows remain `pending` until the matching ack and become `failed` on `RATE_LIMITED`, `MESSAGE_TOO_LONG` or terminal disconnect.

### Screen-share lease handling

The browser never opens `getDisplayMedia()` before the server returns `reserved` with `claimId`. Picker cancel, permission denial, publish failure and `track.onended` call release with that claim. The UI shows `reserved`, `active` and `releasing`; it never infers ownership from the local button. A reconnect always obtains a new claim after the new SFU publication is acknowledged.

### Reconnect/media ordering

State transitions are `connected → signaling_lost → reconnecting → restoring_snapshot → restoring_media → connected`, with terminal `RECONNECT_EXPIRED`, `ROOM_ENDED` and `STATE_LOST`. Backoff is `1,2,4,8,16,30s` plus full jitter, max 6 attempts or 90 seconds. Signaling and media indicators remain separate. Restore WSS and snapshot first; then reuse a live SFU session with one ICE restart, or create a new publish/receive session, publish local enabled tracks, subscribe to current publications and remove stale remote tracks.

### Media adapter boundary

`apps/web/src/media/cloudflare-sfu-client.ts` consumes only backend-issued session data and `appId`; it never receives App Secret or TURN key. It uses publication names `camera`, `microphone`, `screen`, `screen_audio`, checks every per-track result, and reports `failed` per source without corrupting other tracks. The provider API details and fake seam are defined in the main spec and the SFU subproject.

### UX acceptance assertions

The UI must show explicit terminal states for `ROOM_NOT_FOUND`, `ROOM_FULL`, `ROOM_ENDED`, `RECONNECT_EXPIRED`, `STATE_LOST`, `SFU_UNAVAILABLE` and `RATE_LIMITED`. Safari degradation is camera/mic-only when screen capture or tab audio is unavailable. Any token-like string is excluded from console logs, error telemetry and rendered URLs after the initial navigation.

