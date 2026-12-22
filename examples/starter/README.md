# agents starter

A small project that runs one agent on [@jrnxf/agents](https://github.com/jrnxf/agents). Copy this folder to start your own.

## What is here

- `agents/hello/agent.ts`: an agent with one tool. It greets a person and counts the greetings in its store.
- `agents/hello.test.ts`: a test of that tool, with the helpers of `@jrnxf/agents/testing`.
- `.github/workflows/ci.yml`: CI that runs the type check, the tests and `agents check`.

## Start

1. Install the packages: `bun install`. Commit the `bun.lock` that it writes. Until `@jrnxf/agents` is on npm, pack it from a clone of the app (`bun pm pack`) and set the dependency to `file:` and the path of that tarball. After a new pack with the same version, run `bun install --force`. A plain `bun install` keeps the old copy, because the name of the tarball is the same.
2. Check the agents: `bun run typecheck`, `bun run test` and `bun run check`. The last one prints `hello`.
3. Copy `.env.example` to `.env`, and set a PostgreSQL 17 database and a plan token from `claude setup-token`.
4. Start the service: `bun run start`. It applies the migrations, then serves the console at `PUBLIC_ORIGIN`.
5. In the console, open `hello`, give a name and start a run.

To try the console with no key, run `./node_modules/.bin/agents dev`. It plays recorded runs of sample agents on a throwaway database. It needs the PostgreSQL 17 programs (`initdb`, `pg_ctl`) on `PATH`, or their folder in `PG_BIN`. To use `agents runs` against it, set `RUNS_API_TOKEN` in the environment of `agents dev` too.

## Add an agent

Put one folder for each agent in `agents/`, such as `agents/hello/`. The folder name is the agent id. The default export of its `agent.ts` is the result of `defineAgent`. Its other files, such as the prompt and the tests, sit next to it. [Agents](https://github.com/jrnxf/agents/blob/main/docs/agents.md) explains each field.
