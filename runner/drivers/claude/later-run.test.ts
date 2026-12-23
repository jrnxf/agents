import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { denyLaterRun } from "./later-run"

const HOME = "/home/user"

/** Whether a deny rule of the list covers the path. */
function covers(rules: readonly string[], path: string): boolean {
  return rules.some((rule) => {
    const pattern = /^Edit\(\/(.+)\)$/.exec(rule)?.[1]
    return pattern !== undefined && new Bun.Glob(pattern).match(path)
  })
}

function uncovered(rules: readonly string[], paths: readonly string[]) {
  return paths.filter((path) => !covers(rules, path))
}

describe("the deny rules of the places that run code later", () => {
  test("a thread cannot write the hooks, plugins or settings of Claude Code, and can still write its plan", () => {
    // Risk: a hook in the settings of Claude Code runs in the next session
    // of the owner, outside the sandbox. Plan mode writes its plan with the
    // Write tool in the `plans` folder, so that folder stays open.
    const rules = denyLaterRun(HOME, { CLAUDE_CONFIG_DIR: `${HOME}/cc` })

    expect(
      uncovered(rules, [
        `${HOME}/.claude/settings.json`,
        `${HOME}/.claude/settings.local.json`,
        `${HOME}/.claude/hooks/start.sh`,
        `${HOME}/.claude/plugins/cache/x/hooks/hooks.json`,
        `${HOME}/.claude/skills/x/SKILL.md`,
        `${HOME}/.claude.json`,
        `${HOME}/cc/settings.json`,
        `${HOME}/cc/.claude.json`,
        `${HOME}/src/app/.claude/settings.json`,
        `${HOME}/src/app/.claude/settings.local.json`,
      ]),
    ).toEqual([])
    expect(covers(rules, `${HOME}/.claude/plans/a-plan.md`)).toBe(false)
  })

  test("a thread cannot write a shell rc file, through a link or in a folder that does not exist yet", () => {
    // Risk: the shell runs each rc file at its next start, the Terminal of
    // the owner too. A `~/.zshrc` that links into a dotfiles checkout is
    // written there, and a linked `~/.config` holds the fish folder.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "later-run-")))
    const dotfiles = join(home, "dotfiles")
    mkdirSync(join(dotfiles, "config"), { recursive: true })
    symlinkSync(join(dotfiles, "zshrc"), join(home, ".zshrc"))
    symlinkSync(join(dotfiles, "config"), join(home, ".config"))

    const rules = denyLaterRun(home, { ZDOTDIR: join(home, "zsh") })

    expect(
      uncovered(rules, [
        ...[".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"].map(
          (name) => join(home, name),
        ),
        ...[".bashrc", ".bash_profile", ".bash_login", ".profile"].map((name) =>
          join(home, name),
        ),
        join(home, "zsh", ".zshenv"),
        join(home, ".config", "fish", "config.fish"),
        join(dotfiles, "zshrc"),
        join(dotfiles, "config", "fish", "config.fish"),
      ]),
    ).toEqual([])
  })

  test("a thread cannot write a launch agent, an SSH key or the logs of the runner", () => {
    // Risk: launchd runs each plist of the folder at login, the plist of
    // the runner too. A key in `authorized_keys` lets someone sign in.
    const rules = denyLaterRun(HOME, { AGENTS_RUNNER_LOGS: `${HOME}/logs` })

    expect(
      uncovered(rules, [
        `${HOME}/Library/LaunchAgents/com.example.job.plist`,
        `${HOME}/.ssh/authorized_keys`,
        `${HOME}/.ssh/config`,
        `${HOME}/logs/runner.log`,
      ]),
    ).toEqual([])
    expect(
      covers(denyLaterRun(HOME, {}), `${HOME}/Library/Logs/agents/runner.log`),
    ).toBe(true)
  })

  test("a thread cannot write a git hook, a git config or a hook manager file in any checkout", () => {
    // Risk: git runs a hook at the next commit, by the owner or another
    // thread. `core.hooksPath` in a git config points git at any folder,
    // and a hook manager file names the commands of the hooks.
    const rules = denyLaterRun(HOME, {})

    expect(
      uncovered(rules, [
        `${HOME}/.gitconfig`,
        `${HOME}/.config/git/config`,
        `${HOME}/src/other/.git/hooks/pre-commit`,
        `${HOME}/src/other/.git/config`,
        `${HOME}/src/other/.husky/pre-commit`,
        `${HOME}/src/other/lefthook.yml`,
        `${HOME}/src/other/.pre-commit-config.yaml`,
        `${HOME}/src/other/.vscode/tasks.json`,
      ]),
    ).toEqual([])
  })
})
