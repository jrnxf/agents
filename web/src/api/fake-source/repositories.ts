// The repository list of the fake runner (thread screens issue 12):
// `GET` and `POST /v1/repositories`, as `runner/server/server.ts` serves
// them, and the trust check of `thread.create` (`runner/thread/host.ts`).
// The folder of each fixture thread starts with a mark, as the first start
// of the runner marks the folder of each old thread.
import {
  REFUSAL,
  repositoryAddSchema,
  type Command,
  type Receipt,
  type Repository,
} from "@jrnxf/tiller/chat/protocol"

import { problem, type FakeModule } from "./http"

import type { FakeStore } from "./store"

const lists = new WeakMap<FakeStore, Repository[]>()

function listOf(store: FakeStore): Repository[] {
  let list = lists.get(store)
  if (list === undefined) {
    const folders = new Set<string>()
    for (const summary of store.summaries()) {
      const folder = summary.place.folder?.trim()
      if (folder) folders.add(folder)
    }
    list = [...folders].map((folder) => row(folder, null, true))
    lists.set(store, list)
  }
  return list
}

function row(
  folder: string,
  repository: string | null,
  trust: boolean,
): Repository {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    folder,
    repository,
    trusted: trust,
    addedAt: now,
    trustedAt: trust ? now : null,
    exists: true,
  }
}

/** True when a mark covers the folder: its own, or one of a folder above. */
function covered(list: readonly Repository[], folder: string): boolean {
  return list.some(
    (one) =>
      one.trusted &&
      (folder === one.folder || folder.startsWith(`${one.folder}/`)),
  )
}

/**
 * The refusal of `thread.create` in a folder with no mark, as the runner
 * gives it. Null when a mark covers the folder, or the place has none.
 */
export function untrustedCreate(
  store: FakeStore,
  command: Extract<Command, { type: "thread.create" }>,
): Receipt | null {
  const folder = command.place.folder?.trim()
  if (!folder || covered(listOf(store), folder)) return null
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: REFUSAL.folderUntrusted,
      message:
        "This folder is not trusted, or it failed the trust check. Trust it again on the Mac.",
    },
  }
}

/** Marks each folder, so a check starts a thread with no trust step. */
export function trustAll(store: FakeStore): void {
  const list = listOf(store)
  if (!covered(list, "/")) list.push(row("/", null, true))
}

async function add(request: Request, store: FakeStore): Promise<Response> {
  const list = listOf(store)
  const parsed = repositoryAddSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!parsed.success) {
    return problem(400, "body_invalid", "The body needs `folder` and `trust`.")
  }
  const { folder, trust } = parsed.data
  if (!folder.startsWith("/")) {
    return problem(
      400,
      "folder_missing",
      `${folder} is not a folder on this Mac.`,
    )
  }
  const at = list.findIndex((one) => one.folder === folder)
  const next = row(folder, null, trust)
  if (at === -1) list.push(next)
  else list[at] = { ...next, id: list[at]?.id ?? next.id }
  return Response.json(list.find((one) => one.folder === folder))
}

export const repositoriesModule: FakeModule = {
  name: "repositories",
  handle(request, url, store) {
    if (url.pathname !== "/v1/repositories") return null
    if (request.method === "GET") {
      return Response.json({ repositories: listOf(store) })
    }
    return request.method === "POST" ? add(request, store) : null
  },
}
