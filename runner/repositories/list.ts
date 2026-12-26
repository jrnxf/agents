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
import { statSync } from "node:fs"

import { formatRepository } from "../github/client"
import { originOf } from "../github/git"
import {
  canHoldMark,
  type Failure,
  failureText,
  ownPath,
  realFolder,
} from "./path"
import { threadFolders, writerOf } from "./thread-folders"

import type { Repository } from "@jrnxf/tiller/chat/protocol"

import type { StoredRepository, Store } from "../store/store"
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
  }
}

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
  /** Takes a row off the list, with its mark. Its threads stay. */
  remove(id: string): boolean
  /** Whether a mark on the folder or a folder above it covers it. */
  trusted(folder: string): Trust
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

    remove(id) {
      const removed = store.deleteRepository(id)
      if (removed) hooks.onMarkGone?.()
      return removed
    },

    trusted(folder) {
      const real = realFolder(folder)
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
      // The cause of the deepest mark that covers the folder and refuses
      // it: its check is the one nearest the folder.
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
      if (asks !== null)
        return { kind: "commands", folder: real, settings: asks }
      return failed === null
        ? { kind: "untrusted" }
        : { kind: "untrusted", failed: failed.cause }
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
}
