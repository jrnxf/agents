// The parse of who can write a path (runner spec 5.11), on fixed text of
// `getent` and `ls`. A test machine has one group setup and often no ACL
// tool, so these cases run the rules that it cannot make.
import { expect, test } from "bun:test"

import { groupIsPrivate, lsGrantsWrite, stickyKeeps } from "./owner"

import type { Stats } from "node:fs"

const PASSWD = [
  "root:x:0:0:root:/root:/bin/bash",
  "ada:x:1000:1000::/home/ada:/bin/zsh",
  "bob:x:1001:1001::/home/bob:/bin/bash",
  "",
].join("\n")

// Bug: on Linux the rule trusted group write for any first group of the
// user, so a shared group such as `users` let each member write the folder.
test("only a private group of the user trusts group write", () => {
  const cases: [
    name: string,
    group: string | null,
    passwd: string,
    ok: boolean,
  ][] = [
    ["the user's own group", "ada:x:1000:\n", PASSWD, true],
    ["a group with members", "ada:x:1000:bob\n", PASSWD, false],
    ["a group with another name", "users:x:1000:\n", PASSWD, false],
    ["another gid", "ada:x:1002:\n", PASSWD, false],
    [
      "another user has it as the first group",
      "ada:x:1000:\n",
      `${PASSWD}eve:x:1002:1000::/home/eve:/bin/sh\n`,
      false,
    ],
    ["a failed read", null, PASSWD, false],
  ]
  for (const [name, group, passwd, ok] of cases) {
    const read = groupIsPrivate({ group, passwd }, "ada", 1000)
    expect({ name, read }).toEqual({ name, read: ok })
  }
  expect(
    groupIsPrivate({ group: "ada:x:1000:\n", passwd: null }, "ada", 1000),
  ).toBe(false)
  expect(
    groupIsPrivate({ group: ":x:1000:\n", passwd: PASSWD }, "", 1000),
  ).toBe(false)
})

// Bug: the rule read only the mode bits, so an ACL entry let another user
// write a folder that looked closed.
test("an ACL entry that lets another user write counts", () => {
  const head = "drwx------+ 2 ada  staff  64 Dec 22 20:50 repo\n"
  const darwin = (entry: string) =>
    lsGrantsWrite(`${head} 0: ${entry}\n`, "darwin", "ada")
  for (const right of [
    "write",
    "append",
    "add_file",
    "add_subdirectory",
    "delete",
    "delete_child",
    "writeattr",
    "writesecurity",
    "chown",
  ]) {
    expect({ right, grants: darwin(`group:everyone allow ${right}`) }).toEqual({
      right,
      grants: true,
    })
  }
  expect(darwin("group:staff allow read,add_file")).toBe(true)
  expect(darwin("user:bob inherited allow add_file")).toBe(true)
  expect(darwin("user:ada allow add_file")).toBe(false)
  expect(darwin("group:everyone deny delete")).toBe(false)
  expect(darwin("group:everyone allow read,execute")).toBe(false)
  expect(lsGrantsWrite(head, "darwin", "ada")).toBe(false)

  expect(
    lsGrantsWrite("drwxrwx---+ 2 ada ada 4096 Dec 22 repo\n", "linux", "ada"),
  ).toBe(true)
  expect(
    lsGrantsWrite("drwxrwx---. 2 ada ada 4096 Dec 22 repo\n", "linux", "ada"),
  ).toBe(false)
  expect(
    lsGrantsWrite("drwxrwx--- 2 ada ada 4096 Dec 22 repo\n", "linux", "ada"),
  ).toBe(false)
})

// Bug: a home-manager link into `/nix/store` (mode 1775, root:nixbld) was
// refused, and a home-manager `~/CLAUDE.md` refused each mark below home. A
// root folder with the sticky bit keeps a root entry in it from other
// users, and nothing else.
test("a sticky root folder keeps only a root entry", () => {
  const stat = (uid: number, mode: number) => ({ uid, mode }) as Stats
  const store = stat(0, 0o41775)
  const cases: [
    name: string,
    folder: Stats,
    below: Stats | null,
    ok: boolean,
  ][] = [
    ["a root entry in /nix/store", store, stat(0, 0o100444), true],
    ["a root entry in /tmp", stat(0, 0o41777), stat(0, 0o40755), true],
    ["an entry of another user", store, stat(1001, 0o100444), false],
    ["no entry: a missing path", store, null, false],
    ["no sticky bit", stat(0, 0o40775), stat(0, 0o100444), false],
    [
      "a sticky folder of another user",
      stat(1001, 0o41777),
      stat(0, 0o100444),
      false,
    ],
  ]
  for (const [name, folder, below, ok] of cases) {
    expect({ name, ok: stickyKeeps(folder, below) }).toEqual({ name, ok })
  }
})
