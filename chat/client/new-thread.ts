// The new thread page as plain data (thread screens spec 5.13, issue 06):
// the items of the repository chip, the two picks before a thread exists,
// and the `thread.create` that Send makes. Pure, so `bun test` covers it.
import {
  CLAUDE_PROVIDER,
  PROVIDERS,
  modeName,
  modelLabelOf,
  type Provider,
} from "./providers"
import { repositoryLabel } from "./thread-turns"

import type { Command, ThreadPlace, ThreadSummary } from "../protocol"
import type { MakeId, PickView } from "./composer"

/** One item of the repository chip, keyed by its folder. */
export type RepositoryItem = {
  folder: string
  /** The `repository` of the place of the newest thread in the folder. */
  repository?: string
  /** The repository, else the last part of the folder path. */
  label: string
}

/**
 * The items of the repository chip: each `folder` of the places of the
 * summaries, once. A runner lists no folder yet (spec 5.14), so the threads
 * it holds give the list. The folder of the thread with the newest last
 * entry comes first, as the owner used it last. A thread with no folder
 * gives no item.
 */
export function repositoryItems(
  summaries: readonly ThreadSummary[],
): RepositoryItem[] {
  const newest = new Map<string, ThreadSummary>()
  for (const summary of summaries) {
    const folder = summary.place.folder?.trim()
    if (folder === undefined || folder === "") continue
    const seen = newest.get(folder)
    if (seen === undefined || (summary.lastAt ?? 0) > (seen.lastAt ?? 0)) {
      newest.set(folder, summary)
    }
  }
  return [...newest.entries()]
    .toSorted(([, a], [, b]) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    .map(([folder, summary]) => {
      const repository = summary.place.repository?.trim()
      const place =
        repository === undefined || repository === ""
          ? { folder }
          : { folder, repository }
      return { ...place, label: repositoryLabel(place) ?? folder }
    })
}

/** The item of a folder that "Choose a folder" gave: no repository. */
export function folderItem(folder: string): RepositoryItem {
  return { folder, label: repositoryLabel({ folder }) ?? folder }
}

/** The place of `thread.create` for an item: its folder, and no branch. */
export function placeOf(item: RepositoryItem): ThreadPlace {
  return item.repository === undefined
    ? { folder: item.folder }
    : { folder: item.folder, repository: item.repository }
}

/** The provider of a model. The runner has the Claude driver only. */
export function providerOf(model: string): Provider {
  return (
    PROVIDERS.find((p) => p.models.some((m) => m.id === model)) ??
    CLAUDE_PROVIDER
  )
}

/** The model of a new thread before the owner picks one: the first. */
export const DEFAULT_MODEL = CLAUDE_PROVIDER.models[0]?.id ?? "claude-opus-5-5"

/**
 * The mode pick of the new thread: the modes of the provider. No thread
 * exists yet, so no `session` frame lists them (spec 5.14).
 */
export function newThreadModePick(
  provider: Provider,
  mode: string | null,
): PickView {
  const value = mode ?? provider.defaultMode
  return {
    option: "permissionMode",
    value,
    label: modeName(value),
    choices: provider.modes.map((m) => ({ value: m, label: modeName(m) })),
    waiting: null,
  }
}

/** The model pick of the new thread: the models of each provider. */
export function newThreadModelPick(model: string): PickView {
  return {
    option: "model",
    value: model,
    label: modelLabelOf(model),
    choices: PROVIDERS.flatMap((p) =>
      p.models.map((m) => ({ value: m.id, label: m.label })),
    ),
    waiting: null,
  }
}

export type NewThreadDraft = {
  /** The id of the runner that will own the thread. */
  runner: string
  place: ThreadPlace
  model: string
  /** The picked mode, or the mode of the repository. Null: neither. */
  mode: string | null
  text: string
}

export type ThreadCreate = Extract<Command, { type: "thread.create" }>

const uuid: MakeId = () => crypto.randomUUID()

/**
 * `thread.create` of a draft: a thread id that the app makes, the runner,
 * the place, the provider of the model, the model, a mode and the first
 * message. The command requires a mode, so a draft with none names the
 * default mode of the provider (spec 5.14).
 */
export function createCommand(
  draft: NewThreadDraft,
  makeId: MakeId = uuid,
): ThreadCreate {
  const provider = providerOf(draft.model)
  return {
    type: "thread.create",
    id: makeId(),
    thread: makeId(),
    runner: draft.runner,
    place: draft.place,
    provider: provider.id,
    model: draft.model,
    permissionMode: draft.mode ?? provider.defaultMode,
    message: { id: makeId(), text: draft.text.trim() },
  }
}

/** True when a kept `thread.create` holds the same draft. */
function sameDraft(kept: ThreadCreate, draft: NewThreadDraft): boolean {
  const provider = providerOf(draft.model)
  return (
    kept.runner === draft.runner &&
    kept.place.folder === draft.place.folder &&
    kept.place.repository === draft.place.repository &&
    kept.model === draft.model &&
    kept.permissionMode === (draft.mode ?? provider.defaultMode) &&
    kept.message.text === draft.text.trim()
  )
}

/**
 * The `thread.create` of a Send. A send that failed may have reached the
 * runner, so while the draft stays the same, the next Send sends the kept
 * command again, with its ids: the runner answers a command id it knows
 * with its kept receipt, and starts no second thread. A changed draft makes
 * a new command.
 */
export function createOrRetry(
  kept: ThreadCreate | null,
  draft: NewThreadDraft,
  makeId: MakeId = uuid,
): ThreadCreate {
  return kept !== null && sameDraft(kept, draft)
    ? kept
    : createCommand(draft, makeId)
}
