// The Store tab: the keys of the agent, and the editor of one key. A click on
// a row opens the editor under it, at the full width of the card. The Add key
// row at the end opens an editor for a new key. A list of strings opens as one
// input per item. Any other value opens as JSON text.
import * as React from "react"
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers"
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { StoreRow } from "@/api/agent-view"
import { ApiRequestError } from "@/api/client"
import { keys } from "@/api/keys"
import { useDeleteStoreValue, useSetStoreValue } from "@/api/queries"
import {
  isStringList,
  itemIssue,
  keyIssue,
  listMeta,
  listValue,
  opensAsList,
  parseDraft,
  prettyJson,
  rawMeta,
  type EditorView,
  type ParsedDraft,
  type StoreJson,
} from "@/api/store-edit"
import { kvLimits } from "@platform/tools/kv-limits"
import type { StoreResponse } from "@platform/http/api-types"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

/** The columns of a row: key, value, time and the chevron. */
export const storeGrid =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_14px] items-center gap-x-3 px-3.5 py-1.5 sm:gap-x-4"

/** The time a saved row keeps its tint, in ms. */
const savedMs = 2000

// An editor field. A phone gets 16 px text, so the browser does not zoom in.
const field =
  "w-full min-w-0 rounded-[10px] border border-input bg-transparent font-mono text-base leading-[22px] text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 sm:text-xs sm:leading-5 dark:bg-input/30"

const label = "text-xs leading-4 font-medium text-muted-foreground"

type Open = { kind: "key"; key: string } | { kind: "new"; key: string } | null

export function StoreRows({
  agentId,
  rows,
  initialKey,
  onKeyUsed,
}: {
  agentId: string
  rows: StoreRow[]
  /** A key to open at once, from the link of a failed run. */
  initialKey?: string
  onKeyUsed?: () => void
}) {
  const [open, setOpen] = React.useState<Open>(() => {
    if (initialKey === undefined) return null
    return rows.some((row) => row.key === initialKey)
      ? { kind: "key", key: initialKey }
      : { kind: "new", key: initialKey }
  })
  const [saved, setSaved] = React.useState<string | null>(null)
  // The rows as they were when the editor opened. A key that another writer
  // deletes while its editor is open keeps its place, so the draft stays.
  // The key from the link gets an empty item with the caret in it, once.
  const [linked, setLinked] = React.useState(initialKey)
  const [kept, setKept] = React.useState<StoreRow | null>(() =>
    initialKey === undefined
      ? null
      : (rows.find((row) => row.key === initialKey) ?? null)
  )

  React.useEffect(() => {
    if (initialKey !== undefined) onKeyUsed?.()
    // The key is used once, at the first render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    if (saved === null) return
    const timer = window.setTimeout(() => setSaved(null), savedMs)
    return () => window.clearTimeout(timer)
  }, [saved])

  const shown =
    open?.kind === "key" &&
    kept !== null &&
    !rows.some((row) => row.key === open.key)
      ? [...rows, kept]
      : rows
  const existing = rows.map((row) => row.key)

  function toggle(row: StoreRow) {
    if (open?.kind === "key" && open.key === row.key) {
      setOpen(null)
      return
    }
    setOpen({ kind: "key", key: row.key })
    setKept(row)
    setSaved(null)
    setLinked(undefined)
  }

  function done(key: string | null) {
    setOpen(null)
    setKept(null)
    setSaved(key)
    setLinked(undefined)
  }

  return (
    <>
      {rows.length === 0 && open?.kind !== "key" && (
        <p
          data-slot="store-empty"
          className="px-3.5 py-2 text-[0.8125rem] leading-5 text-muted-foreground"
        >
          The store has no key yet.
        </p>
      )}
      {(shown.length > 0 || open?.kind === "new") && (
        <ul className="divide-y text-[0.8125rem] leading-5">
          {shown.map((row) => {
            const isOpen = open?.kind === "key" && open.key === row.key
            const editorId = `store-editor-${row.key}`
            return (
              <li
                key={row.key}
                data-key={row.key}
                data-open={isOpen || undefined}
                data-saved={saved === row.key || undefined}
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? editorId : undefined}
                  onClick={() => toggle(row)}
                  className={cn(
                    storeGrid,
                    "w-full cursor-pointer text-left text-xs leading-4 transition-colors duration-700 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                    isOpen && "bg-selected hover:bg-selected",
                    saved === row.key && "bg-live-soft duration-0"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2 font-mono text-foreground">
                    <span className="truncate">{row.key}</span>
                    {row.agentNote !== null && (
                      <span
                        data-slot="agent-tag"
                        className="flex-none rounded-full border px-1.5 font-sans text-[11px] leading-3.5 text-muted-foreground max-sm:hidden"
                      >
                        agent
                      </span>
                    )}
                  </span>
                  <span className="truncate font-mono text-muted-foreground">
                    {row.value}
                  </span>
                  <span
                    className={cn(
                      "flex items-center justify-end gap-1.25 whitespace-nowrap text-muted-foreground num",
                      saved === row.key && "text-pass"
                    )}
                  >
                    {saved === row.key && (
                      <CheckIcon className="size-3" aria-label="Saved" />
                    )}
                    {row.updated}
                  </span>
                  <span
                    className={cn(
                      "flex text-muted-foreground",
                      isOpen && "text-foreground"
                    )}
                    aria-hidden
                  >
                    {isOpen ? (
                      <ChevronDownIcon className="size-3.5" />
                    ) : (
                      <ChevronRightIcon className="size-3.5" />
                    )}
                  </span>
                </button>
                {isOpen && (
                  <KeyEditor
                    id={editorId}
                    agentId={agentId}
                    row={rows.find((r) => r.key === row.key) ?? null}
                    rowKey={row.key}
                    focusEmpty={linked === row.key}
                    existing={existing}
                    onClose={() => done(null)}
                    onSaved={done}
                  />
                )}
              </li>
            )
          })}
          {open?.kind === "new" && (
            <li data-slot="store-new">
              <KeyEditor
                id="store-editor-new"
                agentId={agentId}
                row={null}
                rowKey={open.key}
                isNew
                joined={shown.length > 0}
                focusEmpty={open.key !== ""}
                existing={existing}
                onClose={() => done(null)}
                onSaved={done}
              />
            </li>
          )}
        </ul>
      )}
      {open?.kind !== "new" && (
        <button
          type="button"
          data-slot="store-add"
          onClick={() => {
            setOpen({ kind: "new", key: "" })
            setKept(null)
            setSaved(null)
            setLinked(undefined)
          }}
          className="flex w-full cursor-pointer items-center gap-2 border-t px-3.5 py-1.5 text-left text-xs leading-4 font-medium text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <PlusIcon className="size-3" aria-hidden />
          Add key
        </button>
      )}
    </>
  )
}

/* ------------------------------------------------------------------
   The editor of one key.
------------------------------------------------------------------ */

type Item = { id: number; text: string }

let nextItem = 0
const toItems = (texts: readonly string[]): Item[] =>
  (texts.length === 0 ? [""] : texts).map((text) => ({
    id: nextItem++,
    text,
  }))

type Draft = { view: EditorView; items: Item[]; text: string }

function draftFor(value: unknown, isNew: boolean): Draft {
  if (isNew) return { view: "list", items: toItems([]), text: "[]" }
  return opensAsList(value)
    ? {
        view: "list",
        items: toItems(value as string[]),
        text: prettyJson(value),
      }
    : { view: "raw", items: toItems([]), text: prettyJson(value) }
}

/** The answer of the service to a save that came too late. */
/** A write that found a newer value. The kind says which write it was. */
type Stale = {
  kind: "save" | "delete"
  message: string
  current: StoreRow | null
}

function staleHint(stale: Stale): string {
  if (stale.kind === "delete") {
    return stale.current === null
      ? "Another writer deleted it."
      : "Delete again to remove the new value, or load it."
  }
  return stale.current === null
    ? "Save again to add it back."
    : "Save again to replace the new value, or load it."
}

function KeyEditor({
  id,
  agentId,
  row,
  rowKey,
  isNew = false,
  joined = false,
  focusEmpty,
  existing,
  onClose,
  onSaved,
}: {
  id: string
  agentId: string
  /** The key as the store holds it now, or null for a new or deleted key. */
  row: StoreRow | null
  rowKey: string
  isNew?: boolean
  /** A new key under other rows: the line of the list is its top border. */
  joined?: boolean
  /** Put the caret in the last item at once, with a new empty item. */
  focusEmpty: boolean
  existing: readonly string[]
  onClose: () => void
  onSaved: (key: string | null) => void
}) {
  const client = useQueryClient()
  const save = useSetStoreValue(agentId)
  const remove = useDeleteStoreValue(agentId)
  const [key, setKey] = React.useState(rowKey)
  const [keyTouched, setKeyTouched] = React.useState(false)
  const [draft, setDraft] = React.useState<Draft>(() => {
    const first = draftFor(row?.raw, isNew)
    if (focusEmpty && !isNew && first.view === "list") {
      const last = first.items.at(-1)
      if (last !== undefined && last.text !== "") {
        first.items = [...first.items, ...toItems([""])]
      }
    }
    return first
  })
  // The write the editor started from. The service refuses a save when the
  // key changed after it, so a change by the agent is never lost by chance.
  const [base, setBase] = React.useState<{
    updatedAt: string | null
    raw: unknown
  }>(() => ({ updatedAt: row?.updatedAt ?? null, raw: row?.raw }))
  const [stale, setStale] = React.useState<Stale | null>(null)
  const [failure, setFailure] = React.useState<string | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [focusItem, setFocusItem] = React.useState<number | null>(() =>
    focusEmpty ? (draft.items.at(-1)?.id ?? null) : null
  )
  const keyRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (isNew && !focusEmpty) keyRef.current?.focus()
  }, [isNew, focusEmpty])

  const pending = save.isPending || remove.isPending
  const parsed: ParsedDraft =
    draft.view === "raw" ? parseDraft(draft.text) : { ok: true, value: [] }
  const value: StoreJson | undefined =
    draft.view === "list"
      ? listValue(draft.items.map((item) => item.text))
      : parsed.ok
        ? parsed.value
        : undefined
  const meta =
    draft.view === "list"
      ? listMeta(draft.items.map((item) => item.text))
      : rawMeta(parsed)
  const texts = draft.items.map((item) => item.text)
  const itemIssues =
    draft.view === "list"
      ? draft.items.map((item) => itemIssue(item.text, texts))
      : []
  const keyProblem = isNew ? keyIssue(key, existing) : null
  const showKeyProblem =
    keyProblem !== null && (keyTouched || keyProblem !== "Give the key a name.")
  const unchanged =
    !isNew &&
    base.updatedAt !== null &&
    value !== undefined &&
    JSON.stringify(value) === JSON.stringify(base.raw)
  const canSave =
    value !== undefined &&
    !meta.error &&
    itemIssues.every((issue) => issue === null) &&
    keyProblem === null &&
    !unchanged &&
    !confirming &&
    !pending
  const canList =
    draft.view === "list" || (parsed.ok && isStringList(parsed.value))

  function update(next: Partial<Draft>) {
    setDraft((old) => ({ ...old, ...next }))
    setFailure(null)
  }

  function show(view: EditorView) {
    if (view === draft.view) return
    if (view === "raw") {
      update({ view, text: prettyJson(listValue(texts)) })
      return
    }
    if (!parsed.ok || !isStringList(parsed.value)) return
    update({ view, items: toItems(parsed.value) })
  }

  /** The current entry of the key, after the list loaded again. */
  function currentRow(): StoreRow | null {
    const data = client.getQueryData<StoreResponse>(keys.store(agentId))
    const entry = data?.entries.find((e) => e.key === (isNew ? key : rowKey))
    if (entry === undefined) return null
    return {
      key: entry.key,
      value: "",
      updated: "",
      raw: entry.value,
      updatedAt: entry.updatedAt,
      agentNote: null,
    }
  }

  function onError(kind: Stale["kind"], error: Error) {
    // A new key that another writer added meanwhile: the key check now says
    // so and points to its row.
    if (error instanceof ApiRequestError && error.status === 409 && !isNew) {
      const current = currentRow()
      // The next save or delete replaces the new value on purpose.
      setBase({ updatedAt: current?.updatedAt ?? null, raw: current?.raw })
      setStale({ kind, message: error.message, current })
      setConfirming(false)
      return
    }
    setFailure(error.message)
    setConfirming(false)
  }

  function submit() {
    if (!canSave || value === undefined) return
    const target = isNew ? key : rowKey
    setFailure(null)
    save.mutate(
      { key: target, value, expectedUpdatedAt: base.updatedAt },
      {
        onSuccess: () => onSaved(target),
        onError: (error) => onError("save", error),
      }
    )
  }

  function confirmDelete() {
    if (base.updatedAt === null) return
    remove.mutate(
      { key: rowKey, expectedUpdatedAt: base.updatedAt },
      {
        onSuccess: () => onSaved(null),
        onError: (error) => onError("delete", error),
      }
    )
  }

  function loadNew() {
    if (stale === null) return
    const fresh = stale.current
    setDraft(draftFor(fresh?.raw ?? [], fresh === null))
    setStale(null)
  }

  const disabled = pending || confirming
  const metaId = `${id}-meta`

  return (
    <div
      id={id}
      data-slot="store-editor"
      className={cn(
        "border-t bg-subtle px-3.5 pt-2.5 pb-3",
        joined && "border-t-0"
      )}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          // The delete confirm takes its own answer, not a save.
          if (!confirming) submit()
        }
      }}
    >
      {row !== null && row.agentNote !== null && stale === null && (
        <p
          data-slot="agent-note"
          className="mb-2.5 rounded-lg border bg-attn-soft px-2.5 py-1.25 text-xs leading-4.5 text-attn"
        >
          {row.agentNote}
        </p>
      )}
      {stale !== null && (
        <div
          data-slot="store-stale"
          role="alert"
          className="mb-2.5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 rounded-lg border bg-attn-soft px-2.5 py-1.25 text-xs leading-4.5 text-attn"
        >
          <span>
            {stale.message} {staleHint(stale)}
          </span>
          {stale.current !== null && (
            <Button
              size="xs"
              variant="outline"
              className="text-foreground"
              onClick={loadNew}
            >
              Load the new value
            </Button>
          )}
        </div>
      )}
      {isNew && (
        <>
          <div className="mb-1.5 flex min-h-6.5 items-center justify-between gap-3">
            <label htmlFor={`${id}-key`} className={label}>
              Key
            </label>
            <span className="text-xs leading-4 text-muted-foreground">
              1 to {kvLimits.keyChars} characters
            </span>
          </div>
          <input
            ref={keyRef}
            id={`${id}-key`}
            data-slot="store-key"
            value={key}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={showKeyProblem || undefined}
            aria-describedby={showKeyProblem ? `${id}-key-msg` : undefined}
            onChange={(event) => {
              setKey(event.target.value)
              setFailure(null)
            }}
            onBlur={() => setKeyTouched(true)}
            className={cn(field, "min-h-8 px-2.5 py-1 sm:py-1.25")}
          />
          {showKeyProblem && (
            <p
              id={`${id}-key-msg`}
              className="mt-1 text-xs leading-4.5 text-destructive"
            >
              {keyProblem}
            </p>
          )}
        </>
      )}
      <div
        className={cn(
          "mb-1.5 flex min-h-6.5 items-center justify-between gap-3",
          isNew && "mt-2.5"
        )}
      >
        <span id={`${id}-value`} className={label}>
          Value
        </span>
        <ViewSwitch
          view={draft.view}
          canList={canList}
          disabled={disabled}
          onChange={show}
        />
      </div>
      {draft.view === "list" ? (
        <ListEditor
          items={draft.items}
          issues={itemIssues}
          disabled={disabled}
          focusItem={focusItem}
          onFocused={() => setFocusItem(null)}
          labelId={`${id}-value`}
          metaId={metaId}
          onChange={(items) => update({ items })}
        />
      ) : (
        <RawEditor
          text={draft.text}
          parsed={parsed}
          disabled={disabled}
          labelId={`${id}-value`}
          metaId={metaId}
          invalid={meta.error}
          onChange={(text) => update({ text })}
        />
      )}
      <div
        className={cn(
          "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5",
          draft.view === "list" && "pl-5.5"
        )}
      >
        {draft.view === "list" && (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              const [added] = toItems([""])
              if (added === undefined) return
              update({ items: [...draft.items, added] })
              setFocusItem(added.id)
            }}
          >
            <PlusIcon aria-hidden />
            Add item
          </Button>
        )}
        <span
          id={metaId}
          data-slot="store-meta"
          className={cn(
            "text-xs leading-4.5 text-muted-foreground num",
            meta.error && "text-destructive"
          )}
        >
          {meta.text}
        </span>
      </div>
      {failure !== null && (
        <p
          role="alert"
          data-slot="store-error"
          className="mt-2 text-xs leading-4.5 text-destructive"
        >
          {failure}
        </p>
      )}
      {confirming ? (
        <div
          data-slot="store-confirm"
          className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-2.5"
        >
          <span className="text-[0.8rem] leading-5 text-foreground">
            Delete <span className="font-mono text-xs">{rowKey}</span>? The
            value is lost.
          </span>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={pending}
            aria-busy={remove.isPending || undefined}
            onClick={confirmDelete}
          >
            {remove.isPending && <Spinner className="size-3.5" />}
            Delete key
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t pt-2.5">
          {!isNew && base.updatedAt !== null && (
            <Button
              size="sm"
              variant="ghost"
              className="-ml-2.5 text-destructive hover:text-destructive"
              disabled={pending}
              onClick={() => {
                setConfirming(true)
                setFailure(null)
              }}
            >
              <Trash2Icon aria-hidden />
              Delete key
            </Button>
          )}
          <span className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!canSave}
            aria-busy={save.isPending || undefined}
            // A save that waits stays in place, with the spinner in the
            // button, so the layout does not move.
            className={cn(save.isPending && "disabled:opacity-70")}
            onClick={submit}
          >
            {save.isPending && <Spinner className="size-3.5" />}
            Save
          </Button>
        </div>
      )}
    </div>
  )
}

function ViewSwitch({
  view,
  canList,
  disabled,
  onChange,
}: {
  view: EditorView
  canList: boolean
  disabled: boolean
  onChange: (view: EditorView) => void
}) {
  const item =
    "inline-flex h-5.5 cursor-pointer items-center rounded-md px-2 text-xs font-medium text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 data-disabled:cursor-default data-pressed:bg-background data-pressed:text-foreground data-pressed:shadow-sm/5 dark:data-pressed:bg-input"
  return (
    <ToggleGroup
      value={[view]}
      // A click on the open view gives no view. Keep the open one then.
      onValueChange={(next) => {
        const picked = next[0]
        if (picked === "list" || picked === "raw") onChange(picked)
      }}
      aria-label="Edit as"
      data-slot="store-view"
      className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5"
    >
      <Toggle
        value="list"
        disabled={disabled || !canList}
        title={canList ? undefined : "Only a list of strings opens as a list."}
        className={cn(item, !canList && "opacity-45")}
      >
        List
      </Toggle>
      <Toggle
        value="raw"
        disabled={disabled}
        className={cn(item, disabled && view !== "raw" && "opacity-45")}
      >
        Raw JSON
      </Toggle>
    </ToggleGroup>
  )
}

/* ------------------------------------------------------------------
   A list of strings: one input per item.
------------------------------------------------------------------ */

function ListEditor({
  items,
  issues,
  disabled,
  focusItem,
  onFocused,
  labelId,
  metaId,
  onChange,
}: {
  items: Item[]
  issues: (string | null)[]
  disabled: boolean
  focusItem: number | null
  onFocused: () => void
  labelId: string
  metaId: string
  onChange: (items: Item[]) => void
}) {
  const inputs = React.useRef(new Map<number, HTMLTextAreaElement>())
  // The item to focus after the next render: a moved item, or the item
  // next to a removed one. A move takes the input out of the page for a
  // moment, so it loses the focus.
  const refocus = React.useRef<number | null>(null)
  const setRefocus = (id: number) => {
    refocus.current = id
  }
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  React.useEffect(() => {
    if (refocus.current === null) return
    inputs.current.get(refocus.current)?.focus()
    refocus.current = null
  })

  React.useEffect(() => {
    if (focusItem === null) return
    inputs.current.get(focusItem)?.focus()
    onFocused()
  }, [focusItem, onFocused])

  function move(from: number, to: number) {
    if (to < 0 || to >= items.length) return
    const id = items[from]?.id
    onChange(arrayMove(items, from, to))
    if (id !== undefined) setRefocus(id)
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (over === null || active.id === over.id) return
    const from = items.findIndex((item) => item.id === active.id)
    const to = items.findIndex((item) => item.id === over.id)
    onChange(arrayMove(items, from, to))
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={items.map((item) => item.id)}
        strategy={verticalListSortingStrategy}
      >
        <ol
          aria-labelledby={labelId}
          data-slot="store-items"
          className="grid gap-1.5"
        >
          {items.map((item, index) => (
            <ListItem
              key={item.id}
              item={item}
              index={index}
              count={items.length}
              issue={issues[index] ?? null}
              disabled={disabled}
              metaId={metaId}
              inputRef={(node) => {
                if (node === null) inputs.current.delete(item.id)
                else inputs.current.set(item.id, node)
              }}
              onText={(text) => {
                // A paste of several lines gives one item for each line.
                const lines = text
                  .split(/\r?\n/)
                  .map((line) => line.trim())
                  .filter((line) => line !== "")
                if (!/[\r\n]/.test(text) || lines.length <= 1) {
                  const one = text.replace(/[\r\n]+/g, "")
                  onChange(
                    items.map((old) =>
                      old.id === item.id ? { ...old, text: one } : old
                    )
                  )
                  return
                }
                const added = toItems(lines.slice(1))
                onChange([
                  ...items.slice(0, index),
                  { ...item, text: lines[0] ?? "" },
                  ...added,
                  ...items.slice(index + 1),
                ])
                const last = added.at(-1)
                if (last !== undefined) setRefocus(last.id)
              }}
              onMove={(by) => move(index, index + by)}
              onRemove={() => {
                const rest = items.filter((old) => old.id !== item.id)
                const next = rest.length === 0 ? toItems([]) : rest
                onChange(next)
                const near = next[Math.min(index, next.length - 1)]
                if (near !== undefined) setRefocus(near.id)
              }}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  )
}

function ListItem({
  item,
  index,
  count,
  issue,
  disabled,
  metaId,
  inputRef,
  onText,
  onMove,
  onRemove,
}: {
  item: Item
  index: number
  count: number
  issue: string | null
  disabled: boolean
  metaId: string
  inputRef: (node: HTMLTextAreaElement | null) => void
  onText: (text: string) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled })
  const issueId = `store-item-${item.id}-msg`
  return (
    <li
      ref={setNodeRef}
      data-slot="store-item"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative grid gap-1", isDragging && "z-10")}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Move item ${index + 1} of ${count}`}
          title="Drag to reorder. Alt+Up and Alt+Down also move the item."
          disabled={disabled}
          className="flex h-8 w-4.5 flex-none cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground opacity-70 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 active:cursor-grabbing disabled:cursor-default disabled:opacity-35"
        >
          <GripVerticalIcon className="size-3.5" aria-hidden />
        </button>
        {/* A text area of one row, so a long URL wraps in its field on a
            phone. An item has no line break: Enter adds none. */}
        <textarea
          ref={inputRef}
          rows={1}
          value={item.text}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          aria-label={`Item ${index + 1}`}
          aria-invalid={issue !== null || undefined}
          aria-describedby={issue !== null ? `${issueId} ${metaId}` : metaId}
          placeholder={
            index === count - 1 ? "https://example.com/feed.xml" : undefined
          }
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
              event.preventDefault()
              return
            }
            if (!event.altKey) return
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault()
              onMove(event.key === "ArrowUp" ? -1 : 1)
            }
          }}
          className={cn(
            field,
            "field-sizing-content min-h-8 resize-none px-2.5 py-1 break-all sm:py-1.25",
            isDragging && "bg-background shadow-md dark:bg-card"
          )}
        />
        <Button
          size="icon"
          variant="ghost"
          aria-label={`Remove item ${index + 1}`}
          title="Remove this item"
          disabled={disabled}
          className="text-muted-foreground"
          onClick={onRemove}
        >
          <XIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
      {issue !== null && (
        <p
          id={issueId}
          className="mr-9 mb-0.5 ml-5.5 text-xs leading-4.5 text-destructive"
        >
          <UrlWords text={issue} />
        </p>
      )}
    </li>
  )
}

/** A message with the URL schemes in mono type. */
function UrlWords({ text }: { text: string }) {
  return text.split(/(https?:\/\/)/).map((part, index) =>
    /^https?:\/\/$/.test(part) ? (
      <span key={index} className="font-mono text-[11.5px]">
        {part}
      </span>
    ) : (
      part
    )
  )
}

/* ------------------------------------------------------------------
   Any other value: the JSON text. A mark under the text shows the place of
   a parse error.
------------------------------------------------------------------ */

function RawEditor({
  text,
  parsed,
  disabled,
  labelId,
  metaId,
  invalid,
  onChange,
}: {
  text: string
  parsed: ParsedDraft
  disabled: boolean
  labelId: string
  metaId: string
  /** A parse error or a value over the size limit. */
  invalid: boolean
  onChange: (text: string) => void
}) {
  const backdrop = React.useRef<HTMLDivElement>(null)
  const box =
    "col-start-1 row-start-1 max-h-[168px] min-h-[76px] w-full rounded-[10px] border px-2.5 py-2 font-mono text-[13px] leading-[18px] break-all whitespace-pre-wrap sm:text-xs"
  // The mark covers one character, where the parser stopped.
  const mark = parsed.ok ? null : { from: parsed.offset, to: parsed.offset + 1 }
  return (
    <div className="grid">
      <div
        ref={backdrop}
        aria-hidden
        className={cn(
          box,
          "overflow-hidden border-transparent text-transparent dark:bg-input/30"
        )}
      >
        {mark === null ? (
          text
        ) : (
          <>
            {text.slice(0, mark.from)}
            <mark className="rounded-[3px] bg-destructive/10 text-transparent outline outline-destructive dark:bg-destructive/20">
              {text.slice(mark.from, mark.to) || " "}
            </mark>
            {text.slice(mark.to)}
          </>
        )}
        {"\n"}
      </div>
      <textarea
        data-slot="store-raw"
        value={text}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        aria-labelledby={labelId}
        aria-describedby={metaId}
        aria-invalid={invalid || undefined}
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (backdrop.current !== null) {
            backdrop.current.scrollTop = event.currentTarget.scrollTop
          }
        }}
        className={cn(
          box,
          "field-sizing-content resize-none overflow-auto border-input bg-transparent text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20"
        )}
      />
    </div>
  )
}
