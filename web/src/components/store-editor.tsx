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
import { useQueryClient } from "@tanstack/react-query"
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
// The Store tab: the keys of the agent, and the editor of one key. A click on
// a row opens the editor under it, at the full width of the card. The Add key
// row at the end opens an editor for a new key. A new key asks for the type of
// its value first. Each type has its own input.
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { keys } from "@/api/keys"
import { useDeleteStoreValue, useSetStoreValue } from "@/api/queries"
import {
  draftValue,
  holdsRows,
  itemIssue,
  keyIssue,
  listValue,
  parseDraft,
  prettyJson,
  sizeLine,
  typeOf,
  valueTypes,
  type DraftInput,
  type Meta,
  type ParsedDraft,
  type StoreJson,
  type ValueType,
} from "@/api/store-edit"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { StoreResponse } from "@platform/http/api-types"

import type { StoreRow } from "@/api/agent-view"

/** The columns of a row: key, value, time and the chevron. */
export const storeGrid =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_14px] items-center gap-x-3 px-3.5 py-1.5 sm:gap-x-4"

/** The time a saved row keeps its tint, in ms. */
const savedMs = 2000

// An editor field. A phone gets 16 px text, so the browser does not zoom in.
const field =
  "w-full min-w-0 rounded-[10px] border border-input bg-transparent font-mono text-base leading-[22px] text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 sm:text-xs sm:leading-5 dark:bg-input/30"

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
      : (rows.find((row) => row.key === initialKey) ?? null),
  )

  React.useEffect(() => {
    if (initialKey !== undefined) onKeyUsed?.()
    // The key is used once, at the first render.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- see above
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
      {rows.length === 0 && open === null && (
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
                    "w-full cursor-pointer text-left text-xs leading-4 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
                    isOpen && "bg-selected hover:bg-selected",
                    saved === row.key && "animate-saved-tint",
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
                      saved === row.key && "text-pass",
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
                      isOpen && "text-foreground",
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
          className="flex w-full cursor-pointer items-center gap-2 border-t px-3.5 py-1.5 text-left text-xs leading-4 font-medium text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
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
type Field = { id: number; name: string; value: string }

let nextId = 0
const toItems = (texts: readonly string[]): Item[] =>
  (texts.length === 0 ? [""] : texts).map((text) => ({ id: nextId++, text }))
const toFields = (entries: readonly [string, string][]): Field[] =>
  (entries.length === 0 ? [["", ""] as const] : entries).map(
    ([name, value]) => ({ id: nextId++, name, value }),
  )

/** The draft: the type, and the input of each type. */
type Draft = {
  type: ValueType | null
  str: string
  num: string
  bool: boolean
  items: Item[]
  fields: Field[]
  json: boolean
  text: string
}

/** No type yet. A Boolean starts as true. */
const emptyDraft = (type: ValueType | null = null): Draft => ({
  type,
  str: "",
  num: "",
  bool: true,
  items: toItems([]),
  fields: toFields([]),
  json: false,
  text: "",
})

/** A value in the input of its type. */
function loaded(value: StoreJson): Draft {
  const type = typeOf(value)
  const draft = emptyDraft(type)
  if (typeof value === "string") draft.str = value
  else if (typeof value === "number") draft.num = String(value)
  else if (typeof value === "boolean") draft.bool = value
  else if (value !== null) {
    // The rows hold strings. Any other value opens as JSON.
    if (!holdsRows(value)) {
      draft.json = true
      draft.text = prettyJson(value)
    } else if (Array.isArray(value)) {
      draft.items = toItems(value as string[])
    } else {
      draft.fields = toFields(Object.entries(value) as [string, string][])
    }
  }
  return draft
}

const inputOf = (draft: Draft): DraftInput => ({
  ...draft,
  items: draft.items.map((item) => item.text),
})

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

const firstRow = "[data-slot=store-item] textarea, [data-field-name]"
const valueInput = `[data-slot=store-value], [data-slot=store-raw], ${firstRow}`

/** The place of the caret after a pick of a type. */
function focusFor(draft: Draft): string {
  if (draft.type === "boolean")
    return "[data-slot=store-bool] [aria-pressed=true]"
  if (draft.type === "null") return "[data-slot=store-change]"
  return valueInput
}

const linkButton =
  "cursor-pointer rounded-[3px] text-xs leading-4.5 text-muted-foreground underline decoration-muted-foreground/45 underline-offset-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50 disabled:hover:text-muted-foreground"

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
  /** Put the caret in an empty item at once: the key from a failed run. */
  focusEmpty: boolean
  existing: readonly string[]
  onClose: () => void
  onSaved: (key: string | null) => void
}) {
  const client = useQueryClient()
  const save = useSetStoreValue(agentId)
  const remove = useDeleteStoreValue(agentId)
  const [key, setKey] = React.useState(rowKey)
  const [draft, setDraft] = React.useState<Draft>(() => {
    // The key of a failed run holds a list, so it opens as an Array.
    if (isNew) return emptyDraft(focusEmpty ? "array" : null)
    const first = loaded(row?.raw as StoreJson)
    if (focusEmpty && first.type === "array" && !first.json) {
      const last = first.items.at(-1)
      if (last !== undefined && last.text !== "") {
        first.items = [...first.items, ...toItems([""])]
      }
    }
    return first
  })
  // The draft of each type that the user left. The same type again brings
  // it back.
  const [kept, setKept] = React.useState<Partial<Record<ValueType, Draft>>>({})
  // The messages show after the first try to save, then follow the typing.
  const [tried, setTried] = React.useState(false)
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
    focusEmpty && draft.type === "array" && !draft.json
      ? (draft.items.at(-1)?.id ?? null)
      : null,
  )
  const rootRef = React.useRef<HTMLDivElement>(null)
  const keyRef = React.useRef<HTMLInputElement>(null)
  // The element to focus after the next render, as a selector.
  const focusNext = React.useRef<string | null>(null)

  React.useEffect(() => {
    if (isNew && !focusEmpty) keyRef.current?.focus()
  }, [isNew, focusEmpty])

  /** Puts the caret at the end of the first element that fits a selector. */
  function focusOn(selector: string) {
    const node = rootRef.current?.querySelector<HTMLElement>(selector)
    if (node === null || node === undefined) return
    node.focus()
    if (
      node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement && node.type === "text")
    ) {
      const end = node.value.length
      node.setSelectionRange(end, end)
    }
  }

  React.useEffect(() => {
    if (focusNext.current === null) return
    const selector = focusNext.current
    focusNext.current = null
    focusOn(selector)
  })

  const pending = save.isPending || remove.isPending
  const result = draftValue(inputOf(draft))
  const value = result.ok ? result.value : undefined
  const size = value === undefined ? null : sizeLine(value)
  const texts = draft.items.map((item) => item.text)
  const rows = draft.type === "array" && !draft.json
  const itemIssues = rows
    ? draft.items.map((item) => itemIssue(item.text, texts))
    : []
  const keyProblem = isNew ? keyIssue(key, existing) : null
  const unchanged =
    !isNew &&
    base.updatedAt !== null &&
    value !== undefined &&
    JSON.stringify(value) === JSON.stringify(base.raw)
  const valid =
    value !== undefined &&
    size?.error !== true &&
    itemIssues.every((issue) => issue === null) &&
    keyProblem === null
  const meta: Meta | null = result.ok
    ? size
    : tried
      ? { text: result.issue, error: true }
      : null
  const showKeyProblem = tried && keyProblem !== null
  // The JSON input of an array or an object, back to rows.
  const parsed: ParsedDraft | null = draft.json ? parseDraft(draft.text) : null
  const rowsValue =
    parsed?.ok === true && typeOf(parsed.value) === draft.type
      ? parsed.value
      : undefined
  const canRows = rowsValue !== undefined && holdsRows(rowsValue)

  function update(next: Partial<Draft>) {
    setDraft((old) => ({ ...old, ...next }))
    setFailure(null)
  }

  function pick(type: ValueType) {
    const next = kept[type] ?? emptyDraft(type)
    setDraft(next)
    setFailure(null)
    if (type === "array" && !next.json) {
      setFocusItem(next.items[0]?.id ?? null)
    } else {
      focusNext.current = focusFor(next)
    }
  }

  /** Back to the six types. The value of the type stays in memory. */
  function toTypes() {
    const old = draft.type
    if (old === null) return
    setKept((all) => ({ ...all, [old]: draft }))
    setDraft(emptyDraft())
    setFailure(null)
    focusNext.current = `[data-type="${old}"]`
  }

  function toJson() {
    // Rows with a problem keep their named values in the JSON.
    const shown =
      value ??
      (draft.type === "array"
        ? listValue(texts)
        : Object.fromEntries(
            draft.fields
              .filter((field) => field.name !== "")
              .map((field) => [field.name, field.value]),
          ))
    update({ json: true, text: prettyJson(shown) })
    focusNext.current = "[data-slot=store-raw]"
  }

  function toRows() {
    if (!canRows || rowsValue === undefined) return
    const next = loaded(rowsValue)
    setDraft(next)
    setFailure(null)
    if (next.type === "array") setFocusItem(next.items[0]?.id ?? null)
    else focusNext.current = firstRow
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
    if (pending || unchanged) return
    if (!valid || value === undefined) {
      // Show the messages, and put the caret in the first field with a
      // problem.
      setTried(true)
      const badItem = itemIssues.findIndex((issue) => issue !== null)
      if (keyProblem !== null) keyRef.current?.focus()
      else if (draft.type === null) focusOn("[data-type]")
      else if (badItem >= 0) {
        focusOn(`[data-slot=store-item]:nth-child(${badItem + 1}) textarea`)
      } else focusOn(focusFor(draft))
      return
    }
    const target = isNew ? key : rowKey
    setFailure(null)
    save.mutate(
      { key: target, value, expectedUpdatedAt: base.updatedAt },
      {
        onSuccess: () => onSaved(target),
        onError: (error) => onError("save", error),
      },
    )
  }

  function confirmDelete() {
    if (base.updatedAt === null) return
    remove.mutate(
      { key: rowKey, expectedUpdatedAt: base.updatedAt },
      {
        onSuccess: () => onSaved(null),
        onError: (error) => onError("delete", error),
      },
    )
  }

  function loadNew() {
    if (stale === null) return
    const fresh = stale.current
    setDraft(fresh === null ? emptyDraft() : loaded(fresh.raw as StoreJson))
    setKept({})
    setTried(false)
    setStale(null)
  }

  const metaId = `${id}-meta`
  const described = meta !== null ? metaId : undefined
  const invalid = meta?.error === true || undefined

  /** The way back to the six types. Low in the line under rows. */
  const change = (low = false) => (
    <Button
      size="icon"
      variant="ghost"
      data-slot="store-change"
      aria-label="Change type"
      title="Change type"
      disabled={pending}
      className={cn("flex-none text-muted-foreground", low && "h-6")}
      onClick={toTypes}
    >
      <RotateCcwIcon className="size-3.5" aria-hidden />
    </Button>
  )

  // Escape in an empty String or Number input goes back to the types.
  const escapeToTypes = (
    event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Escape" && event.currentTarget.value === "") {
      event.preventDefault()
      toTypes()
    }
  }

  function valueInputs() {
    switch (draft.type) {
      case null:
        return (
          <div
            role="group"
            aria-label="Type of the value"
            data-slot="store-types"
            // A phone keeps the six on one row, in equal columns.
            className="grid grid-cols-6 gap-1 sm:flex sm:flex-wrap sm:gap-1.5"
          >
            {valueTypes.map(({ type, name }) => (
              <Button
                key={type}
                variant="outline"
                data-type={type}
                disabled={pending}
                className="rounded-[10px] px-0 text-xs sm:px-2.5"
                onClick={() => pick(type)}
              >
                {name}
              </Button>
            ))}
          </div>
        )
      case "string":
        return (
          <OneRow change={change()}>
            <textarea
              data-slot="store-value"
              rows={1}
              value={draft.str}
              disabled={pending}
              spellCheck={false}
              autoComplete="off"
              aria-label="Value"
              aria-invalid={invalid}
              aria-describedby={described}
              placeholder="Text"
              onChange={(event) => update({ str: event.target.value })}
              onKeyDown={escapeToTypes}
              className={cn(
                field,
                "block field-sizing-content max-h-60 min-h-8 resize-none px-2.5 py-1 break-all sm:py-1.25",
              )}
            />
          </OneRow>
        )
      case "number":
        return (
          <OneRow change={change()}>
            <input
              data-slot="store-value"
              inputMode="decimal"
              value={draft.num}
              disabled={pending}
              spellCheck={false}
              autoComplete="off"
              aria-label="Value"
              aria-invalid={invalid}
              aria-describedby={described}
              placeholder="0"
              onChange={(event) => update({ num: event.target.value })}
              onKeyDown={escapeToTypes}
              className={cn(
                field,
                "block min-h-8 max-w-55 px-2.5 py-1 sm:py-1.25",
              )}
            />
          </OneRow>
        )
      case "boolean":
        return (
          <OneRow change={change()}>
            <BoolSwitch
              value={draft.bool}
              disabled={pending}
              onChange={(bool) => update({ bool })}
            />
          </OneRow>
        )
      case "null":
        return (
          <OneRow change={change()}>
            <p className="text-xs leading-8 text-muted-foreground">
              Saves{" "}
              <code className="font-mono text-[11.5px] text-foreground">
                null
              </code>
              .
            </p>
          </OneRow>
        )
    }
    if (draft.json) {
      return (
        <>
          <RawEditor
            text={draft.text}
            parsed={parsed ?? { ok: true, value: null }}
            showMark={tried}
            disabled={pending}
            metaId={described}
            invalid={invalid === true}
            placeholder={draft.type === "array" ? "[]" : "{}"}
            onChange={(text) => update({ text })}
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button
              type="button"
              className={linkButton}
              disabled={pending || !canRows}
              onClick={toRows}
            >
              Edit as rows
            </button>
            {rowsValue !== undefined && !canRows && (
              <span className="text-xs leading-4.5 text-muted-foreground">
                Rows hold strings only. This {draft.type} has another type of
                value.
              </span>
            )}
            <span className="flex-1" />
            {change(true)}
          </div>
        </>
      )
    }
    const under = (
      <>
        <button
          type="button"
          className={linkButton}
          disabled={pending}
          onClick={toJson}
        >
          Edit as JSON
        </button>
        <span className="flex-1" />
        {change(true)}
      </>
    )
    if (draft.type === "array") {
      return (
        <>
          <ListEditor
            items={draft.items}
            issues={tried ? itemIssues : []}
            disabled={pending}
            focusItem={focusItem}
            onFocused={() => setFocusItem(null)}
            metaId={described}
            onChange={(items) => update({ items })}
          />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-5.5">
            <Button
              size="xs"
              variant="outline"
              disabled={pending}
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
            {under}
          </div>
        </>
      )
    }
    return (
      <>
        <FieldsEditor
          fields={draft.fields}
          disabled={pending}
          invalid={invalid === true}
          metaId={described}
          onChange={(fields, focus) => {
            update({ fields })
            if (focus !== undefined) {
              focusNext.current = `[data-field-name="${focus}"]`
            }
          }}
        />
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={pending}
            onClick={() => {
              update({ fields: [...draft.fields, ...toFields([])] })
              focusNext.current = `[data-field-name="${draft.fields.length}"]`
            }}
          >
            <PlusIcon aria-hidden />
            Add field
          </Button>
          {under}
        </div>
      </>
    )
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- a key shortcut for the fields inside
    <div
      ref={rootRef}
      id={id}
      data-slot="store-editor"
      className={cn(
        "border-t bg-subtle px-3.5 pt-2.5 pb-3",
        joined && "border-t-0",
      )}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          // The delete dialog takes its own answer, not a save.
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
      {/* The columns of the row: the key on the left, the value under the
          value and the time. A phone puts the value under the key. */}
      <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_14px] sm:gap-x-4">
        <div
          className={cn(
            "grid min-h-8 min-w-0 content-center justify-items-start gap-1",
            !isNew && "max-sm:order-last",
          )}
        >
          {isNew ? (
            <>
              <input
                ref={keyRef}
                data-slot="store-key"
                value={key}
                disabled={pending}
                spellCheck={false}
                autoComplete="off"
                aria-label="Key"
                placeholder="new_key"
                aria-invalid={showKeyProblem || undefined}
                aria-describedby={showKeyProblem ? `${id}-key-msg` : undefined}
                onChange={(event) => {
                  setKey(event.target.value)
                  setFailure(null)
                }}
                className={cn(field, "min-h-8 max-w-80 px-2.5 py-1 sm:py-1.25")}
              />
              {showKeyProblem && (
                <p
                  id={`${id}-key-msg`}
                  className="text-xs leading-4.5 text-destructive"
                >
                  {keyProblem}
                </p>
              )}
            </>
          ) : (
            base.updatedAt !== null && (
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
            )
          )}
        </div>
        <div className="min-w-0 sm:col-span-3">
          {valueInputs()}
          {meta !== null && (
            <p
              id={metaId}
              data-slot="store-meta"
              className={cn(
                "mt-1.5 text-xs leading-4.5 text-muted-foreground num",
                meta.error && "text-destructive",
              )}
            >
              {meta.text}
            </p>
          )}
          {failure !== null && (
            <p
              role="alert"
              data-slot="store-error"
              className="mt-1.5 text-xs leading-4.5 text-destructive"
            >
              {failure}
            </p>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5 border-t pt-2.5">
        <Button size="sm" variant="ghost" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={unchanged || pending}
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
      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (!pending) setConfirming(next)
        }}
      >
        <AlertDialogContent data-slot="store-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete <span className="font-mono text-sm">{rowKey}</span>?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The value is lost. The agent cannot read it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              aria-busy={remove.isPending || undefined}
              onClick={confirmDelete}
            >
              {remove.isPending && <Spinner className="size-3.5" />}
              Delete key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** The input of a one-row type, with the way back to the types at its end. */
function OneRow({
  change,
  children,
}: {
  change: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      {change}
    </div>
  )
}

/** The true / false control of a Boolean. */
function BoolSwitch({
  value,
  disabled,
  onChange,
}: {
  value: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  const item =
    "inline-flex h-7 cursor-pointer items-center rounded-md px-3.5 font-mono text-xs font-medium text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50 data-disabled:cursor-default data-disabled:opacity-50 data-pressed:bg-background data-pressed:text-foreground data-pressed:shadow-sm/5 dark:data-pressed:bg-input"
  return (
    <ToggleGroup
      value={[String(value)]}
      // A click on the pressed one gives no value. Keep it then.
      onValueChange={(next) => {
        const picked = next[0]
        if (picked === "true" || picked === "false") onChange(picked === "true")
      }}
      aria-label="Value"
      data-slot="store-bool"
      className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5"
    >
      <Toggle value="true" disabled={disabled} className={item}>
        true
      </Toggle>
      <Toggle value="false" disabled={disabled} className={item}>
        false
      </Toggle>
    </ToggleGroup>
  )
}

/* ------------------------------------------------------------------
   An object of strings: a name and a value for each field.
------------------------------------------------------------------ */

function FieldsEditor({
  fields,
  disabled,
  invalid,
  metaId,
  onChange,
}: {
  fields: Field[]
  disabled: boolean
  invalid: boolean
  metaId: string | undefined
  /** The new fields, and the index of the field to focus. */
  onChange: (fields: Field[], focus?: number) => void
}) {
  const set = (id: number, next: Partial<Field>) =>
    onChange(fields.map((old) => (old.id === id ? { ...old, ...next } : old)))
  return (
    <ol aria-label="Value" data-slot="store-fields" className="grid gap-1.5">
      {fields.map((f, index) => {
        // A name problem marks the field with no name, or a name used twice.
        const bad =
          invalid &&
          ((f.name === "" && f.value !== "") ||
            (f.name !== "" &&
              fields.some((o) => o.id !== f.id && o.name === f.name)))
        return (
          <li key={f.id} className="flex items-start gap-1">
            <input
              data-field-name={index}
              value={f.name}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
              aria-label={`Name of field ${index + 1}`}
              aria-invalid={bad || undefined}
              aria-describedby={metaId}
              placeholder="name"
              onChange={(event) => set(f.id, { name: event.target.value })}
              className={cn(
                field,
                "min-h-8 max-w-55 flex-none basis-[34%] px-2.5 py-1 sm:py-1.25",
              )}
            />
            <textarea
              rows={1}
              value={f.value}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
              aria-label={`Value of field ${index + 1}`}
              aria-describedby={metaId}
              placeholder="value"
              onChange={(event) => set(f.id, { value: event.target.value })}
              className={cn(
                field,
                "field-sizing-content max-h-60 min-h-8 resize-none px-2.5 py-1 break-all sm:py-1.25",
              )}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Remove field ${index + 1}`}
              title="Remove this field"
              disabled={disabled}
              className="flex-none text-muted-foreground"
              onClick={() => {
                const rest = fields.filter((old) => old.id !== f.id)
                const next = rest.length === 0 ? toFields([]) : rest
                onChange(next, Math.min(index, next.length - 1))
              }}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </li>
        )
      })}
    </ol>
  )
}

/* ------------------------------------------------------------------
   An array of strings: one input per item.
------------------------------------------------------------------ */

function ListEditor({
  items,
  issues,
  disabled,
  focusItem,
  onFocused,
  metaId,
  onChange,
}: {
  items: Item[]
  issues: (string | null)[]
  disabled: boolean
  focusItem: number | null
  onFocused: () => void
  metaId: string | undefined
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
    }),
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
  }, [focusItem, onFocused, inputs])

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
        <ol aria-label="Value" data-slot="store-items" className="grid gap-1.5">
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
                      old.id === item.id ? { ...old, text: one } : old,
                    ),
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
  metaId: string | undefined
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
          aria-describedby={
            [issue !== null ? issueId : null, metaId ?? null]
              .filter((part) => part !== null)
              .join(" ") || undefined
          }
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
            isDragging && "bg-background shadow-md dark:bg-card",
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
    ),
  )
}

/* ------------------------------------------------------------------
   Any other value: the JSON text. A mark under the text shows the place of
   a parse error.
------------------------------------------------------------------ */

function RawEditor({
  text,
  parsed,
  showMark,
  disabled,
  metaId,
  invalid,
  placeholder,
  onChange,
}: {
  text: string
  parsed: ParsedDraft
  /** The mark shows after the first try to save. */
  showMark: boolean
  disabled: boolean
  metaId: string | undefined
  /** A parse error or a value over the size limit. */
  invalid: boolean
  placeholder: string
  onChange: (text: string) => void
}) {
  const backdrop = React.useRef<HTMLDivElement>(null)
  const box =
    "col-start-1 row-start-1 max-h-[168px] min-h-[76px] placeholder:text-muted-foreground w-full rounded-[10px] border px-2.5 py-2 font-mono text-[13px] leading-[18px] break-all whitespace-pre-wrap sm:text-xs"
  // The mark covers one character, where the parser stopped.
  const mark =
    parsed.ok || !showMark
      ? null
      : { from: parsed.offset, to: parsed.offset + 1 }
  return (
    <div className="grid">
      <div
        ref={backdrop}
        aria-hidden
        className={cn(
          box,
          "overflow-hidden border-transparent text-transparent dark:bg-input/30",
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
        aria-label="Value as JSON"
        aria-describedby={metaId}
        aria-invalid={invalid || undefined}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (backdrop.current !== null) {
            backdrop.current.scrollTop = event.currentTarget.scrollTop
          }
        }}
        className={cn(
          box,
          "field-sizing-content resize-none overflow-auto border-input bg-transparent text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20",
        )}
      />
    </div>
  )
}
