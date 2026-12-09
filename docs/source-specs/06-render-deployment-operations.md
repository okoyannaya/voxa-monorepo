# Подпроект Render и эксплуатация

> Status: resolved by EGM. Deployment, readiness, shutdown and resource-envelope values are fixed below.

## 1. Назначение

Развёртывание frontend и Node.js signaling/backend на Render Free, настройка environment variables, health checks, логов и поведения при перезапуске.

## 2. Сервисы

### Render Static Site

Содержит собранный React frontend.

Настройки:

- build command — `corepack pnpm install --frozen-lockfile && pnpm --filter web build`;
- publish directory — `apps/web/dist`;
- public HTTPS domain — **Обязательно**;
- frontend API origin — **Обязательно**;
- frontend WSS origin — **Обязательно**.

### Render Free Web Service

Содержит Node.js backend:

- HTTP API;
- WebSocket signaling;
- in-memory room state;
- chat and reactions;
- Cloudflare SFU API integration.

SFU внутри Render не размещается.

## 3. Переменные окружения

```text
NODE_ENV=production
PORT=<Render-provided-port>
APP_ORIGIN=https://<frontend-domain>
PUBLIC_APP_URL=https://<frontend-domain>
CF_REALTIME_SFU_APP_ID=<public-identifier>
CF_REALTIME_SFU_APP_SECRET=<secret>
ROOM_TOKEN_TTL=<duration>
RECONNECT_TOKEN_TTL=<duration>
RECONNECT_GRACE_PERIOD_MS=<duration>
BOOTSTRAP_RESERVATION_TTL_MS=30000
MAX_ROOM_PARTICIPANTS=4
MAX_ACTIVE_ROOMS=2
MAX_ROOM_DURATION_MS=7200000
MAX_MESSAGE_LENGTH=<number>
RATE_LIMIT_CONFIG=<secret-or-values>
TURN_PROVIDER=cloudflare
TURN_CREDENTIAL_TTL=86400s
LOG_LEVEL=info
```

Секреты не помещаются в публичные frontend variables.

## 4. Render Free behaviour

Зафиксировать в operational runbook:

- сервис может уснуть после периода без входящего HTTP/WebSocket traffic;
- cold start может занимать примерно минуту;
- инстанс может быть перезапущен или заменён;
- WebSocket connections закрываются при остановке инстанса;
- состояние в памяти теряется;
- горизонтальное масштабирование не является частью текущей модели;
- heartbeat помогает удерживать активное соединение, но не гарантирует uptime.

## 5. Health endpoints

### `GET /api/health`

Возвращает состояние процесса без секретов:

```json
{
  "status": "ok",
  "service": "signaling",
  "version": "build-id",
  "uptimeSeconds": 123,
  "activeRooms": 1,
  "activeParticipants": 2
}
```

Не возвращать список комнат, имена пользователей или токены.

### `GET /api/ready`

Показывает, может ли процесс принимать новые команды. Если обязательная конфигурация Cloudflare отсутствует, endpoint должен вернуть not ready.

## 6. Deploy process

1. Push в Git-репозиторий.
2. Render запускает build.
3. Render запускает backend.
4. Health check проверяет `/api/health` или `/api/ready`.
5. Frontend получает только публичный API origin.
6. Backend получает Cloudflare secrets из Render environment.

Команды сборки и запуска зафиксированы: pnpm 12.28.0, Node.js 22.12+, `pnpm --filter web build`, `pnpm --filter api build` и `pnpm --filter api start`.

## 7. Graceful shutdown

При `SIGTERM` backend должен:

- прекратить принятие новых комнат;
- отправить существующим WebSocket clients событие о перезапуске, если возможно;
- закрыть sockets;
- освободить in-memory timers;
- прекратить выдачу новых SFU sessions;
- завершить локальные cleanup jobs;
- вывести безопасную запись в лог.

Сохранение комнат перед shutdown в PostgreSQL не выполняется в MVP.

## 8. Логи

Логировать:

- startup/shutdown;
- build version;
- health failures;
- room created/ended;
- participant counts;
- reconnect events;
- SFU errors;
- relay usage summary;
- rate limits.

Не логировать:

- App Secret;
- TURN master secret;
- participant tokens;
- полный текст чата;
- audio/video content.

## 9. Мониторинг и алерты

Минимальные сигналы:

- backend health check failed;
- WebSocket close spike;
- reconnect failure spike;
- SFU connection failure;
- TURN relay failure;
- Cloudflare egress approaching free quota;
- memory pressure;
- unusually high room creation rate;
- error rate API.

## 10. Incident playbooks

### Render restart

1. Пользователь видит reconnect overlay.
2. Клиент пытается reconnect.
3. Backend проверяет room state.
4. Если room state сохранён — восстановить.
5. Если state потерян — показать session unavailable и предложить новую комнату.

### Cloudflare SFU unavailable

1. Signaling остаётся доступным.
2. Новая media session не создаётся.
3. Пользователь видит media error.
4. Повторить попытку с backoff.
5. Не создавать дополнительные комнаты автоматически.

### Quota warning

1. Включить alert.
2. Оценить egress на комнату.
3. Ограничить новые комнаты при необходимости.
4. Проверить незакрытые SFU/TURN sessions.
5. Не отключать текущие комнаты без явно принятого решения.

## 11. Deployment acceptance criteria

- frontend доступен по HTTPS;
- backend отвечает на health check;
- WSS соединение устанавливается;
- Render environment secrets не видны в bundle;
- shutdown не оставляет timers;
- Render restart отображается пользователю;
- логирование не раскрывает tokens;
- billing alerts Cloudflare настроены;
- rollback frontend/backend описан в runbook.

## 12. Источники

- [Render Free](https://render.com/docs/free)
- [Render WebSockets](https://render.com/docs/websocket)
- [Render Web Services](https://render.com/docs/web-services)

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- `render.yaml` in repository root is source of truth for both services; both use repository root and workspace commands; frontend publish directory is `apps/web/dist`.
- `CF_REALTIME_SFU_APP_ID` is non-secret; App Secret, TURN credentials and all secret values are supplied only through Render Environment.
- Required operational values include `BOOTSTRAP_RESERVATION_TTL_MS=30000`, `TURN_CREDENTIAL_TTL=86400s`, `MAX_ACTIVE_ROOMS=2`, `MAX_ROOM_DURATION_MS=7200000`, `MAX_MESSAGE_LENGTH=1000`, `RATE_LIMIT_CONFIG` and `LOG_LEVEL`.
- Render restart destroys in-memory rooms; reconnect ends with state loss/expired state and never claims restoration. At 90% egress budget new rooms return `503`/`CAPACITY_LIMITED` with mandatory `retryAfterMs`.

## 13. Resolved deployment contract

### Fixed repository and Render commands

The repository uses pnpm 12.28.0 and Node.js 22.12+. The repository-root `render.yaml` is the source of truth for both Render services. Both services use the repository root as their service root and invoke workspace-aware commands; the Static Site publishes `apps/web/dist`, while the Web Service runs the backend workspace build and start commands. The backend listens on Render-provided integer `PORT`.

### Environment schema

| Variable | Type/unit | Default | Secret | Startup behavior |
|---|---|---:|---|---|
| `NODE_ENV` | enum | `production` | no | reject unknown |
| `PORT` | integer | Render-provided | no | required |
| `APP_ORIGIN`, `PUBLIC_APP_URL` | HTTPS URL | none | no | required |
| `CF_REALTIME_SFU_APP_ID` | string | none | no | required |
| `CF_REALTIME_SFU_APP_SECRET` | string | none | yes | required |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | string | none | yes | required |
| `ROOM_TOKEN_TTL` | duration | `300s` | no | parse and validate |
| `RECONNECT_TOKEN_TTL` | duration | `1800s` | no | parse and validate |
| `RECONNECT_GRACE_PERIOD_MS` | integer ms | `60000` | no | parse and validate |
| `BOOTSTRAP_RESERVATION_TTL_MS` | integer ms | `30000` | no | parse and validate |
| `TURN_CREDENTIAL_TTL` | duration | `86400s` | no | parse and validate |
| `MAX_ROOM_PARTICIPANTS` | integer | `4` | no | must be 2–4 |
| `MAX_ACTIVE_ROOMS` | integer | `2` | no | reject new rooms at limit |
| `MAX_ROOM_DURATION_MS` | integer ms | `7200000` | no | close with `max_duration` |
| `MAX_MESSAGE_LENGTH` | integer UTF-8 chars | `1000` | no | reject invalid |
| `RATE_LIMIT_CONFIG` | validated JSON | fixed defaults | no | reject invalid |
| `LOG_LEVEL` | enum | `info` | no | reject unknown |

`/api/health` is liveness and may report process counters without identities. `/api/ready` is readiness and returns 503 until all required values parse and a provider configuration check succeeds. Readiness does not expose secrets or provider credentials.

### Shutdown and state-loss boundary

On `SIGTERM`, stop admission, broadcast a best-effort `room:ended` with reason `shutdown`, close WSS, close provider tracks, clear timers and mark the process not ready. In-memory rooms are not recoverable across Render restart; reconnect therefore ends with `STATE_LOST`/`RECONNECT_EXPIRED` and a new-room CTA. The client must never claim that a lost room was restored.

### Operational envelope

The MVP admits at most 2 active rooms per Free backend instance, 4 participants per room, 2 hours per room, 60 seconds of temporary-disconnect grace, 100 chat messages/256 KiB and no recording. The media target is 720p/30fps camera and 1080p/15fps screen. A Cloudflare egress circuit breaker alerts at 70% and rejects new rooms at 90%; existing rooms continue. These are acceptance values, not silent suggestions.

