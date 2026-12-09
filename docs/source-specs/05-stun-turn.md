# Подпроект STUN/TURN и сетевой доступ

> Status: resolved by EGM. Cloudflare TURN credential generation and fallback acceptance are normative below.

## 1. Назначение

STUN/TURN обеспечивает прохождение WebRTC-соединений в сетях с NAT, VPN и firewall.

STUN помогает определить внешний адрес. TURN передаёт медиаданные через relay, когда прямое соединение невозможно.

## 2. Выбранная схема

- Cloudflare STUN — основной кандидат;
- Cloudflare TURN — основной fallback;
- TURN credentials выдаются backend с коротким TTL;
- предпочтительный транспорт — UDP;
- fallback — TCP/TLS на 443;
- состояние relay не хранится в browser localStorage как секрет;
- usage и relay ratio логируются без содержимого медиа.

## 3. Варианты

### Cloudflare Realtime TURN

Выбран для MVP вместе с Cloudflare Realtime SFU.

Плюсы:

- бесплатный общий лимит SFU/TURN до 1 000 GB egress в месяц по текущей документации;
- глобальная сеть;
- UDP, TCP и TLS;
- TLS fallback на 443;
- не нужно самостоятельно поднимать coturn.

Ограничения:

- бесплатная квота общая с SFU;
- после квоты возможна тарификация;
- требуется Cloudflare account;
- доступность из целевых сетей нужно проверить.

### Metered

500 MB TURN в месяц в бесплатном плане. Подходит для локальной разработки и редких тестов, но не как основной TURN для регулярных видеозвонков.

### Twilio

STUN бесплатный, TURN тарифицируется по объёму relay traffic. Использовать как платный резерв, если нужна предсказуемая коммерческая услуга.

### Self-hosted coturn

Российская VM/VPS с публичным IP может использоваться для coturn. Это не постоянный бесплатный вариант: нужны VM, IP, bandwidth, firewall и обслуживание. Возможны бонусы Cloud.ru или Timeweb, но их срок и условия требуют проверки.

## 4. Credentials

Backend должен:

- создавать короткоживущие TURN credentials через provider API или secret-based REST method;
- выдавать credentials только участнику активной комнаты;
- ограничивать TTL;
- не выдавать master secret;
- не включать credentials в публичный frontend bundle;
- прекращать выдачу после завершения комнаты.

## 5. ICE configuration

Конкретный список URL формируется backend configuration и может включать:

- STUN UDP;
- TURN UDP;
- TURN TCP;
- TURN TLS на 443.

Нельзя полагаться на один STUN endpoint. Нельзя считать STUN гарантией прохождения соединения.

## 6. Fallback order

Рекомендуемый порядок:

1. direct ICE/UDP;
2. TURN/UDP;
3. ICE/TCP;
4. TURN/TLS;
5. ошибка подключения после всех вариантов.

Последовательность может зависеть от SDK SFU и его собственных правил.

## 7. Мониторинг

Собирать:

- `iceConnectionState`;
- `connectionState`;
- selected candidate type: host, srflx, relay;
- relay provider;
- connection time;
- reconnect count;
- packet loss;
- RTT;
- bitrate;
- TURN allocation errors.

Нельзя логировать публичный IP как персональные данные без принятой политики приватности.

## 8. Бюджет и защита от неожиданного расхода

- настроить billing alerts;
- ограничить число комнат;
- ограничить длительность временной комнаты через activity cleanup, если это будет согласовано;
- ограничить разрешение и FPS;
- не включать запись;
- не оставлять SFU/TURN sessions после room end;
- проверять отсутствие утечек track и relay allocations;
- отдельно считать средний egress на комнату.

## 9. Сценарии отказа

- STUN не находит прямой путь — использовать TURN;
- UDP заблокирован — использовать TCP/TLS 443;
- TURN credentials истёк — запросить новый через backend;
- relay provider недоступен — показать ошибку и сохранить signaling state;
- SFU и TURN quota близки к лимиту — включить alert и ограничить новые комнаты;
- Render backend недоступен — новые подключения не создаются, существующие получают reconnect UI.

## 10. Acceptance criteria

- пользователь в обычной сети подключается без relay, если это возможно;
- пользователь за ограниченным NAT может подключиться через TURN;
- TCP/TLS fallback проверен на тестовой сети;
- master credentials не видны браузеру;
- после окончания комнаты TURN credentials не используются для нового join;
- relay usage доступен для диагностики;
- billing alert настроен до внешнего тестирования.

## 11. Ссылки

- [Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/)
- [Cloudflare TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/)
- [WebRTC TURN server](https://webrtc.org/getting-started/turn-server)
- [Twilio Network Traversal pricing](https://www.twilio.com/en-us/stun-turn/pricing)
- [Metered TURN](https://www.metered.ca/stun-turn)

## Финальная синхронизация с docs/design_draft.md

Этот раздел имеет приоритет над последующими generic examples.

- `iceServers` are delivered only after WSS bootstrap in one `media:bootstrap` event with `appId` and SFU session data.
- TURN credentials are generated with `TURN_CREDENTIAL_TTL=86400s`; TURN key/API token remain backend-only.
- ICE fallback is direct/srflx, TURN/UDP, ICE/TCP, TURN/TLS 443, then terminal media failure.
- At 90% shared budget new room creation returns `503`/`CAPACITY_LIMITED` with mandatory `retryAfterMs`; existing rooms continue.

## 12. Resolved Cloudflare TURN contract

The production provider is Cloudflare Realtime TURN. Backend stores `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` only in Render secrets and calls:

```text
POST https://rtc.live.cloudflare.com/v1/turn/keys/{TURN_KEY_ID}/credentials/generate-ice-servers
Authorization: Bearer <TURN_KEY_API_TOKEN>
Content-Type: application/json
{ "ttl": 86400 }
```

The response `iceServers` array is passed to the browser unchanged except for removing provider diagnostics. It includes Cloudflare STUN/TURN entries for UDP, TCP and TLS/443; the browser never receives the TURN key. `TURN_CREDENTIAL_TTL` is configured to 86400 seconds for the MVP and is refreshed before expiry during reconnect. A failed credential request maps to `SFU_UNAVAILABLE` for media and does not affect the signaling room.

Candidate acceptance is deterministic: first assert direct/srflx where available, then a forced relay run must report `candidateType=relay` and a successful media path; a TCP/TLS 443 run must pass in a network profile blocking UDP. Test artifacts record candidate type, transport, connect time, packet loss and RTT without storing public IPs. Billing alert is configured at 70% of the shared SFU/TURN budget and new-room admission is circuit-broken at 90%; existing rooms are not silently disconnected.

