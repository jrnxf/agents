# The package, the CLI, the client name and the lint rules

Status: not started.

Spec: [the tiller identifiers](../spec.md), sections 5.1, 5.2, 5.7 and 5.8.

## What

1. The package `@jrnxf/agents` becomes `@jrnxf/tiller`, and the desktop package `@jrnxf/agents-desktop` becomes `@jrnxf/tiller-desktop`. Change each import (336 files), `registry.json`, `scripts/pack-check.ts:35`, the file name of the packed file in `.github/workflows/release.yml:79`, and `bun.lock`. Edit the 3 lines of `bun.lock` by hand, then check them with `bun install --frozen-lockfile`: `bun install` drops the libc fields of the Linux entries.
2. The export condition `agents-source` becomes `tiller-source`, in the 9 entries of `exports` and in `tsconfig.json:17`.
3. `repository.url`, the `$schema` URL of `platform/profile/schema.ts:17` (and its test), `web/src/routes/agents.tsx:30` and the README links name `jrnxf/tiller`.
4. The bin `tiller` runs `platform/cli.ts`. The bin `agents` stays as an alias for the `0.2.x` releases. Each help text, error text and doc names `tiller` (spec section 5.2 lists the places). `skills/agents-runs/` becomes `skills/tiller-runs/`.
5. The Codex `clientInfo` in `runner/providers/codex.ts:84` becomes `{ name: "tiller", title: "tiller" }`. In a separate commit, send the app version in `version`, as the Codex docs ask.
6. The lint plugin becomes `scripts/lint/tiller-plugin.ts` with the prefix `tiller/`. Change `.oxlintrc.json`, the disable comments of 10 files, `scripts/lint/agents-plugin.test.ts` and `AGENTS.md`.
7. The version becomes `0.2.0-pre.1` in `package.json` and the examples.
8. The project folder `.agents/` becomes `.tiller/`. The service reads `.tiller/Containerfile` and `.tiller/profile.jsonc`, and for the `0.2.x` releases also `.agents/` when `.tiller/` does not exist (spec section 5.8). `v0.3.0-pre.1` drops the fallback. Update `AGENTS.md`, `docs/decisions/0006-base-image-contents.md` and the docs that name the folder.
9. The environment variables `AGENTS_*` become `TILLER_*` in `platform/config.ts`, `platform/cli.ts`, `desktop/main/`, `.env.example`, the docs and the tests. Each reader takes the new name first, then the old one, for the `0.2.x` releases. `v0.3.0-pre.1` drops the old names. `docs/host.md` names the vault step (spec step 10).

## Why

The name that a machine reads must match the name of the app (decision 0016). The alias lets the owner's host unit and the private project move in either order.

## Acceptance check

- A search for `@jrnxf/agents`, `agents-source`, `agents/chat-wall`, `name: "agents"`, `.agents/` and `AGENTS_` finds hits only in the older specs and decisions, and in the fallback reads of items 8 and 9.
- `bunx tiller --help` and `bunx agents --help` in a copy of the starter both print the help, which names `tiller`.
- `bun install --frozen-lockfile` passes, and `bun.lock` keeps its libc fields.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The lint test already checks the package names that the rules read.

## Dependencies

None. Lands with issues 01 and 03 before the tag `v0.2.0-pre.1`.
