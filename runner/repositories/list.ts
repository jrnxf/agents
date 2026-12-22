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

import { originOf } from "../github/git"
import { covers, realFolder } from "./path"

import type { Repository } from "@jrnxf/agents/chat/protocol"

import type { StoredRepository, Store } from "../store/store"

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

/** The `owner/name` of the `origin` remote of a folder, or null. */
async function repositoryOf(folder: string): Promise<string | null> {
  try {
    const origin = await originOf(folder)
    return origin === null
      ? null
      : `${origin.repository.owner}/${origin.repository.name}`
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
   * throws `FolderMissing` for a path that is not a folder.
   */
  add(folder: string, trust: boolean): Promise<Repository>
  /** Sets or takes back the mark of a row. Null for an unknown id. */
  trust(id: string, trust: boolean): Repository | null
  /** Takes a row off the list, with its mark. Its threads stay. */
  remove(id: string): boolean
  /**
   * The real path of a folder, when it or a folder above it has a mark, or
   * when it is in a worktree of the runner whose main checkout has one.
   * Null when no mark covers it, and for a path that is not a folder.
   */
  trusted(folder: string): string | null
  /**
   * Puts the real path of a trusted folder that a thread starts in on the
   * list, with no mark of its own. A folder on the list stays as it is.
   */
  note(folder: string): Promise<void>
  /** Reads the repository of each row that has none, such as the marks of the first start. */
  fill(): Promise<void>
}

export function makeRepositories(store: Store): Repositories {
  return {
    list: () => store.repositories().map(view),

    async add(folder, trust) {
      const real = realFolder(folder)
      if (real === null) throw new FolderMissing(folder)
      const repository = await repositoryOf(real)
      return view(store.putRepository({ folder: real, repository, trust }))
    },

    trust(id, trust) {
      const row = store.trustRepository(id, trust)
      return row === null ? null : view(row)
    },

    remove: (id) => store.deleteRepository(id),

    trusted(folder) {
      const real = realFolder(folder)
      if (real === null) return null
      const marks = store
        .repositories()
        .filter((row) => row.trustedAt !== null)
        .map((row) => row.folder)
      const marked = (path: string) => marks.some((mark) => covers(mark, path))
      if (marked(real)) return real
      // A worktree that the runner made is trusted while its main checkout
      // is (runner spec 5.11 and 5.12). The mark of the main checkout is
      // read now, so a mark that the owner took back holds for each of its
      // worktrees too.
      const worktree = store
        .worktrees()
        .some(
          (row) =>
            row.removedAt === null &&
            covers(row.folder, real) &&
            marked(row.main),
        )
      return worktree ? real : null
    },

    async note(folder) {
      if (store.repositories().some((row) => row.folder === folder)) return
      const repository = await repositoryOf(folder)
      store.putRepository({ folder, repository, trust: null })
    },

    async fill() {
      for (const row of store.repositories()) {
        if (row.repository !== null) continue
        const repository = await repositoryOf(row.folder)
        if (repository !== null) {
          store.putRepository({ folder: row.folder, repository, trust: null })
        }
      }
    },
  }
}
