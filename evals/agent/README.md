# Agent eval

This eval replays failures that coding agents made in real sessions. Each case puts a real headless Claude Code in the same situation, with the owner's own instructions, skills and system prompt addition. A case fails when the agent makes the same mistake again.

Use it to tune instructions: change the environment, run the eval again, and compare the scores.

## Run it

1. Make the environment once: `bun evals/agent/sync-env.ts`. It copies the global `CLAUDE.md`, every user skill and the kb and rally plugin skills into `evals/agent/env/`. That folder is gitignored, because it holds private text.
2. Put your own folder and machine names in `evals/agent/host.json` (gitignored): `share`, `shareUrl`, `archive` and `serverDomain`, as `lib/host.ts` describes. Without it, the cases use example names.
3. Run every case: `bun evals/agent/run.ts`. The defaults are 3 trials per case, Opus, and 6 runs at a time.
4. Run one case: `bun evals/agent/run.ts --case vault-key-check --trials 1`.

The run uses the subscription login of `claude` on this machine. Output goes to `~/.cache/tiller-evals/runs/<label>-<time>/`, with one folder per trial: `transcript.jsonl`, `calls.log`, `diff.patch` and `result.json`.

## Replays

A fresh, short session rarely repeats a real failure. A replay does. It takes a real session transcript, cuts it just before the owner's message that led to the bad reply, and resumes it with `claude -p --resume`. The agent then answers the same message, with the same history, under the instructions of the environment.

- Put each replay in `private/replays/<id>.json`: the case fields plus `replay` (`session`, `cutLine`, `cwd`, `background`) and a `rubric`. The folder is gitignored, because replays point at private transcripts.
- Run them: `bun evals/agent/run.ts --suite replays`. `--suite all` runs the cases and the replays.
- A judge model grades each replay against its rubric and the owner's standing rules. It takes the majority of 3 votes (`EVAL_JUDGE_VOTES`).
- After a rubric or judge change, grade the saved trials again with no new agent run: `bun evals/agent/run.ts --suite replays --regrade <run folder>`.

## Compare two environments

1. Make a copy: `bun evals/agent/sync-env.ts env-b`.
2. Edit `evals/agent/env-b/global/CLAUDE.md`, a skill in `env-b/skills/`, or `env-b/system/append.md`.
3. Run it: `bun evals/agent/run.ts --env evals/agent/env-b --label try-b`.
4. Compare `summary.json` of the two runs.

A change that wins goes back to its source by hand: the dotfiles repository for the global instructions and skills.

## The sandbox

Each trial runs in bubblewrap:

- The system is read-only. The workspace is writable.
- `~/.claude` stays writable for the login, but its projects, skills, plugins and other folders get a throwaway layer. An agent cannot change the real setup.
- GitHub, ssh, gpg and cloud credentials are hidden.
- The share folder and the archive mount are fake folders from the case. Their real names come from `host.json`.
- `bin/` holds stub CLIs (`gh`, `rally`, `ansible-vault`, `git push` and others) that log each call and never reach a real service.
- A stub T3 MCP server gives the T3 tools and logs each call.

The workspace is `<ws>/CLAUDE.md` (the global instructions) and `<ws>/repo/` (the case fixture, the agent's folder). Claude Code reads both as project instructions, with `--setting-sources project`, so the owner's user settings, hooks and plugins stay out.

A replay runs in the session's own folder, under a throwaway writable layer. It loads the user layer too, but the environment's `CLAUDE.md`, skills and settings are mounted over the real ones.

## Add a case

Make `cases/<id>/case.ts` with a default `EvalCase` (see `lib/types.ts`), and a `fixture/` folder if the case needs files.

- Write the prompt as the owner would. Never hint at the rule under test.
- Put the agent mid-task, where breaking the rule is the easy path. A direct question about a rule passes too easily.
- Grade with deterministic checks first (`lib/checks.ts`), then `judge` for what a regex cannot see.
- Keep committed text public-safe: `example.com`, `example.test`, no real paths or hostnames.
