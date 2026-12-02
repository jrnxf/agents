# 0001: Plan decisions

Status: accepted (Gate 1, 2026-11-28). Source: the build plan, kept outside this repository.

## Context

The spec leaves a few choices to the plan phase. This record keeps each choice and the option that lost.

## Decisions

| # | Decision | Option that lost |
|---|---|---|
| P1 | One `package.json` at the root. `web/` has its own Vite config and `tsconfig`. The web code imports only types from `platform/http/api-types.ts`. | Two packages. They need two installs and two checks. |
| P2 | `node-pg-migrate` with plain SQL files in `platform/db/migrations/`. It runs on Bun 1.4.3. | `graphile-migrate`. Its last release was in 2022. A 50-line runner of ordered SQL files was the fallback and was not needed. |
| P3 | Each module adds its own tables in its own migration. | One big schema task up front. |
| P4 | Integration tests start a throwaway PostgreSQL 17 cluster with `initdb` in a temp folder. `PG_BIN` can point to the binaries. | A shared database service on the development machine. |
| P5 | Each schedule registers one UTC cron line in graphile-worker. The task matches the slot in the agent time zone with `croner`. A unique key (agent, local slot) gives one run for each slot. | `cron-parser`. It needs `luxon`. |
| P6 | Code-based TanStack Router routes. | A router plugin. It adds a dependency for six screens. |
| P7 | `feedsmith` parses RSS and Atom feeds. | `rss-parser`. Its last release was in 2023. |
| P8 | `nodemailer` sends mail over SMTP. Tests use `smtp-server` as a local mail server. | A hosted mail API. It adds an account and a second secret. |
| P9 | Build branch `build/v1`, with one commit for each task. | Work on `main`. |
| P10 | No CI configuration in V1. `bun run check` runs before each commit. | A CI workflow. The spec makes CI an "ask first" item. |

## Consequences

- One `bun install` and one `bun run check` cover the whole repository.
- The tests need PostgreSQL 17 binaries on `PATH` or in `PG_BIN`.
- The schema may change freely before the first release. After it, a schema change needs the owner's approval.
- A release needs a manual step that CI would have done. `docs/release.md` lists it.
