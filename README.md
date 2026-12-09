# Voxa MVP

Voxa — монорепозиторий MVP видеоконференций. Workspace-команды запускаются из
repository root через pnpm; приложения и shared contracts добавляются в
последующих фазах реализации.

## Требования

- Node.js `22.12+`;
- pnpm `12.28.0`.

Проверка:

```bash
node --version
pnpm --version
```

Версия package manager зафиксирована в root `package.json` и должна совпадать
с `pnpm --version`.

## Workspace

Workspace обнаруживает:

- `apps/*` — приложения `web` и `api`;
- `packages/*` — shared packages, включая будущий `contracts`.

Пакетные команды используют pnpm filters по именам workspace-пакетов:
`web` и `api`.

## Команды из repository root

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e
pnpm check
```

Root scripts только маршрутизируют команды в workspace-пакеты. Production
application modules не создаются foundation-задачей.

## Environment

Скопируйте `.env.example` в локальный `.env` только при необходимости. Файл
`.env` не коммитится. Реальные secrets задаются через локальное окружение или
Render Environment и не попадают в repository, frontend bundle или публичные
frontend variables.

## Render

Render-сервисы используют repository root и workspace-aware commands. Их
`render.yaml`, health/readiness bindings и environment schema создаются в
отдельной задаче OPS-002.
