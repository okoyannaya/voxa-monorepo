# Декомпозиция проекта видеоконференций

> Status: resolved by EGM. Canonical contract version: v1; implementation may start from the phase plan in the main spec.

Это индекс подпроектов текущего MVP. Все документы относятся к одному продукту и используют общий контракт.

## Зафиксированная архитектура

```text
Browser
  ├─ HTTPS/API ───────────────> Render Node.js backend
  ├─ WSS signaling/chat ─────> Render Node.js backend
  └─ WebRTC media ────────────> Cloudflare Realtime SFU

Render backend:
  - комнаты и участники в памяти;
  - host и передача прав;
  - lock единственного screen sharer;
  - временные токены;
  - чат и реакции;
  - реконнект и grace period.
```

## Документы подпроектов

| Файл | Зона ответственности |
|---|---|
| [Общие контракты](./01-shared-contracts.md) | Общие термины, состояния, API- и WebSocket-контракты |
| [Frontend](./02-frontend.md) | React-интерфейс, клиентское состояние, WebRTC/SFU-клиент, UX ошибок |
| [Backend и signaling](./03-backend-signaling.md) | Node.js API, WebSocket, комнаты, host, чат, реакции, токены |
| [Cloudflare Realtime SFU](./04-sfu-cloudflare.md) | Cloudflare Realtime SFU, медиатрейки, публикация, подписка, лимиты |
| [STUN/TURN](./05-stun-turn.md) | STUN/TURN, credentials, fallback, relay-диагностика |
| [Render и эксплуатация](./06-render-deployment-operations.md) | Render Free, переменные окружения, деплой, логи, восстановление |
| [Интеграционное тестирование](./07-integration-testing.md) | Сквозные сценарии, негативные тесты, сеть, VPN, браузеры |

## Общий MVP

- без регистрации и аккаунтов;
- комнаты на 2–4 участника;
- единый тип комнаты с лимитом при создании;
- Render Free для frontend и signaling;
- Cloudflare Realtime SFU для медиа;
- камера, микрофон и screen sharing как независимые источники;
- одновременно демонстрирует только один участник;
- host — административная роль, а не медиахост;
- host может передать права или завершить комнату для всех;
- при неожиданном обрыве host применяется автоматическая передача после grace period;
- комната доступна, пока в ней есть хотя бы один участник;
- комната удаляется после выхода последнего участника;
- чат хранится только в памяти активной комнаты;
- реконнект обязателен;
- PostgreSQL, аккаунты, история и E2EE не входят в MVP.

## Порядок реализации

1. Общие контракты.
2. Backend комнаты и signaling.
3. Frontend базовой комнаты.
4. Интеграция Cloudflare SFU.
5. STUN/TURN и сетевые fallback-сценарии.
6. Host, screen-share lock, чат и реакции.
7. Реконнект.
8. Render deployment и сквозное тестирование.

## Границы ответственности

Frontend не принимает решения о host, лимите комнаты или screen-share lock самостоятельно.

Backend не передаёт основное аудио и видео через Render.

SFU не является источником бизнес-правил комнаты.

STUN/TURN не хранит состояние комнат и не выполняет авторизацию host.

Render не используется как постоянное хранилище и как хостинг SFU.

## Финальная синхронизация с docs/design_draft.md

Этот раздел supersedes earlier generic examples в подпроектных файлах.

- HTTP используется только для create, public coarse room status, join, reconnect, health и ready. Все room mutations после bootstrap идут через WSS.
- Первым WSS application message должна быть `room:join` или `room:reconnect`; до успеха обычные команды получают `BOOTSTRAP_REQUIRED`, повторный bootstrap — `ALREADY_BOOTSTRAPPED`.
- `create`, `join` и `reconnect` создают provisional reservation TTL 30 секунд. Create создаёт provisional host; первый WSS `room:join` переводит host в `connected`.
- Server reconnect принимается только 60 секунд; 30-minute token TTL — cryptographic upper bound, 90 секунд — только client retry deadline.
- `grace_expired` participant-level only; room-level reasons: `host_end`, `last_participant_left`, `max_duration`, `shutdown`, `provider_failure`.
- После cleanup tombstone нет; старый и неизвестный room ID получают `ROOM_NOT_FOUND`. Public status не содержит invite, имён, tokens или participant data.
- Entity IDs — UUIDv4; credentials — 32-byte random base64url. Join key: `roomId + source IP + inviteCredential hash`; host transfer: 3/60s per `roomId + participantId`.
- После bootstrap backend отправляет одно `media:bootstrap` с `iceServers`, `appId` и publish/receive SFU session data. App Secret/TURN API token остаются backend-only.
- Render Static Site и Web Service используют repository root; `render.yaml` — source of truth; secrets находятся только в Render Environment.

## Canonical resolution map

All subprojects use the same authoritative rules: invite URL + atomic admission, 5-minute participant token, rotating 30-minute reconnect token, one serialized WebSocket command service, `state`/`publishedTracks`/`roomRevision`/`eventSequence`, server screen-share lease with claim generation, idempotent `closeRoom(reason)`, bounded reconnect, bounded chat and explicit rate limits. The detailed contract is in `docs/source-specs/videoconference_mvp_spec.md` section 29 and is repeated in the shared-contracts and subsystem documents to prevent drift.

Implementation starts with the fixed pnpm/Node 22/React/Vite/Fastify toolchain and the eight-phase file allowlist in the main spec. No document treats package manager, HTTP framework, browser matrix, readiness route, or test runner as an open decision.

