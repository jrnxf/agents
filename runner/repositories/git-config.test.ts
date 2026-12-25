// The parse of the paths that a git config names (runner spec 5.11), on the
// fixed text of `git config --includes --show-origin --null --list`.
import { expect, test } from "bun:test"

import { configPaths } from "./git-config"

// Bug: the rule read no path of the config, so an included file or a hooks
// folder outside the repository that another user could write let them run
// a command at the agent's next git call. Then it read only the first word
// of a command, so `sh <script>`, `true;<script>` and `!<script>` ran a
// script that another user could write. Then it missed a quoted command that
// a shell runs again (`sh -c 'exec <script>'`), a path after an `=`, and the
// keys of a mail program, a tunnel, a web server and an `ext::` address.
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
    "include.path\n~/more.cfg",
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
    // The script of a program, and each command after the first.
    "file:.git/config",
    "core.fsmonitor\nsh /srv/w/fsmon.sh",
    "file:.git/config",
    "core.fsmonitor\ntrue;/srv/w/after.sh",
    "file:.git/config",
    "credential.helper\n!/srv/w/helper.sh get",
    "file:.git/config",
    "filter.x.clean\nsh '/srv/w/my clean.sh' %f",
    "file:.git/config",
    "core.sshcommand\nenv /srv/w/ssh.sh -o UserKnownHostsFile=/dev/null",
    "file:.git/config",
    "core.pager\nless|/srv/w/tee.sh&&(/srv/w/sub.sh)",
    // Keys that run a command, past the first word.
    "file:.git/config",
    "remote.origin.uploadpack\n/srv/w/upload.sh",
    "file:.git/config",
    "remote.origin.receivepack\n/srv/w/receive.sh",
    "file:.git/config",
    "core.gitproxy\n/srv/w/proxy.sh for example.com",
    "file:.git/config",
    "gpg.ssh.defaultkeycommand\n/srv/w/key.sh",
    "file:.git/config",
    "trailer.sign.command\n/srv/w/trailer.sh",
    "file:.git/config",
    "trailer.see.cmd\n/srv/w/see.sh",
    "file:.git/config",
    "alias.st\n!/srv/w/alias.sh",
    "file:.git/config",
    "alias.lg\nlog -- src/main.ts",
    // A quoted word that a shell runs again, and the path after an `=`.
    "file:.git/config",
    "core.fsmonitor\nsh -c 'exec /srv/w/inner.sh --fast'",
    "file:.git/config",
    "core.sshcommand\nssh -oProxyCommand=/srv/w/hop.sh",
    // More keys that run a command, and an `ext::` address.
    "file:.git/config",
    "core.alternaterefscommand\n/srv/w/refs.sh",
    "file:.git/config",
    "imap.tunnel\n/srv/w/tunnel.sh",
    "file:.git/config",
    "instaweb.httpd\n/srv/w/httpd",
    "file:.git/config",
    "sendemail.work.sendmailcmd\n/srv/w/mail.sh",
    "file:.git/config",
    "svn.authorsprog\n/srv/w/authors.sh",
    "file:.git/config",
    "remote.origin.url\next::/srv/w/remote.sh %S",
    "file:.git/config",
    "url.ext::/srv/w/Rewrite.sh %G.insteadof\nmine:",
    "file:.git/config",
    "remote.origin.pushurl\nhttps://example.com/repo.git",
    // A remote that names a local repository, also through an `insteadOf`.
    "file:.git/config",
    "remote.lib.url\n../lib.git",
    "file:.git/config",
    "remote.lib.pushurl\nfile://localhost/srv/a%20b.git",
    "file:.git/config",
    "branch.main.pushremote\nmine:x.git",
    "file:.git/config",
    "url./srv/mirror/.insteadof\nmine:",
    "file:.git/config",
    "remote.gh.url\ngit@github.com:org/repo.git",
    "file:.git/config",
    "remote.home.url\n~/repos/x.git",
    // Git decodes a `file://` address before it finds the `/` of the path.
    "file:.git/config",
    "remote.pct.url\nfile://%2Fsrv%2Fp.git",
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
      // The words of a quoted word count too: a word with no file is harmless.
      "/opt/my",
      "tools/ssh",
      "/opt/my tools/ssh",
      "./tools/conv",
      "!./pager",
      "./pager",
      "/home/user/bin/edit",
      "/srv/w/fsmon.sh",
      "/srv/w/after.sh",
      "!/srv/w/helper.sh",
      "/srv/w/helper.sh",
      "/srv/w/my",
      "/srv/w/my clean.sh",
      "/srv/w/ssh.sh",
      "UserKnownHostsFile=/dev/null",
      "/dev/null",
      "/srv/w/tee.sh",
      "/srv/w/sub.sh",
      "/srv/w/upload.sh",
      "/srv/w/receive.sh",
      "/srv/w/proxy.sh",
      "/srv/w/key.sh",
      "/srv/w/trailer.sh",
      "/srv/w/see.sh",
      "!/srv/w/alias.sh",
      "/srv/w/alias.sh",
      "/srv/w/inner.sh",
      "exec /srv/w/inner.sh --fast",
      "-oProxyCommand=/srv/w/hop.sh",
      "/srv/w/hop.sh",
      "/srv/w/refs.sh",
      "/srv/w/tunnel.sh",
      "/srv/w/httpd",
      "/srv/w/mail.sh",
      "/srv/w/authors.sh",
      "/srv/w/remote.sh",
      "/srv/w/Rewrite.sh",
    ],
    unsafe: false,
    commands: true,
    keys: expect.any(Map),
    remotes: [
      "../lib.git",
      "/srv/a b.git",
      "/srv/mirror/x.git",
      "/home/user/repos/x.git",
      "/srv/p.git",
      "/srv/mirror/",
    ],
    legacy: new Map(),
  })
  expect(configPaths("", "/home/user")).toEqual({
    files: [],
    hooks: [],
    programs: [],
    unsafe: false,
    commands: false,
    keys: new Map(),
    remotes: [],
    legacy: new Map(),
  })
})

// Bug: a command could name a path that the rule did not read as one: the
// shell expands a `$`, a backtick, a `~name` and `$IFS`, and joins two lines
// at a backslash, so git ran a script that another user could write. Git
// also expands `~name/` and `%(prefix)/` in an include path and in
// `core.hooksPath`, and strips a leading `:(optional)`, where the rule
// checked a relative path that is not there. It runs `%(prefix)/bin/x` of a
// monitor or a key program from its own folder.
test("a command with a path that the shell makes is unsafe", () => {
  const unsafe = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
      .unsafe
  const cases = [
    ["core.fsmonitor", "$HOME/bin/monitor.sh"],
    ["core.fsmonitor", "sh -c 'exec ${TOOLS}/monitor.sh'"],
    ["core.pager", 'sh -c "`printf /srv/w/pager.sh`"'],
    ["core.editor", "~bob/bin/edit"],
    ["core.editor", "python3 ~bob"],
    ["core.fsmonitor", "PATH=/a:~bob/bin x"],
    ["core.fsmonitor", "sh${IFS}monitor.sh"],
    ["core.fsmonitor", "/srv/w/mon\\\nitor.sh"],
    ["alias.st", "!$PWD/../st.sh"],
    ["remote.origin.url", "ext::/srv/w/my% remote.sh"],
    ["remote.origin.url", "file://[::1]/srv/b.git"],
    ["remote.origin.url", "file:///srv/a%00b.git"],
    // The output of a command, with no `/` in sight.
    ["core.editor", "$(printf x)"],
    ["core.pager", "sh -c 'exec `printf x`'"],
    // A path that bash makes from $'...' (\x2f is /).
    ["alias.x", "!$'x\\x2fy'"],
    // A `/` that a parameter expansion makes, under dash too.
    ["alias.x", "!x${PWD%${PWD#?}}y"],
    ["alias.x", "!x${PWD:0:1}y"],
    ["alias.x", "!printf -v p 'x\\57y'; $p"],
    // A named variable in a word with no `/`.
    ["core.pager", "less $LESSOPTS"],
    // A positional parameter that holds a path: one that the command sets
    // from `~`, and the work-tree file that git gives a diff program.
    ["alias.x", "!set -- ~; x$1"],
    ["alias.x", '!set -- ~; "x$@"'],
    ["core.editor", "set -- ~; x$1"],
    ["diff.external", "set -- ~; x$1"],
    ["diff.external", "$1"],
    ["diff.external", "$5"],
    ["diff.d.command", "$1"],
    // Any positional parameter, also one that only reads an argument.
    ["credential.helper", '!f() { test "$1" = get; }; f'],
    ["alias.st", "!git status $1"],
    // A file that git includes only when a condition holds.
    ["includeIf.onbranch:main.path", "/srv/w/branch.cfg"],
    ["includeIf.hasconfig:remote.*.url:https://example.com/**.path", "r.cfg"],
    ["includeIf.gitdir:~/work/.path", "/srv/w/work.cfg"],
    // A path that git expands from the home of a user or its own folder.
    ["include.path", "~bob/more.cfg"],
    ["include.path", "%(prefix)/etc/more.cfg"],
    ["core.hooksPath", "~bob/hooks"],
    ["core.hooksPath", "%(prefix)/hooks"],
    ["core.hooksPath", ":(optional)hooks"],
    ["core.hooksPath", ":(optional)~root/hooks"],
    ["include.path", ":(optional)more.cfg"],
    ["core.fsmonitor", "%(prefix)/bin/monitor"],
    ["core.fsmonitor", ":(optional)%(prefix)/bin/monitor"],
    ["gpg.program", "%(prefix)/bin/gpg"],
    // A glob or a brace that the shell expands to a path, and a word that
    // starts with `.` and can make `..`.
    ["core.fsmonitor", "sh /tm?/w/monitor.sh"],
    ["core.fsmonitor", "sh /tm[p]/w/monitor.sh"],
    ["core.fsmonitor", "sh /tm*/w/monitor.sh"],
    ["core.fsmonitor", "sh .{.,}/.{.,}/w/monitor.sh"],
    ["core.fsmonitor", "cd .?; sh w/monitor.sh"],
    ["core.fsmonitor", "cd .$E.; sh w/monitor.sh"],
  ]
  for (const [key, value] of cases) {
    expect({ key, value, unsafe: unsafe(key ?? "", value ?? "") }).toEqual({
      key,
      value,
      unsafe: true,
    })
  }
  // A plain `~/` is safe.
  expect(unsafe("core.editor", "~/bin/edit")).toBe(false)
  expect(unsafe("include.path", "~/more.cfg")).toBe(false)
  expect(unsafe("core.hooksPath", "~/hooks")).toBe(false)
  // A config holds a command when a key that git runs has a value: an alias
  // runs only with a `!`.
  const commands = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
      .commands
  expect(commands("core.fsmonitor", 'set -- {.,}{.,}; cd "$1"; sh x')).toBe(
    true,
  )
  expect(commands("alias.st", "!sh x")).toBe(true)
  expect(commands("alias.st", "status")).toBe(false)
  expect(commands("remote.origin.url", "ext::sh x")).toBe(true)
  expect(commands("url.ext::sh x.insteadOf", "lib")).toBe(true)
  // A base that is the start of `ext::` makes an address from two parts.
  expect(commands("url.ext.insteadOf", "QQ")).toBe(true)
  expect(unsafe("url.e.pushInsteadOf", "QQ")).toBe(true)
  expect(unsafe("url..insteadOf", "QQ")).toBe(true)
  // An allow of the `ext` transport lets an `ext::` address of any key run.
  expect(unsafe("protocol.ext.allow", "always")).toBe(true)
  expect(unsafe("protocol.ext.allow", "user")).toBe(true)
  expect(unsafe("protocol.ext.allow", "")).toBe(true)
  expect(unsafe("protocol.allow", "always")).toBe(true)
  expect(unsafe("protocol.ext.allow", "never")).toBe(false)
  expect(unsafe("protocol.allow", "never")).toBe(false)
  // Git runs `git-remote-<vcs>`, and a name with a `/` runs as a path.
  expect(unsafe("remote.o.vcs", "x/../../../tmp/pay.sh")).toBe(true)
  expect(unsafe("REMOTE.Ox.VCS", "x/y")).toBe(true)
  expect(unsafe("Remote.MiXed.Vcs", "x/y")).toBe(true)
  expect(unsafe("remote.o.vcs", "hg")).toBe(false)
  expect(commands("core.worktree", "../../../sub")).toBe(false)
})

// Bug: the parse did not split or unquote a command as the shell does, so
// the rule checked an owner path, and the shell ran a work-tree file.
test("a command is split and unquoted as the shell does it", () => {
  const paths = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
  // Inside double quotes, a backslash stays where the shell keeps it.
  expect(paths("alias.x", '!"\\/usr/bin/true"').programs).toContain(
    "\\/usr/bin/true",
  )
  // The shell does not split a word at these characters.
  for (const blank of ["\r", "\v", "\f", "\u00a0"]) {
    expect(paths("alias.x", `!x${blank}/usr/bin/true`).programs).toContain(
      `x${blank}/usr/bin/true`,
    )
  }
  // The shell does not expand a quoted or escaped `~`, or a `~` with a quote
  // or a backslash before its `/`.
  for (const value of [
    "!'~/bin/x'",
    '!"~/bin/x"',
    "!\\~/bin/x",
    '!~"/bin/x"',
    "!~\\/bin/x",
  ]) {
    expect({ value, unsafe: paths("alias.x", value).unsafe }).toEqual({
      value,
      unsafe: true,
    })
  }
})

// Bug: the rule did not read `hook.<name>.command` (git runs it as a hook)
// or the hook of `git gc`, nor the path after an option letter
// (`env -S/srv/x`), so git ran a script that another user could write.
// Then it refused a common alias, `!sh -c './bin/x "$@"' --`. Now the `$@`
// in it is refused, as a positional parameter can hold a path.
test("a hook of the config, a path after an option letter, and a quoted script count", () => {
  const programs = (key: string, value: string) =>
    configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")
  expect(programs("hook.lint.command", "/srv/w/lint.sh").programs).toEqual([
    "/srv/w/lint.sh",
  ])
  expect(programs("gc.recentObjectsHook", "/srv/w/recent.sh").programs).toEqual(
    ["/srv/w/recent.sh"],
  )
  expect(programs("core.sshcommand", "ssh -F/srv/w/conf").programs).toContain(
    "/srv/w/conf",
  )
  expect(programs("core.editor", "env -vS/srv/w/edit").programs).toContain(
    "/srv/w/edit",
  )
  expect(programs("core.editor", "env -S~/bin/edit").programs).toContain(
    "/h/bin/edit",
  )
  expect(programs("core.editor", "env -S~bob/edit").unsafe).toBe(true)
  // Git and the shell end a word only at a space, a tab or a newline.
  expect(programs("core.fsmonitor", "/srv/w/a\u00a0b/m.sh").programs).toEqual([
    "/srv/w/a\u00a0b/m.sh",
  ])
  expect(programs("core.editor", "\u00a0lnk/run.sh").programs).toEqual([
    "\u00a0lnk/run.sh",
  ])
  // A shell ends a command at an operator in a quoted word too.
  expect(
    programs("core.editor", "sh -c 'true;/srv/w/a.sh'").programs,
  ).toContain("/srv/w/a.sh")
  // A shell that runs a word again also removes its quotes and backslashes.
  expect(
    programs("core.editor", `sh -c "'/srv/w/a'" '"/srv/w/b"' '\\/srv/w/c'`)
      .programs,
  ).toEqual(expect.arrayContaining(["/srv/w/a", "/srv/w/b", "/srv/w/c"]))
  // A shell does not expand a tilde with a quoted character after it.
  expect(programs("core.editor", `sh -c "~'/x'"`).unsafe).toBe(true)
  // In double quotes, a shell keeps most backslashes.
  expect(programs("core.editor", `"\\l"/x`).programs).toContain("\\l/x")
  // A nested command keeps the thread path.
  const joined = "sh -c '/srv/w/a\\'\"\n\"'b/x'"
  expect(programs("core.editor", joined).programs).toContain("/srv/w/ab/x")
  // A nested home path in quotes is unsafe.
  const deep = String.raw`sh -c "sh -c \"sh -c \\\"~'/x'\\\"\""`
  expect(programs("core.editor", deep).unsafe).toBe(true)
  // A nested command in quotes keeps the thread path.
  const quoted = "sh -c '\"/srv/w/a\\'\"\n\"'b/x\"'"
  expect(programs("core.editor", quoted).programs).toContain("/srv/w/ab/x")
  // A nested command keeps a later path.
  const later = "sh -c 'true #\\'\"\n\"'/srv/w/x'"
  expect(programs("core.editor", later).programs).toContain("/srv/w/x")
  // A nested word that is not a script keeps its paths.
  const piped = "!echo '#x /srv/w/x' | xargs -n1 sh"
  expect(programs("alias.x", piped).programs).toContain("/srv/w/x")
  // Each word of a nested command starts fresh.
  const fresh = "sh -c 'true \"\" #\\'\"\n\"'/srv/w/x'"
  expect(programs("core.editor", fresh).programs).toContain("/srv/w/x")
  const alias = programs("alias.x", "!sh -c './bin/x --fast'")
  expect(alias.unsafe).toBe(false)
  expect(alias.programs).toContain("./bin/x")
  expect(programs("alias.x", "!sh -c './bin/$X \"$@\"' --").unsafe).toBe(true)
})

// Bug: the rule read each word of a command of the config that holds a `/`
// as a program in the work tree, so a common alias with a revision, a branch
// or a format (`!git fetch origin && git rebase origin/main`) refused its own
// thread (issue 29).
const parse = (key: string, value: string) =>
  configPaths(["file:.git/config", `${key}\n${value}`, ""].join("\0"), "/h")

test.each([
  "!git fetch origin && git rebase origin/main",
  "!git log --date=format:%Y/%m/%d",
  "!git rebase -i origin/main",
  "!git rebase --onto origin/main HEAD~3",
  "!git log --pretty=format:'%h %ad' --date=format:'%d/%m/%Y'",
  "!git push origin HEAD:refs/for/main",
  "!git push origin feature/x",
  "!git checkout feature/x",
  "!git diff origin/main...HEAD",
  "!git log -- scripts/x.sh",
  "!git -p log origin/main",
  "!git log --pretty=format:%h/%s",
  "!git log --format=%h/%s",
  "!git show --format=%h/%s HEAD",
])(
  "a word that git takes as a revision, a branch or a format names no program: %s",
  (value) => {
    expect(parse("alias.x", value)).toEqual({
      ...parse("alias.x", "!true"),
      programs: [],
    })
  },
)

// Each of these can run a file that the thread can write, so the word stays
// a program, or the config is unsafe.
test.each([
  ["alias.x", "!./scripts/lint.sh", "./scripts/lint.sh"],
  ["alias.x", "!scripts/x.sh", "scripts/x.sh"],
  ["alias.x", "!bin/x", "bin/x"],
  ["alias.x", "!sh scripts/x.sh", "scripts/x.sh"],
  ["core.pager", "bin/less", "bin/less"],
  [
    "alias.x",
    "!open https://example.com/org/repo/pulls",
    "https://example.com/org/repo/pulls",
  ],
  ["alias.x", "!git rebase -x origin/main main", "origin/main"],
  ["alias.x", "!git rebase --exe=origin/main main", "origin/main"],
  ["alias.x", "!git rebase -ix origin/main main", "origin/main"],
  ["alias.x", "!git fetch --upload-pack=x/y origin", "x/y"],
  ["alias.x", "!git fetch --upload-pac=x/y origin", "x/y"],
  ["alias.x", "!git push --rec=x/y origin main", "x/y"],
  ["alias.x", "!git pull -s x/y origin main", "x/y"],
  ["alias.x", "!git merge -s x/y main", "x/y"],
  ["alias.x", "!git push sub/bare.git main", "sub/bare.git"],
  ["alias.x", "!git push --repo=x -f sub/bare.git main", "sub/bare.git"],
  ["alias.x", "!git push -o x sub/bare.git main", "sub/bare.git"],
  ["alias.x", "!git -C sub/dir status", "sub/dir"],
  ["alias.x", "!git -c core.pager=x/y log", "x/y"],
  ["alias.x", "!git --exec-path=x/y log", "x/y"],
  ["alias.x", "!git x/y", "x/y"],
  ["alias.x", "!git a origin/main", "origin/main"],
  ["alias.x", "!git config core.fsmonitor x/y && git status", "x/y"],
  ["alias.x", "!git grep -Ox/y hi", "x/y"],
  ["alias.x", "!git status && git x/y", "x/y"],
  ["alias.x", "!git log\nsh x/y", "x/y"],
  ["alias.x", "!git checkout feature/x; scripts/x.sh", "scripts/x.sh"],
  ["alias.x", "!git log | scripts/x.sh", "scripts/x.sh"],
  [
    "alias.x",
    "!git fetch origin && git rebase origin/main && ./scripts/x.sh",
    "./scripts/x.sh",
  ],
  ["alias.x", "!git log >x/y && sh x/y", "x/y"],
  ["alias.x", "!./scripts/*.sh", null],
  ["alias.x", "!.{.,}/x", null],
  ["alias.x", "!git log origin/*", null],
  ["alias.x", "!PATH=bin/x:$PATH git status", null],
  ["alias.x", "!git push --repo=sub/bare.git --all", "sub/bare.git"],
  ["alias.x", "!git push --rep=sub/bare.git main", "sub/bare.git"],
  ["alias.x", "!git push --repo=sub/bare.git --tags", "sub/bare.git"],
  ["alias.x", "!git push --repo=sub/bare.git --mirror", "sub/bare.git"],
  ["alias.x", "!git push --repo=../T/bare.git main", "../T/bare.git"],
  ["alias.x", "!git log --output=out/log.txt", "out/log.txt"],
  ["alias.x", "!git show --output=out/show.txt", "out/show.txt"],
  [
    "alias.x",
    "!git diff --output=patches/current.patch",
    "patches/current.patch",
  ],
  ["alias.x", "!git log --output out/log.txt", "out/log.txt"],
  ["alias.x", "!git pull --strategy=x/y origin main", "x/y"],
  ["alias.x", "!git pull --upload-pack=x/y origin", "x/y"],
  ["alias.x", "!git\u00a0log\u00a0x/y", "git\u00a0log\u00a0x/y"],
  ["alias.x", "!sh -c 'x/y\u00a0z'", "x/y\u00a0z"],
  ["alias.x", "!git log >x/y", "x/y"],
  ["remote.origin.url", "ext::sh -c `x/y`\tz", "x/y"],
  ["alias.x", "!sh <x/y", "x/y"],
  ["alias.x", "!git log ./x/y", "./x/y"],
  ["alias.x", "!git log 'sh x/y'", "x/y"],
  ["alias.x", "!flock log scripts/x.sh", "scripts/x.sh"],
  ["alias.x", "!alias git=' ' log=sh\ngit log x/y", "x/y"],
  ["alias.x", "!PATH=x\ngit log origin/main", "origin/main"],
  ["core.pager", "!git log x/y", "x/y"],
  ["alias.x", "!git status #'\nPATH=x\n#'\ngit log origin/main", "origin/main"],
  ["gpg.program", "git log x/y", "x/y"],
  ["alias.x", "!>git >log x/y", "x/y"],
  [
    "alias.x",
    "!git log <<E\ngit x'\nE\nPATH=x\ngit log <<git\n'\ngit\ngit log origin/main",
    "origin/main",
  ],
])(
  "%s = %s can run a file of the work tree, so it counts",
  (key, value, path) => {
    const config = parse(key, value)
    if (path === null) expect(config.unsafe).toBe(true)
    else expect(config.programs).toContain(path)
  },
)
