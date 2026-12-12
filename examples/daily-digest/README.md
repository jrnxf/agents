# daily digest

A full project that runs one agent on [@jrnxf/agents](https://github.com/jrnxf/agents). Each morning the agent reads a list of RSS and Atom feeds, picks the items it did not send before, and mails one digest. It uses the plan pool, the store, two tools of its own, a mail template and a result schema. Copy this folder to start a project that does more than [the starter](../starter).

## What is here

- `agents/daily-digest/agent.ts`: the agent. It runs at 07:00 UTC each day and on a start by hand.
- `agents/daily-digest/prompt.ts`: the prompt and the names of the store keys.
- `agents/daily-digest/tools/rss.ts`: the `rss.fetch` tool. It reads one feed through the address guard of the app. The guard looks up the host of the feed and of each redirect, and refuses a private address at that lookup. The connection looks up the name again, so a host that changes its DNS answer between the two lookups (DNS rebinding) can still reach a private address.
- `agents/daily-digest/tools/mail.ts`: the `mail.send` tool. It sends one mail over SMTP to the one address in the config. The model cannot pick the recipient.
- `agents/daily-digest/mail/digest.tsx`: the mail, in the shared mail frame of `@jrnxf/agents/mail`.
- `agents/daily-digest/**/*.test.ts`: the tests. They run each tool against a local feed server and a local SMTP server, and a scripted model that follows the prompt.
- `agents/daily-digest/fixtures/feeds/`: the sample feeds of the tests.

## Start

1. Install the packages: `bun install`. Until `@jrnxf/agents` is on npm, pack it from a clone of the app (`bun pm pack`) and set the dependency to `file:` and the path of that tarball. After a new pack with the same version, run `bun install --force`. A plain `bun install` keeps the old copy, because the name of the tarball is the same.
2. Check the agent: `bun run typecheck`, `bun run test` and `bun run check`. The last one prints `daily-digest`. The tests start a throwaway PostgreSQL 17, so they need `initdb` and `pg_ctl` on `PATH`, or their folder in `PG_BIN`.
3. Copy `.env.example` to `.env`. Set a PostgreSQL 17 database, a plan token from `claude setup-token` and the six mail variables.
4. Start the service: `bun run start`.
5. Give the agent its feeds. In the console, open `daily-digest`, then the Store tab, and add the key `feeds` with a list of feed URLs. Or run `./node_modules/.bin/agents store set daily-digest feeds '["https://example.com/feed.xml"]'`.
6. Start a run by hand to see the first digest. After that, the schedule sends one each morning.

A run with no new item sends no mail. Its result says "No new items, no digest sent".

[Agents](https://github.com/jrnxf/agents/blob/main/docs/agents.md) explains each field of `defineAgent`.
