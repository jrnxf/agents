// The repository list of the runner and the trust rule (runner spec 5.11).
// A hook or an MCP server of a repository runs code on the Mac on the first
// turn, and an SDK session shows no trust dialog of its own. So the runner
// keeps a mark for each folder that the owner trusted, and the thread host
// refuses `thread.create` in a folder with no mark.
//
// Only the socket changes a mark (rule 9): this module has no caller in the
// command path that sets one. Each path is compared at its real path, so a
// `..`, a link or a case change of the name cannot reach a folder outside a
// mark.
import { existsSync, statSync } from "node:fs"
import { dirname, join } from "node:path"

import { formatRepository } from "../github/client"
import { originOf } from "../github/git"
import { readSetup, type SetupFile } from "../worktrees/setup"
import {
  canHoldMark,
  covers,
  type Failure,
  failureText,
  ownPath,
  realFolder,
} from "./path"
import { threadFolders, writerOf } from "./thread-folders"

import type { Repository } from "@jrnxf/tiller/chat/protocol"

import type { StoredRepository, StoredWorktree, Store } from "../store/store"
import type { Setting } from "./git-config"

/** The folder is not an absolute path of a folder that exists on the Mac. */
export class FolderMissing extends Error {
  constructor(folder: string) {
    super(`${folder} is not a folder on this Mac.`)
    this.name = "FolderMissing"
  }
}

function exists(folder: string): boolean {
  try {
    return statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/**
 * A mark on the folder would trust more than the owner meant: `/`, the home
 * folder or a folder above it, a folder that holds the temp folder, or a
 * folder that another user owns or each user can write (`canHoldMark`).
 * The text names the cause and the path that failed.
 */
export class FolderTooWide extends Error {
  constructor(folder: string, failure: Failure) {
    super(`${folder} cannot be trusted: ${failureText(failure)}`)
    this.name = "FolderTooWide"
  }
}

/**
 * What the trust rule says about a folder: a mark covers it (with its real
 * path), no mark covers it, the agent of another thread can write the git
 * folder of its repository (with the real folder of that thread as
 * `writer`, each config key that names a path it can write, with its file,
 * as `settings`, or none, and the old remote file that names it as `file`),
 * a mark covers it but its repository has a shell setting (with each one,
 * its key, file and text, as `settings`), or it is not a folder on the Mac.
 */
export type Trust =
  | { kind: "trusted"; folder: string }
  | { kind: "untrusted"; failed?: Failure }
  | {
      kind: "exposed"
      folder: string
      writer: string
      settings: Setting[]
      file?: string
    }
  | {
      kind: "commands"
      folder: string
      settings: (Setting & { value: string })[]
    }
  | { kind: "missing" }

/**
 * The hash of an approval is not the hash of the setup script now: the file
 * changed after the owner saw it, or it is gone (runner issue 30).
 */
export class SetupChanged extends Error {
  constructor() {
    super(
      "The setup script changed, or it is gone. Read its steps again before you approve them.",
    )
    this.name = "SetupChanged"
  }
}

/**
 * The checkout that holds a folder: the nearest folder at or above it with
 * a `.git`. The setup file lives there, so a row of a subfolder or of the
 * checkout itself shows the same script that a new worktree runs. The
 * folder itself when none is found.
 */
function checkoutOf(folder: string): string {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir
    if (dirname(dir) === dir) return folder
  }
}

/** The setup of a folder, as the list shows it. */
function setupView(row: StoredRepository): Repository["setup"] {
  const setup = readSetup(checkoutOf(row.folder))
  if (setup === null || "error" in setup) return null
  return {
    hash: setup.hash,
    steps: setup.steps,
    approved: row.setupHash === setup.hash,
  }
}

/** The `owner/name` of the `origin` remote of a folder, or null. */
async function repositoryOf(folder: string): Promise<string | null> {
  try {
    const origin = await originOf(folder)
    return origin === null ? null : formatRepository(origin.repository)
  } catch {
    // Not a repository, or git failed: the list shows no repository.
    return null
  }
}

function view(row: StoredRepository): Repository {
  return {
    id: row.id,
    folder: row.folder,
    repository: row.repository,
    trusted: row.trustedAt !== null,
    addedAt: row.addedAt,
    trustedAt: row.trustedAt,
    exists: exists(row.folder),
    setup: setupView(row),
  }
}

/**
 * The setup script of a main checkout for a new worktree (runner issue
 * 30): the file, and whether the owner approved its hash. Null with no
 * file. A file that the runner does not take gives its reason.
 */
export type SetupApproval =
  | { kind: "none" }
  | { kind: "invalid"; error: string }
  | { kind: "unapproved"; setup: SetupFile }
  | { kind: "approved"; setup: SetupFile }

export type Repositories = {
  /** The list, with `exists` from a `stat` of each folder now. */
  list(): Repository[]
  /**
   * Adds a folder that exists, at its real path, with the repository of
   * its `origin` remote. The same folder again changes only the mark. It
   * throws `FolderMissing` for a path that is not a folder, and
   * `FolderTooWide` for a folder that cannot hold a mark.
   */
  add(folder: string, trust: boolean): Promise<Repository>
  /**
   * Sets or takes back the mark of a row. Null for an unknown id. A new
   * mark throws as `add` does.
   */
  trust(id: string, trust: boolean): Repository | null
  /**
   * Approves the setup script of a row by its hash (runner issue 30). Only
   * the socket calls it (rule 9). Null for an unknown id. It throws
   * `SetupChanged` when `hash` is not the hash of the file now.
   */
  approveSetup(id: string, hash: string): Repository | null
  /** The setup script of a main checkout, and its approval. */
  setup(main: string): SetupApproval
  /** Takes a row off the list, with its mark. Its threads stay. */
  remove(id: string): boolean
  /**
   * Whether a mark on the folder or a folder above it covers it. A folder
   * of a worktree that the runner made takes the mark of its main checkout.
   */
  trusted(
    folder: string,
    own?: Pick<StoredWorktree, "main" | "folder"> | null,
  ): Trust
  /**
   * Puts the real path of a trusted folder that a thread starts in on the
   * list, with no mark of its own. A folder on the list stays as it is.
   */
  note(folder: string): Promise<void>
  /**
   * Reads the repository of each row that the runner never read, such as
   * the marks of the first start.
   */
  fill(): Promise<void>
}

export type RepositoryHooks = {
  /**
   * A mark went: the owner took it back, or took its row off the list. The
   * core stops the turn of each thread that no mark covers now, as Claude
   * Code reads the trust of a folder only at the start of a session.
   */
  onMarkGone?: () => void
}

export function makeRepositories(
  store: Store,
  hooks: RepositoryHooks = {},
): Repositories {
  return {
    list: () => store.repositories().map(view),

    async add(folder, trust) {
      const real = realFolder(folder)
      if (real === null) throw new FolderMissing(folder)
      const failure = canHoldMark(real, { underHome: false })
      if (failure !== null) throw new FolderTooWide(folder, failure)
      const repository = await repositoryOf(real)
      return view(store.putRepository({ folder: real, repository, trust }))
    },

    trust(id, trust) {
      if (trust) {
        // The same rule as `add`: the folder may have changed since the row
        // joined the list.
        const folder = store.repositories().find((one) => one.id === id)?.folder
        if (folder !== undefined) {
          // A folder that is now a link, or whose case changed, is not the
          // folder that the owner added.
          const real = realFolder(folder)
          if (real !== folder) throw new FolderMissing(folder)
          const failure = canHoldMark(real, { underHome: false })
          if (failure !== null) throw new FolderTooWide(folder, failure)
        }
      }
      const row = store.trustRepository(id, trust)
      if (row !== null && !trust) hooks.onMarkGone?.()
      return row === null ? null : view(row)
    },

    approveSetup(id, hash) {
      const row = store.repositories().find((one) => one.id === id)
      if (row === undefined) return null
      const setup = readSetup(checkoutOf(row.folder))
      if (setup === null || "error" in setup || setup.hash !== hash) {
        throw new SetupChanged()
      }
      const approved = store.approveSetup(id, hash)
      return approved === null ? null : view(approved)
    },

    setup(main) {
      const setup = readSetup(main)
      if (setup === null) return { kind: "none" }
      if ("error" in setup) return { kind: "invalid", error: setup.error }
      // Any row of this checkout may hold the approval: the row of the
      // checkout, or of a folder inside it.
      const approved = store
        .repositories()
        .some(
          (one) =>
            one.setupHash === setup.hash && checkoutOf(one.folder) === main,
        )
      return approved
        ? { kind: "approved", setup }
        : { kind: "unapproved", setup }
    },

    remove(id) {
      const removed = store.deleteRepository(id)
      if (removed) hooks.onMarkGone?.()
      return removed
    },

    // `own` is the worktree of the thread that asks, before its row is in
    // the store: the create makes it before its step commits.
    trusted(folder, own) {
      // A worktree that the runner made is trusted when its main checkout
      // is trusted (runner spec 5.12), and when the rule of a mark holds for
      // its own folders, as if a mark were on its top.
      const real = realFolder(folder)
      const path = real ?? folder
      const worktree =
        own !== undefined && own !== null && covers(own.folder, path)
          ? own
          : store.worktrees().find((row) => covers(row.folder, path))
      if (worktree !== undefined) return worktreeTrust(worktree, real)
      return markTrust(real)
    },

    // The row comes first, and the read of git after it only updates it:
    // a row that the owner takes off the list during the read stays off.
    async note(folder) {
      const row = store.noteRepository(folder)
      if (row === null) return
      store.nameRepository(row.id, await repositoryOf(folder))
    },

    async fill() {
      for (const row of store.repositories()) {
        if (row.readAt !== null) continue
        store.nameRepository(row.id, await repositoryOf(row.folder))
      }
    },
  }

  /** The trust rule of a folder that is in no worktree of the runner. */
  function markTrust(real: string | null): Trust {
    if (real === null) return { kind: "missing" }
    // Each folder from the thread's folder up to the mark, and each one
    // above the mark, must be the owner's alone, now: another user could
    // have opened one, or made one again, since the mark (`ownPath`). No
    // other thread may write its git folder: a thread can have started in
    // a folder above it since the last check. The folder of this thread
    // counts first, also before the thread exists (`thread.create`): its
    // own agent can write a git folder below it, as of a bare repository.
    const others = threadFolders(store).filter((folder) => folder !== real)
    const folders = [real, ...others]
    const writer = (path: string) => writerOf(folders, path)
    let exposed: {
      writer: string
      settings: Setting[]
      file?: string
    } | null = null
    // A mark that trusts the folder wins, then a thread that can write
    // its git folder, then a shell setting of its repository.
    let asks: (Setting & { value: string })[] | null = null
    // The cause of the deepest mark that covers the folder and refuses it:
    // its check is the one nearest the folder.
    let failed: { cause: Failure; depth: number } | null = null
    for (const row of store.repositories()) {
      if (row.trustedAt === null) continue
      const owned = ownPath(real, row.folder, writer)
      if (owned.own) return { kind: "trusted", folder: real }
      if (exposed === null && owned.writer !== null) {
        exposed = {
          writer: owned.writer,
          settings: owned.settings,
          ...(owned.file === undefined ? {} : { file: owned.file }),
        }
      }
      if (asks === null && owned.asks !== undefined) asks = owned.asks
      if (
        owned.failed !== undefined &&
        (failed === null || row.folder.length > failed.depth)
      ) {
        failed = { cause: owned.failed, depth: row.folder.length }
      }
    }
    if (exposed !== null) return { kind: "exposed", folder: real, ...exposed }
    if (asks !== null) return { kind: "commands", folder: real, settings: asks }
    return failed === null
      ? { kind: "untrusted" }
      : { kind: "untrusted", failed: failed.cause }
  }

  /**
   * The trust rule of a folder of a worktree that the runner made. Before
   * the worktree exists, the rule of its main checkout decides, so a retry
   * of a first turn whose worktree failed passes the check and makes it.
   */
  function worktreeTrust(
    row: Pick<StoredWorktree, "main" | "folder">,
    real: string | null,
  ): Trust {
    const mainReal = realFolder(row.main)
    const main = markTrust(mainReal)
    if (main.kind !== "trusted" || real === null) return main
    const others = threadFolders(store).filter((folder) => folder !== real)
    const owned = ownPath(real, row.folder, (path) =>
      writerOf([real, ...others], path),
    )
    if (owned.own) return { kind: "trusted", folder: real }
    if (owned.writer !== null) {
      return {
        kind: "exposed",
        folder: real,
        writer: owned.writer,
        settings: owned.settings,
        ...(owned.file === undefined ? {} : { file: owned.file }),
      }
    }
    if (owned.asks !== undefined)
      return { kind: "commands", folder: real, settings: owned.asks }
    return owned.failed === undefined
      ? { kind: "untrusted" }
      : { kind: "untrusted", failed: owned.failed }
  }
}
