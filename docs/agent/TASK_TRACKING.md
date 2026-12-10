# Voxa MVP — Task Tracking и Handoff

Этот файл — единственное место для текущего статуса задач и handoff между
чатами. `docs/agent/IMPLEMENTATION_CHECKLIST.md` остаётся источником порядка,
зависимостей и критериев готовности; его checkbox синхронизируется после
завершения задачи, но не используется как отдельный status registry.

## Статусы и правила

- `TODO` — задача не начата;
- `READY` — зависимости выполнены, задачу можно начинать;
- `IN_PROGRESS` — текущая работа ведётся;
- `BLOCKED` — есть конкретный зафиксированный блокер;
- `DONE` — критерии и проверки выполнены;
- `SKIPPED` — задача исключена с записанной причиной.

Правила обновления:

1. В реестре ниже у каждой задачи сохраняется ровно один текущий `Status`.
2. Перед началом работы обновляются `Status`, `Owner` и `Next task`.
3. После завершения фиксируются `Changed files`, `Verification`, `Blockers` и
   `Next task`; только после этого ставится `DONE`.
4. При `BLOCKED` в поле `Blockers` указывается конкретная причина; молчаливое
   изменение архитектуры или зависимостей запрещено.
5. История переходов ведётся исключительно в
   `docs/agent/TASK_EXECUTION_LOG.md`, а текущие значения — только в этом файле.

## Реестр задач

| Task ID | Status | Owner | Dependencies | Changed files | Verification | Blockers | Next task |
|---|---|---|---|---|---|---|---|
| O-001 | DONE | Codex (current chat) | — | `docs/agent/IMPLEMENTATION_CHECKLIST.md` | `git diff --check`; сверка source of truth и запретов | none | O-002 |
| O-002 | DONE | Codex (current chat) | O-001 | `docs/agent/TASK_TRACKING.md`, `docs/agent/IMPLEMENTATION_CHECKLIST.md` | `git diff --check`; проверка реестра и handoff | none | O-003 |
| O-003 | DONE | Codex (current chat) | O-001, O-002, OPS-001 | `packages/contracts/package.json`, `packages/contracts/tsconfig.json`, `packages/contracts/src/{ids,tokens,room,commands,events,errors}.ts`, `pnpm-lock.yaml`, `docs/agent/TASK_TRACKING.md`, `docs/agent/TASK_EXECUTION_LOG.md`, `docs/agent/IMPLEMENTATION_CHECKLIST.md` | `pnpm --filter @voxa/contracts typecheck`; `pnpm --filter @voxa/contracts build`; frozen install; package self-reference and UUID/credential checks | Node 20.20.0 locally; required Node is >=22.12.0 | BE-001 |
| O-004 | TODO | — | O-003, BE-001, BE-005 | — | — | — | — |
| O-005 | TODO | — | backend, frontend, media, operations tasks | — | — | — | — |
| O-006 | TODO | — | all other tasks | — | — | — | — |
| BE-001 | TODO | — | OPS-001, O-003 | — | — | — | — |
| BE-002 | TODO | — | O-003, BE-001 | — | — | — | — |
| BE-003 | TODO | — | BE-002 | — | — | — | — |
| BE-004 | TODO | — | BE-003 | — | — | — | — |
| BE-005 | TODO | — | BE-004 | — | — | — | — |
| BE-006 | TODO | — | BE-005, O-003 | — | — | — | — |
| BE-007 | TODO | — | BE-006 | — | — | — | — |
| BE-008 | TODO | — | O-003, BE-006 | — | — | — | — |
| BE-009 | TODO | — | BE-008 | — | — | — | — |
| BE-010 | TODO | — | BE-001, BE-009 | — | — | — | — |
| BE-011 | TODO | — | BE-009, BE-010, BE-005 | — | — | — | — |
| BE-012 | TODO | — | BE-006, BE-007 | — | — | — | — |
| BE-013 | TODO | — | BE-006, BE-009 | — | — | — | — |
| BE-014 | TODO | — | BE-006, O-003 | — | — | — | — |
| BE-015 | TODO | — | BE-002, BE-005, BE-007, BE-011 | — | — | — | — |
| FE-001 | TODO | — | OPS-001, O-003 | — | — | — | — |
| FE-002 | TODO | — | BE-004, FE-001 | — | — | — | — |
| FE-003 | TODO | — | BE-005, BE-006, FE-002 | — | — | — | — |
| FE-004 | TODO | — | FE-003 | — | — | — | — |
| FE-005 | TODO | — | BE-011, BE-009, FE-003 | — | — | — | — |
| FE-006 | TODO | — | BE-012, BE-013, FE-005 | — | — | — | — |
| FE-007 | TODO | — | BE-014, BE-015, FE-003, FE-004 | — | — | — | — |
| OPS-001 | DONE | Codex (current chat) | O-001, O-002 | `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `README.md`, `.gitignore`, `.env.example`, `docs/agent/TASK_TRACKING.md`, `docs/agent/TASK_EXECUTION_LOG.md`, `docs/agent/IMPLEMENTATION_CHECKLIST.md` | `pnpm --version`; `pnpm install --frozen-lockfile --ignore-scripts`; manifest/filter/script/lockfile/env checks | Node 20.20.0 locally; required Node is >=22.12.0 | O-003 |
| OPS-002 | TODO | — | OPS-001, BE-001 | — | — | — | — |
| OPS-003 | TODO | — | BE-001, BE-006, FE-001 | — | — | — | — |
| OPS-004 | TODO | — | BE-007, BE-009, OPS-002 | — | — | — | — |
| OPS-005 | TODO | — | OPS-001, O-004 | — | — | — | — |
| OPS-006 | TODO | — | all backend, frontend, DevOps and QA tasks | — | — | — | — |

## Current handoff

### Last completed task

- Task ID: `O-003`
- Status: `DONE`
- Owner: `Codex (current chat)`
- Dependencies: `O-001`, `O-002`, `OPS-001` — выполнены
- Changed files: `packages/contracts/package.json`,
  `packages/contracts/tsconfig.json`,
  `packages/contracts/src/{ids,tokens,room,commands,events,errors}.ts`,
  `pnpm-lock.yaml`, `docs/agent/TASK_TRACKING.md`,
  `docs/agent/TASK_EXECUTION_LOG.md`, `docs/agent/IMPLEMENTATION_CHECKLIST.md`
- Verification: `pnpm --filter @voxa/contracts typecheck`; build; frozen install;
  self-reference imports; UUIDv4 and 32-byte base64url credential checks.
- Blockers: Node `20.20.0` локально ниже зафиксированного требования `>=22.12.0`;
  package typecheck/build не заблокированы.

### Next task

- Task ID: `BE-001`
- Status: `TODO`
- Dependencies: `OPS-001`, `O-003` — выполнены
- Scope: API package, runtime skeleton и config validation согласно checklist и
  подтверждённым design-документам.
- Перед началом: назначить owner, перевести `BE-001` в `IN_PROGRESS`, записать
  изменяемые файлы и команду проверки.

### Контекст для нового чата

Новый чат продолжает работу с `BE-001`, читая этот файл и
`docs/agent/IMPLEMENTATION_CHECKLIST.md`. Архитектурные решения и допустимые
границы изменений находятся в нормативных документах, на которые ссылается
checklist; этот tracking file не добавляет новых решений.
