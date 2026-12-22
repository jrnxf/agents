// The parse of the paths that a git config names (runner spec 5.11), on the
// fixed text of `git config --includes --show-origin --null --list`.
import { expect, test } from "bun:test"

import { configPaths } from "./git-config"

// Bug: the rule read no path of the config, so an included file or a hooks
// folder outside the repository that another user could write let them run
// a command at the agent's next git call.
test("each config file, included file, hooks folder and program of a config counts", () => {
  const text = [
    "file:.git/config",
    "core.bare\nfalse",
    "file:.git/config",
    "core.hooksPath\n../hooks",
    "file:.git/config",
    "include.path\n../../inc/a.cfg",
    "file:.git/../../inc/a.cfg",
    "include.path\nb.cfg",
    "file:.git/../../inc/b.cfg",
    "z.w\n2",
    "file:.git/config",
    "includeIf.gitdir:/work/.path\n~/more.cfg",
    "file:.git/config",
    "include.path\n/etc/shared.cfg",
    "file:.git/config",
    "core.hookspath\n~/hooks",
    "file:.git/config",
    "core.fsmonitor\n/srv/tools/monitor.sh",
    "file:.git/config",
    'core.sshcommand\n"/opt/my tools/ssh" -i key',
    "file:.git/config",
    "diff.pdf.textconv\n./tools/conv --text",
    "file:.git/config",
    "filter.lfs.clean\ngit-lfs clean -- %f",
    "file:.git/config",
    "credential.helper\nosxkeychain",
    "file:.git/config",
    "core.pager\n!./pager",
    "file:.git/config",
    "core.editor\n~/bin/edit",
    "command line:",
    "core.fsmonitor\nfalse",
    "",
  ].join("\0")
  expect(configPaths(text, "/home/user")).toEqual({
    files: [
      ".git/config",
      ".git/../../inc/a.cfg",
      ".git/../../inc/b.cfg",
      "/home/user/more.cfg",
      "/etc/shared.cfg",
    ],
    hooks: ["../hooks", "/home/user/hooks"],
    programs: [
      "/srv/tools/monitor.sh",
      "/opt/my tools/ssh",
      "./tools/conv",
      "/home/user/bin/edit",
    ],
  })
  expect(configPaths("", "/home/user")).toEqual({
    files: [],
    hooks: [],
    programs: [],
  })
})
