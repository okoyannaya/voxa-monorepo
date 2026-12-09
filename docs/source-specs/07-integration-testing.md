# Подпроект интеграционного тестирования

> Status: resolved by EGM. The executable runner, fixtures, network controls and release assertions are fixed below.

## 1. Назначение

Проверить сквозной сценарий browser → Render backend → Cloudflare SFU → browser и все согласованные правила MVP.

## 2. Тестовые роли

- creator/host;
- participant A;
- participant B;
- participant C;
- participant D;
- participant E для проверки переполнения.

## 3. Создание и join

### Позитивные проверки

- создать комнату с лимитом 2;
- создать комнату с лимитом 3;
- создать комнату с лимитом 4;
- войти второму участнику;
- войти третьему и четвёртому участнику;
- открыть ссылку в новом браузере;
- повторно войти пока в комнате остаётся участник.

### Негативные проверки

- лимит 1 отклоняется;
- лимит 5 отклоняется;
- пустое имя отклоняется;
- слишком длинное имя отклоняется;
- пятый участник получает `ROOM_FULL`;
- завершённая комната не принимает join;
- случайный roomId не раскрывает существование других комнат.
- после cleanup старый invite возвращает `ROOM_NOT_FOUND`;
- старый invite и случайный `roomId` возвращают одинаковый публичный error code;
- tombstone не создаётся и повторный join по старой ссылке невозможен.

## 4. Медиа

- камера публикуется;
- микрофон публикуется;
- камера выключается без отключения микрофона;
- микрофон выключается без отключения камеры;
- камера снова включается;
- микрофон снова включается;
- remote camera track отображается;
- remote audio воспроизводится;
- участник может войти без камеры;
- участник может войти без микрофона;
- отказ в permission не ломает комнату.

## 5. Screen sharing

- первый участник получает lock;
- screen track отображается отдельной плиткой;
- камера остаётся включённой;
- второй участник получает `SCREEN_SHARE_BUSY`;
- первый участник останавливает share;
- второй участник получает lock;
- screen sharing останавливается через browser system UI;
- lock освобождается после `track.onended`;
- lock освобождается после disconnect/timeout;
- screen-share audio появляется только при поддерживаемом сценарии браузера;
- screen share восстанавливается после допустимого reconnect.

## 6. Host

- creator видит host controls;
- participant не видит кнопку завершения;
- host передаёт права participant A;
- все получают `host:changed`;
- старый host теряет кнопку завершения;
- новый host завершает комнату;
- host выходит после ручной передачи;
- host возвращается до окончания grace period;
- host не возвращается после grace period;
- новый host выбирается детерминированно;
- host не может передать права несуществующему участнику;
- participant не может отправить успешную host-команду вручную.
- истечение grace period удаляет только отключённого participant;
- при наличии других участников `closeRoom` не вызывается;
- если истечение grace period удалило последнего participant, вызывается только `closeRoom(last_participant_left)`;
- после удаления отключённого host выполняется детерминированная передача host-прав.

## 7. Комната и chat

- сообщение доставляется всем подключённым;
- новый участник получает текущий chat snapshot;
- слишком длинное сообщение отклоняется;
- HTML и script-like payload не исполняются;
- rate limit чата работает;
- реакции доставляются всем;
- rate limit реакций работает;
- после выхода последнего участника chat исчезает;
- после host end chat исчезает;
- старая ссылка после end не восстанавливает chat.

## 8. Reconnect

- временно отключить Wi-Fi;
- восстановить Wi-Fi;
- переключить VPN;
- отключить VPN;
- перезагрузить WebSocket;
- закрыть и восстановить вкладку в пределах разрешённого сценария;
- проверить exponential backoff;
- проверить отсутствие storm из reconnect-запросов;
- восстановить room snapshot;
- восстановить camera track;
- восстановить microphone track;
- восстановить screen track, если lock и policy это допускают;
- истечь reconnect token;
- истечь grace period;
- попытаться reconnect на 61-й секунде с ещё действующим 30-минутным token;
- проверить, что client retry deadline 90 секунд не продлевает серверное окно;
- убедиться, что истёкший участник освобождает место.

## 9. Render restart

- вручную перезапустить backend;
- убедиться, что WebSocket закрылись корректно;
- проверить reconnect UI;
- проверить потерю in-memory room state;
- убедиться, что пользователь не видит ложный активный чат;
- показать предложение создать новую комнату;
- проверить, что SFU secret не появился в ошибке.

## 10. SFU и TURN

- SFU session создаётся;
- credentials не видны в публичном bundle;
- camera и microphone проходят через SFU;
- screen track проходит через SFU;
- direct ICE используется при возможности;
- TURN relay используется при ограниченной сети;
- TCP/TLS 443 fallback работает;
- relay usage виден в диагностике;
- отключение SFU показывает понятную ошибку;
- Cloudflare quota alert не вызывает скрытый отказ.

## 11. Browser matrix

Минимум проверить:

- Chrome desktop;
- Edge desktop;
- Firefox desktop;
- Safari desktop — **Требует отдельного подтверждения screen sharing**;
- мобильный браузер — **Вне MVP; тест не является release blocker и должен показать supported-desktop message**.

Особенно проверить:

- `getDisplayMedia()`;
- tab audio;
- autoplay audio policy;
- device permission prompts;
- system screen-share stop;
- network change events.

## 12. Security tests

- отправить invalid roomId;
- отправить чужой token;
- отправить истёкший token;
- отправить cross-room event;
- вызвать host endpoint участником;
- отправить второй screen-share claim;
- превысить message size;
- превысить rate limit;
- проверить CORS чужого origin;
- проверить, что App Secret отсутствует в browser source;
- проверить, что токены отсутствуют в логах;
- проверить, что chat payload отображается как текст.

## 13. Load checks

Для MVP проверить:

- одна комната на 4 участника;
- несколько параллельных комнат в пределах Render Free;
- несколько одновременно активных screen-share комнат;
- чат при медиатрафике;
- reconnect burst после Render restart;
- память после создания и закрытия большого числа временных комнат.

## 14. Acceptance gate

MVP нельзя считать готовым, если не пройдены:

- 4 участника в одной комнате;
- camera/microphone;
- screen sharing одного участника;
- блокировка второго screen sharer;
- ручная передача host;
- автоматическая передача host;
- host end for all;
- закрытие после последнего leave;
- chat;
- reactions;
- reconnect;
- TURN fallback;
- Render restart behaviour;
- отсутствие утечки секретов.

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- Create creates provisional host; join/reconnect create 30-second reservations; first WSS `room:join`/`room:reconnect` consumes the reservation.
- Ordinary command before bootstrap returns `BOOTSTRAP_REQUIRED`; repeated bootstrap returns `ALREADY_BOOTSTRAPPED`.
- Public status exposes only coarse status/capacity; after cleanup old/unknown rooms return `ROOM_NOT_FOUND`.
- Join key is `roomId + source IP + inviteCredential hash`; host transfer is 3/60s per `roomId + participantId`.
- `displayName` is 1–64 Unicode chars after trim; IDs are UUIDv4; credentials are 32-byte random base64url.
- One `media:bootstrap` contains `iceServers`, `appId`, publish and receive session data; provider secrets are absent from browser responses and artifacts.
- Reconnect is accepted only before 60 seconds; token TTL and 90-second client retry deadline do not extend it.
- `grace_expired` is never a room-level close reason; circuit breaker uses `503`/`CAPACITY_LIMITED` plus mandatory `retryAfterMs`.

## 15. Executable test contract

### Runner and layout

Use Vitest 3.x for unit/contract tests and Playwright 1.55.x for E2E. Required paths are `tests/contracts/**`, `tests/unit/**`, `tests/e2e/**`, `tests/fixtures/**`, `tests/network/**`, and `playwright.config.ts`. Commands are `pnpm test`, `pnpm e2e`, `pnpm e2e --project=chromium`, and `pnpm e2e --project=firefox`; CI stores trace, video, screenshot, backend log and JSON event artifacts on failure.

Fixtures create an isolated in-memory backend room, deterministic participant identities, fake camera/microphone streams, and a dedicated Cloudflare SFU app for provider runs. Unit tests inject `FakeSfuConnectionApi`; no test uses production App Secret or TURN key. Real-browser smoke tests separately cover permission prompts and `getDisplayMedia()`.

### Mandatory assertions

| Scenario | Required assertion |
|---|---|
| create/join 2, 3, 4 | successful response, WSS `room:snapshot`, canonical `state`, `roomRevision` and `eventSequence` |
| N+1 | HTTP/command error `ROOM_FULL`; participant count unchanged |
| admission security | invalid, expired, replayed and cross-room invite/session credentials return the specified code and never consume capacity |
| media | `camera`/`microphone` publication and remote subscription; independent mute/unmute; no App Secret in response or bundle |
| screen share | first claim `reserved→active`; picker cancel/failure releases; second claim `SCREEN_SHARE_BUSY`; stale release does not clear new claim; `track.onended` frees lease |
| host lifecycle | manual transfer, deterministic auto-election after 60s, host end broadcasts `room:ended`, all provider tracks close |
| chat/reactions | snapshot <=100/256 KiB; duplicate `clientMessageId` produces one message and original ack; XSS-like text is rendered as text; enum and rate limit enforced |
| reconnect | offline/reconnect follows bounded delays; token rotates; snapshot cutover has no gap; ICE restart once or new SFU session; expired grace is terminal |
| Render restart | socket close and `STATE_LOST`/`RECONNECT_EXPIRED` UI; no false restored chat or room |
| TURN | direct/srflx run where possible; forced relay run reports `relay`; UDP-blocked run succeeds over TCP/TLS 443 |
| operations | `/api/health` liveness, `/api/ready` 503 on missing config, secret redaction, max-room duration and capacity circuit breaker |

### Browser and network matrix

Release browser projects are Chromium Chrome 124+, Firefox 125+ and Edge-equivalent Chromium; Safari 17.4+ is a real-browser smoke check after screen-share confirmation. macOS 13+ and Windows 11 are required desktop OS targets. Mobile is explicitly out of MVP. Network profiles are `direct`, `UDP-blocked`, `TURN-forced`, `offline-10s`, `VPN-switch` and `backend-restart`; each profile records its control method and expected terminal state.

### Release gate

The gate fails if any mandatory assertion lacks a deterministic artifact containing expected HTTP status or `error.code`, event type, revision/sequence, track state and final room state. “Works quickly”, “clear error” and “may reconnect” are not acceptable pass criteria. A release requires all rows above plus 2/3/4 participant SFU smoke, no secret redaction failures and no unbounded reconnect loop.

