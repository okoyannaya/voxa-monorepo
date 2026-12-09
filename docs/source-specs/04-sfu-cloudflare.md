# Подпроект медиасервиса Cloudflare Realtime SFU

> Status: resolved by EGM. Provider integration is pinned to the documented Connection API v1 boundary below.

## 1. Назначение

Cloudflare Realtime SFU принимает WebRTC-медиатрейки от браузеров и направляет их подписанным участникам.

В MVP Cloudflare используется как отдельный медиасервис. Render не передаёт через себя основное видео и аудио.

## 2. Выбор

Выбран Cloudflare Realtime SFU как бесплатный вариант для MVP:

- первые 1 000 GB monthly egress для SFU и TURN заявлены бесплатными;
- SFU и TURN используют общий лимит;
- publish ingress не тарифицируется как egress;
- после лимита заявлена ставка $0.05/GB egress;
- backend может работать на собственной инфраструктуре;
- App Secret хранится на backend.

Условия необходимо повторно проверить перед запуском: бесплатная квота не является безлимитной гарантией.

## 3. Архитектурная граница

Cloudflare SFU отвечает за:

- WebRTC media transport;
- публикацию и подписку на tracks;
- передачу аудио и видео;
- передачу screen-share track;
- сетевую медиамаршрутизацию.

Наш backend отвечает за:

- room lifecycle;
- host;
- participant limit;
- screen-share lock;
- chat;
- reactions;
- access tokens;
- application permissions.

## 4. Медиаисточники

Для каждого участника поддерживаются:

- microphone audio track;
- camera video track;
- screen-share video track;
- optional screen-share audio track.

Камера, микрофон и экран не должны быть одной неразделимой сущностью.

## 5. Публикация

Порядок:

1. Backend разрешает вход в комнату.
2. Backend создаёт или получает SFU session data.
3. Frontend получает только временные endpoint credentials.
4. Frontend подключается к SFU.
5. Frontend публикует enabled tracks.
6. Backend/сигналинг сообщает участникам о новых track identifiers.
7. Остальные клиенты подписываются на нужные tracks.

## 6. Подписка

Frontend должен уметь:

- принять camera track;
- принять microphone track;
- принять screen-share track;
- принять optional screen-share audio;
- отличать screen track от camera track;
- удалить track после unpublish;
- повторно подписаться после реконнекта.

## 7. Screen sharing

Cloudflare SFU получает отдельный screen-share track.

Application backend перед публикацией проверяет собственный `ScreenShareLease` (`claimId`/generation). SFU не должен быть единственным местом проверки бизнес-правила «один демонстратор».

Порядок остановки:

1. Пользователь нажимает stop или браузер генерирует `track.onended`.
2. Frontend unpublish screen track.
3. Backend получает release.
4. Участники получают `screen-share:stopped`.
5. Следующий участник может получить lock.

## 8. Доступ и секреты

Cloudflare App ID используется как non-secret connection identifier и может быть передан клиенту только внутри `media:bootstrap` после успешного WSS bootstrap. App Secret и TURN API token хранятся только в Render backend environment variables и никогда не передаются браузеру.

Frontend получает:

- короткоживущий endpoint/session token;
- room/participant identifiers;
- разрешённые действия;
- track metadata.

Frontend не получает:

- App Secret;
- постоянные admin credentials;
- универсальный токен для всех комнат.

## 9. Сбой SFU

Frontend должен показывать:

- «Медиасервис недоступен» при невозможности подключения;
- «Медиа восстанавливается» при временном сбое;
- отдельный статус signaling и media, потому что WSS может быть активен, а SFU — недоступен.

Backend должен возвращать `SFU_UNAVAILABLE`, а не внутреннюю ошибку Cloudflare.

## 10. Reconnect SFU

После сетевого восстановления:

1. восстановить signaling;
2. запросить актуальный room snapshot;
3. получить новые SFU credentials, если прежние истекли;
4. переподключиться к SFU;
5. повторно опубликовать local tracks;
6. восстановить subscriptions;
7. удалить stale remote tracks.

Если комната была удалена Render backend, SFU reconnect не должен создавать новую комнату автоматически.

## 11. Трафик и ограничения

- лимит комнаты — 2–4;
- камера и screen share могут идти одновременно;
- разрешение и FPS должны быть ограничены конфигурацией;
- нужно измерять egress;
- нужно отслеживать долю relay-соединений;
- нужно предусмотреть остановку публикации при завершении комнаты;
- бесплатная квота Cloudflare общая для SFU и TURN.

## 12. Метрики

Собирать, если API и privacy model позволяют:

- session connect success/failure;
- publication success/failure;
- subscription success/failure;
- ICE connection state;
- selected candidate pair type;
- packets lost;
- round trip time;
- bitrate;
- reconnect count;
- screen-share start/stop;
- SFU egress usage.

В логи не записывать содержимое аудио, видео и чата.

## 13. Негативные сценарии

- пользователь отменил picker экрана;
- browser не поддерживает screen capture;
- другой участник уже демонстрирует экран;
- token истёк во время подключения;
- SFU недоступен;
- participant удалён из комнаты;
- Render потерял application state;
- participant вернулся после окончания grace period;
- экран был остановлен системной кнопкой браузера.

## 14. Acceptance criteria

- 2–4 участника видят видео и слышат аудио;
- camera и microphone toggles независимы;
- screen track отображается отдельно;
- камера остаётся активной при screen sharing;
- второй screen-share publisher блокируется application backend;
- переподключение восстанавливает публикации;
- завершение комнаты закрывает SFU session;
- App Secret не попадает в browser bundle или network response.

## 15. Официальные материалы

- [Cloudflare Realtime SFU](https://developers.cloudflare.com/realtime/sfu/)
- [Cloudflare SFU quickstart](https://developers.cloudflare.com/realtime/sfu/get-started/)
- [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- HTTP returns only bootstrap/session tokens; successful WSS bootstrap sends one `media:bootstrap` with `iceServers`, `appId`, publish and receive SFU session data.
- Browser connects directly to SFU; Render does not carry primary media.
- App ID is a non-secret connection identifier; App Secret and TURN API token never leave backend.
- Application backend owns one screen-share lease; stale release is fenced by claim/generation/connection generation; reconnect never inherits the lease.
- Provider `401/403` is terminal `SFU_UNAVAILABLE`; `408/429/5xx/network timeout` are bounded retryable failures; room close never retries.

## 16. Resolved provider contract

### API and ownership

Use the Cloudflare Realtime SFU Connection API v1 at `https://rtc.live.cloudflare.com/v1` with backend-only `Authorization: Bearer <CF_REALTIME_SFU_APP_SECRET>`. Do not add an unverified SDK dependency. The backend owns application permissions, publication discovery, participant mapping and all provider calls; the browser receives only the data required to complete its own WebRTC endpoint connection.

The provider operations used by this MVP are:

```text
POST /apps/{appId}/sessions/new
POST /apps/{appId}/sessions/{sessionId}/tracks/new
PUT  /apps/{appId}/sessions/{sessionId}/tracks/update
PUT  /apps/{appId}/sessions/{sessionId}/tracks/close
PUT  /apps/{appId}/sessions/{sessionId}/renegotiate
GET  /apps/{appId}/sessions/{sessionId}
```

Each participant has one publishing and one receiving session record. `correlationId` is diagnostic only; persisted `sessionId` is authoritative. Publication mapping is `roomId + participantId + mediaGeneration + trackName`, where track names are exactly `camera`, `microphone`, `screen` and `screen_audio`. The application shares publisher `sessionId` and track name only with authorized room members.

### Publish, subscribe and partial failure

Publish: create session, complete offer/answer, call `tracks/new` with `location: local`, inspect HTTP status, top-level errors and every per-track result, then persist successful tracks. Subscribe: use the receiving session and call `tracks/new` with `location: remote`, publisher `sessionId` and the same `trackName`, then complete negotiation. Mutations on one session are serialized until the required SDP exchange completes. A partial response preserves successful resources and retries only failed entries.

`401/403` maps to terminal `SFU_UNAVAILABLE` and an operational credential alert. `408`, `429`, `5xx` and network timeout map to retryable `SFU_UNAVAILABLE` with bounded backoff. A per-track failure marks only that track `failed`. Room end never retries. Closing calls `tracks/close`, closes the browser peer connection, discards the session record and relies on provider resource reclamation after the connection ends.

### Screen-share lease boundary

Application backend, not SFU, enforces one screen sharer. The browser may call `getDisplayMedia()` only after a `reserved` lease acknowledgement. The publication must be acknowledged within 10 seconds; otherwise the 15-second reservation is released. Explicit stop, browser `track.onended`, picker cancel, publish failure and disconnect release the exact `claimId + generation + connectionGeneration`. A stale release cannot clear a newer claim.

### Test seam

Production code depends on `SfuConnectionApi` with methods `createSession`, `publishTracks`, `subscribeTracks`, `closeTracks`, `renegotiate` and `inspectSession`. Unit tests use a fake adapter for success, partial success, stale sessions and 401/429/5xx. Integration runs use a dedicated Cloudflare app with 2, 3 and 4 participants and assert publication/subscription names, provider session mapping, cleanup and absence of App Secret in browser responses.

