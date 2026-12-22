import { expect, test } from "bun:test"

import { innerCommand } from "./map"

// Bug: a Bash step shows the login shell around the command, or a wrong
// command, where Codex shows the command itself.
test.each([
  // Codex quotes the script only where it needs quotes.
  ["/bin/zsh -lc pwd", "pwd"],
  ["/bin/zsh -lc 'cd src && ls'", "cd src && ls"],
  // A quote inside the script, in both ways a shell can write it.
  [`/bin/zsh -lc 'echo '"'"'hi'"'"''`, "echo 'hi'"],
  [`/bin/bash -lc 'echo '\\''hi'\\'''`, "echo 'hi'"],
  // Not one plain shell word: the full text.
  ["/bin/zsh -lc 'ls' extra", "/bin/zsh -lc 'ls' extra"],
  ["/bin/zsh -lc $HOME", "/bin/zsh -lc $HOME"],
])("%s shows as %s", (command, shown) => {
  expect(innerCommand(command)).toBe(shown)
})
