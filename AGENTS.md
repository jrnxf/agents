# agents

- Tests: add one only for a critical flow or a bug you can name. Simple UI tests have a very high bar. Read `docs/testing.md` before you add or change a test.
- Browser tests: score a new one from 1 to 100 for its value before you add it. Under 60, do not add it.
- UI text: write an abbreviated time with no space between the number and the unit (`12s`, `18m`, `2d`).
- Database: write each query with Drizzle (`db.orm`, awaited through `run()`) in `platform/db/`. A raw `.query()` call fails the `agents/no-raw-sql` lint rule. Keep raw SQL only where Drizzle cannot write the query, with an `oxlint-disable-next-line agents/no-raw-sql -- <reason>` comment. Tests may use raw SQL.

## Add an environment variable

The service reads all config and secrets from its environment, and nothing else.

1. Add the key to the `schema` in `platform/config.ts`, with a type and a default or `.optional()`. If the key works only with others (as mail, push or the GitHub App do), add a group list and put it in the group loop of `loadConfig`.
2. Add the key to `.env.example`, with an empty value and a comment that says what it does and where the value comes from.
3. If the key changes the host setup, update `docs/host.md` in the same change.
4. Never edit the env file on the host by hand. The deploy tooling writes it from an encrypted vault outside this repo, so the next deploy removes a hand edit.
5. To set the value on the host, ask the owner to add the key to the deploy vault and to deploy again. Never ask for a secret value in chat, and never put one in a commit, a PR or a log.
