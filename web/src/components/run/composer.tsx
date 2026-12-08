import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMatchRoute, useNavigate } from "@tanstack/react-router"
import {
  CornerDownLeftIcon,
  PaperclipIcon,
  ScissorsIcon,
  SparklesIcon,
  SquareIcon,
  SquareSlashIcon,
  StickyNoteIcon,
  XIcon,
  ZapIcon,
  ArrowUpIcon,
} from "lucide-react"
// The chat composer of a run (interactive session spec 5.3 to 5.6). One
// field for every message to the agent: a steer while the run works, a note
// while it waits for an answer, and a follow-up after it ended. It uploads
// files before the send, mounts the skill menu and the model menu, and shows
// the queue of messages that the agent did not read yet.
import * as React from "react"

import { useRunControls } from "./controls"
import { ModelMenu } from "./model-menu"
import { SkillChip } from "./skill-chip"
import { SkillMenu, type SkillMenuHandle } from "./skill-menu"
import {
  UploadRefused,
  attachmentKind,
  limitProblem,
  prepareUpload,
  sizeLabel,
  uploadAttachment,
  type Sized,
} from "@/api/attachments"
import { ApiRequestError } from "@/api/client"
import {
  runQuery,
  useCancelRun,
  useFollowUp,
  useRemoveSteer,
  useSendNow,
  useSteerRun,
  useSuspenseAgent,
} from "@/api/queries"
import { defaultPick, type RunPick } from "@/api/run-pick"
import { useOptionalStartDialog } from "@/app/start-dialog-state"
import {
  PromptInput,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputAttachment,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai/prompt-input"
import {
  Queue,
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemContent,
  QueueItemFile,
  QueueItemIndicator,
  QueueList,
  QueueSection,
  QueueSectionContent,
  QueueSectionLabel,
  QueueSectionTrigger,
} from "@/components/ai/queue"
import { Button } from "@/components/ui/button"
import { InputGroupButton } from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import type { RunSteer, RunView as RunStream } from "@jrnxf/agents/chat/client"
import type { ApiAttachment, ApiRun, ApiSkill } from "@platform/http/api-types"

/**
 * What a message of the composer does. `steer`: the run works, and the
 * message waits until the model reads it. `note`: the run waits for an
 * answer, and the message goes with it. `follow-up`: the run ended, and the
 * message starts a new run in its session and a copy of its workspace.
 */
export type ComposerMode = "steer" | "note" | "follow-up"

/** One file of the message before the send. */
type Upload = {
  key: string
  name: string
  kind: "image" | "file"
  bytes: number
  /** A preview of an image, an object URL. */
  url: string | null
  /** From 0 to 1. */
  progress: number
  attachment: ApiAttachment | null
  abort: AbortController
}

// The text before the caret ends with a slash word: "/", "/rev".
const SLASH_WORD = /(?:^|\s)\/([\w:-]*)$/

/** The text that the send carries: the skill call first (spec 5.4). */
function messageText(skill: string | null, text: string): string {
  const body = text.trim()
  if (skill === null) return body
  return body === "" ? `/${skill}` : `/${skill} ${body}`
}

/**
 * The files that the chat holds, as far as this run shows them (spec 5.5).
 * A live run counts its queued steers and notes too, as they go with the
 * next step. An ended run counts only what the model read.
 */
function chatFiles(run: ApiRun, view: RunStream, live: boolean): Sized[] {
  const kept = view.steers.filter(
    (s) =>
      s.status === "read" ||
      (live && (s.status === "queued" || s.status === "held")),
  )
  return [
    ...run.attachments,
    ...kept.flatMap((s) => s.attachments ?? []),
    ...(live ? view.notes.flatMap((n) => n.attachments ?? []) : []),
  ]
}

export function Composer({
  run,
  mode,
  view,
}: {
  run: ApiRun
  mode: ComposerMode
  view: RunStream
}) {
  const navigate = useNavigate()
  const matchRoute = useMatchRoute()
  const client = useQueryClient()
  const startDialog = useOptionalStartDialog()
  const cancel = useCancelRun(run.id)
  const steer = useSteerRun(run.id)
  const remove = useRemoveSteer(run.id)
  const sendNow = useSendNow(run.id)
  const followUp = useFollowUp(run.id)
  const { draft: text, setDraft: setText } = useRunControls()
  const field = React.useRef<HTMLTextAreaElement>(null)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const skillMenu = React.useRef<SkillMenuHandle>(null)
  const menuId = React.useId()
  // A run with no workspace has no skills: its slash rule knows none, so
  // the composer offers no skill menu.
  const hasSkills = run.workspace !== null

  const [skill, setSkill] = React.useState<string | null>(null)
  // The slash word that the owner types, or null when the menu is closed.
  const [menu, setMenu] = React.useState<{ query: string } | null>(null)
  const [activeOption, setActiveOption] = React.useState<string>()
  const [uploads, setUploads] = React.useState<Upload[]>([])
  // The list as it is now. A paste or a drop that comes while another one
  // shrinks its images checks the limits against this, not a stale render.
  const current = React.useRef<Upload[]>([])
  const changeUploads = React.useCallback(
    (change: (all: Upload[]) => Upload[]) => {
      current.current = change(current.current)
      setUploads(current.current)
    },
    [],
  )
  // One batch of files at a time, in the order the owner added them.
  const adding = React.useRef<Promise<void>>(Promise.resolve())
  // The text as it is now, for a send that ends after the owner typed more.
  const latestText = React.useRef(text)
  React.useEffect(() => {
    latestText.current = text
  }, [text])
  const [refusal, setRefusal] = React.useState<string | null>(null)
  const [dragging, setDragging] = React.useState(false)
  // Null keeps the model and the effort of the run (spec 5.6).
  const [pick, setPick] = React.useState<RunPick | null>(null)

  // The previews of the files live as long as their chips, and an upload
  // stops when the composer goes (a follow-up opens the new run).
  const previews = React.useRef(new Set<string>())
  React.useEffect(() => {
    const urls = previews.current
    const list = current
    return () => {
      for (const u of list.current) u.abort.abort()
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])
  function dropPreview(url: string | null) {
    if (url === null) return
    URL.revokeObjectURL(url)
    previews.current.delete(url)
  }

  const live = mode !== "follow-up"
  const uploading = uploads.some((u) => u.attachment === null)
  const ids = uploads.flatMap((u) => (u.attachment ? [u.attachment.id] : []))
  const empty = text.trim() === "" && skill === null && uploads.length === 0
  // A sent steer clears the field, so the button stays Send until the steer
  // is in. A second tap must not cancel the run.
  const stop = mode === "steer" && empty && !steer.isPending
  // A sent follow-up keeps the spinner until the page swaps to the new run.
  // The swap needs the row of the thread to list the new run. When the row
  // loads again without it, the swap does not come, and the spinner stops.
  const [leaving, setLeaving] = React.useState<{
    runId: string
    at: number
  } | null>(null)
  const thread = useQuery({
    ...runQuery(run.chain),
    enabled: leaving !== null,
  })
  const swapping =
    leaving !== null &&
    (Math.max(thread.dataUpdatedAt, thread.errorUpdatedAt) <= leaving.at ||
      thread.data?.chain.some((r) => r.id === leaving.runId) === true)
  const pending = live ? steer.isPending : followUp.isPending || swapping
  const idle = stop ? cancel.isPending : pending || empty || uploading

  const queued = view.steers.filter((s) => s.status === "queued")
  const held = view.steers.filter((s) => s.status === "held")
  const notes = view.notes
  // The queue controls show only on a live run, so their errors go with it.
  const error = live
    ? (steer.error ?? remove.error ?? sendNow.error ?? null)
    : followUp.error
  const tooLarge =
    !live &&
    followUp.error instanceof ApiRequestError &&
    followUp.error.code === "too_large"

  function submit() {
    if (stop || idle) return
    const message = messageText(skill, text)
    // The field clears at once, so the send feels instant. A failed send
    // puts the message back, unless the owner typed a new one meanwhile.
    const sentText = text
    const sentSkill = skill
    const sent = uploads
    const sentKeys = new Set(sent.map((u) => u.key))
    setText("")
    setSkill(null)
    setMenu(null)
    setRefusal(null)
    changeUploads((all) => all.filter((u) => !sentKeys.has(u.key)))
    const done = () => {
      for (const u of sent) dropPreview(u.url)
    }
    const restore = () => {
      if (latestText.current.trim() === "") setText(sentText)
      setSkill((now) => now ?? sentSkill)
      changeUploads((all) => [
        ...sent.filter((u) => !all.some((a) => a.key === u.key)),
        ...all,
      ])
    }
    if (live) {
      steer.mutate(
        { text: message, ...(ids.length > 0 ? { attachments: ids } : {}) },
        { onSuccess: done, onError: restore },
      )
      return
    }
    followUp.mutate(
      {
        text: message,
        ...(ids.length > 0 ? { attachments: ids } : {}),
        ...(pick === null
          ? {}
          : {
              model: pick.model,
              ...(pick.effort === null ? {} : { effort: pick.effort }),
            }),
      },
      {
        onError: restore,
        onSuccess: ({ run: next }) => {
          done()
          setLeaving({ runId: next.id, at: Date.now() })
          // The page of a run follows its thread to the new run in place,
          // and then moves its link (RunLinkPage). A move now would wait
          // for the route loader, which shows the skeleton.
          if (matchRoute({ to: "/runs/$runId" }) !== false) {
            // The row of this run names the new tip, and the page follows
            // it. A row that fails to load or still names this run would
            // leave the page here, so the route moves instead.
            void client
              .fetchQuery({ ...runQuery(run.id), staleTime: 0 })
              .then((row) => row.tip ?? row.chain.at(-1)?.id)
              .catch(() => undefined)
              .then((tip) => {
                if (tip === next.id) return
                void navigate({
                  to: "/runs/$runId",
                  params: { runId: next.id },
                })
              })
            return
          }
          void navigate({
            to: "/threads/$threadId",
            params: { threadId: next.chain },
          })
        },
      },
    )
  }

  function addFiles(files: File[]) {
    if (files.length === 0) return
    adding.current = adding.current
      .then(() => addNow(files))
      .catch(() => setRefusal("The files could not be added."))
  }

  async function addNow(files: File[]) {
    setRefusal(null)
    const chat = chatFiles(run, view, live)
    for (const file of files) {
      // What the message holds so far, the files on their way too.
      const message: Sized[] = current.current.map((u) => ({
        kind: u.kind,
        bytes: u.bytes,
      }))
      if (run.workspace === null && attachmentKind(file.type) === "file") {
        // The service has no /work for such an agent (spec 5.5).
        setRefusal(
          `${file.name}: this agent has no workspace, so it takes images only.`,
        )
        continue
      }
      const early = limitProblem(message, chat, {
        kind: attachmentKind(file.type),
        bytes: 0,
      })
      if (early !== null) {
        setRefusal(early)
        return
      }
      let prepared: Awaited<ReturnType<typeof prepareUpload>>
      try {
        prepared = await prepareUpload(file)
      } catch (reason) {
        setRefusal(
          reason instanceof UploadRefused
            ? reason.message
            : `${file.name} could not be read.`,
        )
        continue
      }
      const sized = { kind: prepared.kind, bytes: prepared.blob.size }
      const problem = limitProblem(message, chat, sized)
      if (problem !== null) {
        setRefusal(problem)
        return
      }
      const url =
        prepared.kind === "image" ? URL.createObjectURL(prepared.blob) : null
      if (url !== null) previews.current.add(url)
      const upload: Upload = {
        key: crypto.randomUUID(),
        name: prepared.name,
        kind: prepared.kind,
        bytes: prepared.blob.size,
        url,
        progress: 0,
        attachment: null,
        abort: new AbortController(),
      }
      changeUploads((all) => [...all, upload])
      const patch = (change: Partial<Upload>) =>
        changeUploads((all) =>
          all.map((u) => (u.key === upload.key ? { ...u, ...change } : u)),
        )
      uploadAttachment(
        prepared.blob,
        prepared.name,
        (progress) => patch({ progress }),
        upload.abort.signal,
      ).then(
        (attachment) => patch({ attachment, progress: 1 }),
        (reason: unknown) => {
          if (upload.abort.signal.aborted) return
          dropPreview(url)
          changeUploads((all) => all.filter((u) => u.key !== upload.key))
          setRefusal(
            `${prepared.name}: ${reason instanceof Error ? reason.message : "the upload failed."}`,
          )
        },
      )
    }
  }

  function removeUpload(upload: Upload) {
    // An upload that no send names goes after 24 hours (spec 5.5).
    upload.abort.abort()
    dropPreview(upload.url)
    changeUploads((all) => all.filter((u) => u.key !== upload.key))
    field.current?.focus()
  }

  function onTextChange(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value
    setText(value)
    const before = value.slice(0, event.target.selectionStart)
    const match = SLASH_WORD.exec(before)
    setMenu(hasSkills && match ? { query: match[1] ?? "" } : null)
  }

  // The skill becomes a chip, and its slash word leaves the text.
  const choose = React.useCallback(
    (picked: ApiSkill) => {
      const node = field.current
      const caret = node?.selectionStart ?? text.length
      const before = text.slice(0, caret).replace(/(^|\s)\/[\w:-]*$/, "$1")
      const after = text.slice(caret)
      setText((before + after).replace(/^\s+/, ""))
      setSkill(picked.name)
      setMenu(null)
      node?.focus()
    },
    [setText, text],
  )
  const closeMenu = React.useCallback(() => setMenu(null), [])

  function openSkills() {
    const next = text === "" || /\s$/.test(text) ? `${text}/` : `${text} /`
    setText(next)
    setMenu({ query: "" })
    // The menu item closes its popup first, and the popup gives the focus
    // back to its trigger. The field takes it after that.
    requestAnimationFrame(() => {
      const node = field.current
      if (node === null) return
      node.focus()
      node.setSelectionRange(next.length, next.length)
    })
  }

  const placeholder =
    mode === "note"
      ? "Add a note. It goes with your answer."
      : mode === "steer"
        ? hasSkills
          ? "Steer the agent. Type / for a skill."
          : "Steer the agent."
        : run.workspace === null
          ? "Ask for more."
          : "Ask for more. It goes on in the same workspace."
  const label =
    mode === "note"
      ? "Note for your answer"
      : mode === "steer"
        ? "Steer the run"
        : "Message the agent"

  return (
    <div data-slot="composer" className="relative flex flex-col gap-1.5">
      <div className="relative">
        {menu !== null && (
          <SkillMenu
            ref={skillMenu}
            id={menuId}
            source={{ runId: run.id }}
            query={menu.query}
            onPick={choose}
            onClose={closeMenu}
            onActiveChange={setActiveOption}
          />
        )}
        {/* An ended run has nothing left to send now (spec 5.3). */}
        {live && (queued.length > 0 || held.length > 0 || notes.length > 0) && (
          <Queue
            data-slot="composer-queue"
            className="mx-3 -mb-5 rounded-t-2xl rounded-b-none border-foreground/10 bg-muted/50 px-1.5 pt-1 pb-6 shadow-none"
          >
            {queued.length > 0 && (
              <QueueSection>
                <QueueSectionTrigger>
                  <QueueSectionLabel
                    count={queued.length}
                    label="queued for the next step"
                    icon={<CornerDownLeftIcon className="size-3.5" />}
                  />
                </QueueSectionTrigger>
                <QueueSectionContent>
                  <QueueList>
                    {queued.map((item, i) => (
                      <QueuedSteer
                        key={item.id}
                        item={item}
                        // Send now sends the whole queue in its order, so
                        // only the first steer has the button (spec 5.3).
                        onSendNow={
                          i === 0 && mode === "steer"
                            ? () => sendNow.mutate(item.id)
                            : undefined
                        }
                        sending={
                          sendNow.isPending && sendNow.variables === item.id
                        }
                        removing={
                          remove.isPending && remove.variables === item.id
                        }
                        onRemove={() => remove.mutate(item.id)}
                      />
                    ))}
                  </QueueList>
                </QueueSectionContent>
              </QueueSection>
            )}
            {held.length > 0 && (
              <QueueSection>
                <QueueSectionTrigger>
                  <QueueSectionLabel
                    count={held.length}
                    label="cut by Send now"
                    icon={<ScissorsIcon className="size-3.5" />}
                  />
                </QueueSectionTrigger>
                <QueueSectionContent>
                  <QueueList>
                    {held.map((item) => (
                      <QueueItem key={item.id} data-slot="held-steer">
                        <QueueItemIndicator className="border-dashed" />
                        <QueueItemContent>
                          <SteerText item={item} />
                        </QueueItemContent>
                        <QueueItemActions>
                          <span className="text-xs text-muted-foreground max-sm:hidden">
                            Send again?
                          </span>
                          <Button
                            size="xs"
                            variant="outline"
                            aria-label="Send again"
                            title="Cut by Send now. Send it again."
                            aria-disabled={sendNow.isPending}
                            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
                            onClick={
                              sendNow.isPending
                                ? undefined
                                : () => sendNow.mutate(item.id)
                            }
                          >
                            {sendNow.isPending &&
                            sendNow.variables === item.id ? (
                              <Spinner className="size-3" />
                            ) : (
                              <CornerDownLeftIcon />
                            )}
                            Send again
                          </Button>
                        </QueueItemActions>
                      </QueueItem>
                    ))}
                  </QueueList>
                </QueueSectionContent>
              </QueueSection>
            )}
            {notes.length > 0 && (
              <QueueSection>
                <QueueSectionTrigger>
                  <QueueSectionLabel
                    count={notes.length}
                    label={
                      notes.length === 1
                        ? "note for your answer"
                        : "notes for your answer"
                    }
                    icon={<StickyNoteIcon className="size-3.5" />}
                  />
                </QueueSectionTrigger>
                <QueueSectionContent>
                  <QueueList>
                    {/* The service keeps a note until the answer, so it has
                        no remove control. */}
                    {notes.map((item) => (
                      <QueueItem key={item.id} data-slot="queued-note">
                        <QueueItemIndicator />
                        <QueueItemContent>
                          {item.text || (
                            <span className="text-muted-foreground">
                              Files only
                            </span>
                          )}
                        </QueueItemContent>
                        {item.attachments?.map((f) => (
                          <QueueItemFile key={f.id}>{f.name}</QueueItemFile>
                        ))}
                      </QueueItem>
                    ))}
                  </QueueList>
                </QueueSectionContent>
              </QueueSection>
            )}
          </Queue>
        )}
        <PromptInput
          onSubmit={submit}
          data-dragging={dragging || undefined}
          className="data-dragging:*:data-[slot=input-group]:border-foreground/30 data-dragging:*:data-[slot=input-group]:bg-muted/40"
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node)) {
              return
            }
            setDragging(false)
          }}
          onDrop={(event) => {
            if (event.dataTransfer.files.length === 0) return
            event.preventDefault()
            setDragging(false)
            addFiles(Array.from(event.dataTransfer.files))
          }}
        >
          {(uploads.length > 0 || skill !== null) && (
            <PromptInputHeader
              // One row that scrolls on a phone, so three files do not take
              // a third of the screen.
              className="*:shrink-0 max-sm:no-scrollbar max-sm:scroll-fade-x max-sm:flex-nowrap max-sm:overflow-x-auto"
            >
              {skill !== null && (
                <SkillChip
                  name={skill}
                  data-slot="composer-skill"
                  className="pr-1"
                >
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Remove the skill"
                    onClick={() => {
                      setSkill(null)
                      field.current?.focus()
                    }}
                    className="size-5 rounded-md"
                  >
                    <XIcon />
                  </InputGroupButton>
                </SkillChip>
              )}
              {uploads.map((u) => (
                <PromptInputAttachment
                  key={u.key}
                  name={u.name}
                  url={u.url}
                  progress={u.attachment === null ? u.progress : 1}
                  note={
                    <>
                      {sizeLabel(u.bytes)} ·{" "}
                      {u.kind === "image"
                        ? "as an image"
                        : "to /work/attachments"}
                    </>
                  }
                  onRemove={() => removeUpload(u)}
                />
              ))}
            </PromptInputHeader>
          )}
          <PromptInputTextarea
            ref={field}
            value={text}
            onChange={onTextChange}
            placeholder={placeholder}
            aria-label={label}
            aria-autocomplete="list"
            aria-controls={menu !== null ? menuId : undefined}
            aria-activedescendant={menu !== null ? activeOption : undefined}
            onPaste={(event) => {
              const pasted = Array.from(event.clipboardData.files)
              if (pasted.length === 0) return
              event.preventDefault()
              addFiles(pasted)
            }}
            onKeyDown={(event) => {
              if (menu !== null && skillMenu.current?.handleKey(event)) return
              if (
                event.key === "Backspace" &&
                skill !== null &&
                event.currentTarget.selectionStart === 0 &&
                event.currentTarget.selectionEnd === 0
              ) {
                event.preventDefault()
                setSkill(null)
              }
            }}
            onBlur={() => setMenu(null)}
          />
          <PromptInputFooter>
            <PromptInputTools>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  addFiles(Array.from(event.target.files ?? []))
                  event.target.value = ""
                }}
              />
              <PromptInputActionMenu>
                <PromptInputActionMenuTrigger aria-label="Add files and more" />
                <PromptInputActionMenuContent>
                  <PromptInputActionMenuItem
                    onClick={() => fileInput.current?.click()}
                  >
                    <PaperclipIcon />
                    Add files
                    <span className="ml-auto text-xs text-muted-foreground">
                      or drop, paste
                    </span>
                  </PromptInputActionMenuItem>
                  {hasSkills && (
                    <PromptInputActionMenuItem onClick={openSkills}>
                      <SparklesIcon />
                      Use a skill
                      <Kbd className="ml-auto">/</Kbd>
                    </PromptInputActionMenuItem>
                  )}
                </PromptInputActionMenuContent>
              </PromptInputActionMenu>
              {hasSkills && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PromptInputButton
                        aria-label="Skills"
                        // A press must not take the focus from the field.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={openSkills}
                      >
                        <SquareSlashIcon />
                      </PromptInputButton>
                    }
                  />
                  <TooltipContent>Use a skill</TooltipContent>
                </Tooltip>
              )}
            </PromptInputTools>
            <PromptInputTools>
              <React.Suspense
                fallback={<Skeleton className="mx-1 h-4 w-24 rounded-md" />}
              >
                <PickMenu run={run} pick={pick} onPick={setPick} next={live} />
              </React.Suspense>
              <InputGroupButton
                type={stop ? "button" : "submit"}
                size="icon-sm"
                variant="default"
                // Not `disabled`: Input Group fades as a whole around a
                // disabled control, and the field must stay clear to read.
                // aria-disabled keeps the button in the tab order, so a key
                // press on it must not send the form.
                aria-disabled={idle}
                onClick={
                  stop
                    ? idle
                      ? undefined
                      : () => cancel.mutate()
                    : idle
                      ? (event) => event.preventDefault()
                      : undefined
                }
                aria-label={stop ? "Cancel the run" : "Send"}
                title={stop ? "Cancel the run" : "Send"}
                className="size-8 rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-30"
              >
                {stop ? (
                  <SquareIcon className="size-3 fill-current" />
                ) : pending ? (
                  <Spinner className="size-4" />
                ) : (
                  <ArrowUpIcon className="size-4" />
                )}
              </InputGroupButton>
            </PromptInputTools>
          </PromptInputFooter>
        </PromptInput>
      </div>
      {(refusal !== null || error !== null) && (
        <p
          role="alert"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 text-xs text-destructive"
        >
          <span>{refusal ?? error?.message}</span>
          {refusal === null && tooLarge && startDialog !== null && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => startDialog.openFor(run.agentId)}
            >
              Start a new thread
            </Button>
          )}
        </p>
      )}
    </div>
  )
}

/** The text of a steer, or a quiet word for a steer of files only. */
function SteerText({ item }: { item: RunSteer }) {
  if (item.text !== "") return <>{item.text}</>
  return <span className="text-muted-foreground">Files only</span>
}

function QueuedSteer({
  item,
  onSendNow,
  sending,
  onRemove,
  removing,
}: {
  item: RunSteer
  /** Set for the first queued steer of a working run. */
  onSendNow: (() => void) | undefined
  sending: boolean
  onRemove: () => void
  removing: boolean
}) {
  // After the interrupt result, the steer waits for its turn. Its button
  // has nothing more to do.
  const sent = sending || item.cut !== undefined
  return (
    <QueueItem data-slot="queued-steer">
      <QueueItemIndicator />
      <QueueItemContent>
        <SteerText item={item} />
      </QueueItemContent>
      {item.attachments?.map((f) => (
        <QueueItemFile key={f.id}>{f.name}</QueueItemFile>
      ))}
      <QueueItemActions>
        {onSendNow !== undefined && (
          <Button
            size="xs"
            variant="outline"
            title="Stop the current step and send the queue now"
            aria-disabled={sent}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={sent ? undefined : onSendNow}
          >
            {sent ? <Spinner className="size-3" /> : <ZapIcon />}
            Send now
          </Button>
        )}
        <QueueItemAction
          aria-label="Remove the queued message"
          title="Remove the queued message"
          aria-disabled={removing}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-40"
          onClick={removing ? undefined : onRemove}
        >
          <XIcon />
        </QueueItemAction>
      </QueueItemActions>
    </QueueItem>
  )
}

/**
 * The model menu with the pick of the composer, or the model and effort of
 * the run until the owner picks. A run from before the model column has no
 * model: it shows the default of the agent.
 */
function PickMenu({
  run,
  pick,
  onPick,
  next,
}: {
  run: ApiRun
  pick: RunPick | null
  onPick: (pick: RunPick) => void
  next: boolean
}) {
  const { data: agent } = useSuspenseAgent(run.agentId)
  if (agent.kind !== "agent") return null
  const value: RunPick = pick ?? {
    model: run.model ?? defaultPick(agent).model,
    effort: run.effort,
  }
  return (
    <ModelMenu
      agentId={run.agentId}
      value={value}
      onChange={onPick}
      next={next}
      keeps={run.effort}
      className={cn("h-8 rounded-lg px-2 text-[0.8125rem] font-normal")}
    />
  )
}
