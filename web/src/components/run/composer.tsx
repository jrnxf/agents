// The chat composer of a run (interactive session spec 5.3 to 5.6). One
// field for every message to the agent: a steer while the run works, a note
// while it waits for an answer, and a follow-up after it ended. It uploads
// files before the send, mounts the skill menu and the model menu, and shows
// the queue of messages that the agent did not read yet.
import { SquareSlashIcon, XIcon } from "lucide-react"
import * as React from "react"

import { useRunControls } from "./controls"
import { ModelMenu } from "./model-menu"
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
import {
  useCancelRun,
  useRemoveSteer,
  useSendNow,
  useSteerRun,
  useSuspenseAgent,
  type SentMessage,
} from "@/api/queries"
import { defaultPick, type RunPick } from "@/api/run-pick"
import {
  PromptInputActionMenuItem,
  PromptInputAttachment,
  PromptInputButton,
} from "@/components/ai/prompt-input"
import { ComposerShell } from "@/components/chat/composer"
import {
  ComposerQueue,
  queueShows,
  type QueueEntry,
  type QueueOutgoing,
} from "@/components/chat/composer-queue"
import { SkillChip } from "@/components/chat/skill-chip"
import { InputGroupButton } from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

import type { RunView as RunStream, RunSteer } from "@jrnxf/agents/chat/client"
import type {
  ApiAttachment,
  ApiRun,
  ApiSkill,
  SteerRunRequest,
} from "@platform/http/api-types"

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
  const cancel = useCancelRun(run.id)
  const steer = useSteerRun(run.id)
  const remove = useRemoveSteer(run.id)
  const sendNow = useSendNow(run.id)
  const controls = useRunControls()
  const { draft: text, setDraft: setText } = controls
  const field = React.useRef<HTMLTextAreaElement>(null)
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
  // Null keeps the model and the effort of the run (spec 5.6).
  const [pick, setPick] = React.useState<RunPick | null>(null)

  // The previews of the files live as long as the composer: a sent message
  // shows its images from them until the service has it. An upload stops
  // when the composer goes (a follow-up opens the new run).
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
  const queue = React.useMemo(() => steerQueue(view.steers), [view.steers])
  const uploading = uploads.some((u) => u.attachment === null)
  const ids = uploads.flatMap((u) => (u.attachment ? [u.attachment.id] : []))
  const empty = text.trim() === "" && skill === null && uploads.length === 0
  // A sent follow-up keeps the spinner until the page swaps to the new run.
  const pending = live ? steer.isPending : controls.followingUp
  // A message that did not go waits for a retry or an edit, so a new one
  // does not take its place.
  const failed = live ? steer.isError : controls.outgoing?.error != null
  // The steer on its way shows in the queue at once, until the stream
  // brings it. The ids from before the send tell the new one apart, as the
  // stream can bring it before the answer of the send.
  const [known, setKnown] = React.useState<ReadonlySet<string>>(new Set())
  const steerEdit = React.useRef<() => void>(() => undefined)
  const outgoing = live ? outgoingSteer(steer, view, known) : null
  // Once the stream brings the steer, it is done: the row goes, and so do
  // its image previews. The stream can drop it later (a note goes with the
  // answer), so the steer must not wait in the queue again.
  const steerLanded = steer.isSuccess && outgoing === null
  const { reset: resetSteer, variables: steerSent } = steer
  React.useEffect(() => {
    if (!steerLanded) return
    for (const file of steerSent?.files ?? []) {
      if (file.preview === undefined) continue
      URL.revokeObjectURL(file.preview)
      previews.current.delete(file.preview)
    }
    resetSteer()
  }, [steerLanded, steerSent, resetSteer])
  // A steer that fails after the run ended has no queue to wait in, so it
  // goes back to the field, with the reason.
  const steerOrphan = !live && steer.isError ? steer.error.message : null
  React.useEffect(() => {
    if (steerOrphan === null) return
    steerEdit.current()
    // oxlint-disable-next-line react/set-state-in-effect -- the end of the run comes from the stream, and the failed steer moves to the field once
    setRefusal(steerOrphan)
    resetSteer()
  }, [steerOrphan, resetSteer])
  const outgoingKind =
    outgoing === null
      ? null
      : (steer.data?.kind ?? (mode === "note" ? "note" : "steer"))
  // The queue controls show only on a live run, so their errors go with it.
  // A failed follow-up shows its error at its message.
  const error = live
    ? (steer.error ?? remove.error ?? sendNow.error ?? null)
    : null

  function submit() {
    // The field clears at once, and the message shows where it lands: the
    // queue for a steer or a note, the transcript for a follow-up. A failed
    // send keeps the message there, with a retry and an edit.
    const sentText = text
    const sentSkill = skill
    const sent = uploads
    const sentKeys = new Set(sent.map((u) => u.key))
    const message = {
      request: {
        text: messageText(skill, text),
        ...(ids.length > 0 ? { attachments: ids } : {}),
      },
      skill,
      files: sent.flatMap((u) =>
        u.attachment === null
          ? []
          : [
              {
                id: u.attachment.id,
                name: u.name,
                kind: u.kind,
                bytes: u.bytes,
                ...(u.url === null ? {} : { preview: u.url }),
              },
            ],
      ),
    }
    setText("")
    setSkill(null)
    setMenu(null)
    setRefusal(null)
    changeUploads((all) => all.filter((u) => !sentKeys.has(u.key)))
    const edit = () => {
      // What the owner typed since stays, after the message.
      const now = latestText.current
      setText(now.trim() === "" ? sentText : `${sentText}\n\n${now}`)
      setSkill((now) => now ?? sentSkill)
      changeUploads((all) => [
        ...sent.filter((u) => !all.some((a) => a.key === u.key)),
        ...all,
      ])
      field.current?.focus()
    }
    if (live) {
      steerEdit.current = edit
      sendSteer(message)
      return
    }
    // The new run shows its images from the service, so they load now,
    // before the swap.
    for (const file of message.files) {
      if (file.kind === "image") {
        new Image().src = `/api/attachments/${encodeURIComponent(file.id)}`
      }
    }
    controls.followUp(
      {
        ...message,
        request: {
          ...message.request,
          ...(pick === null
            ? {}
            : {
                model: pick.model,
                ...(pick.effort === null ? {} : { effort: pick.effort }),
              }),
        },
      },
      edit,
    )
  }

  function sendSteer(message: SentMessage<SteerRunRequest>) {
    setKnown(
      new Set([
        ...view.steers.map((s) => s.id),
        ...view.notes.map((n) => n.id),
      ]),
    )
    steer.mutate(message)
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

  const queueOutgoing: QueueOutgoing | null =
    outgoing === null || outgoingKind === null
      ? null
      : {
          kind: outgoingKind,
          text: outgoing.message.request.text,
          files: outgoing.message.files,
          error: outgoing.error,
          onRetry: () => sendSteer(outgoing.message),
          onEdit: () => {
            steerEdit.current()
            steer.reset()
          },
        }

  return (
    <ComposerShell
      value={text}
      onChange={onTextChange}
      onSubmit={submit}
      placeholder={placeholder}
      label={label}
      empty={empty}
      send={{ pending, ready: !failed && !uploading }}
      {...(mode === "steer"
        ? {
            cancel: {
              run: () => cancel.mutate(),
              can: true,
              pending: cancel.isPending,
            },
          }
        : {})}
      files={{ add: addFiles }}
      textarea={{
        ref: field,
        "aria-autocomplete": "list",
        "aria-controls": menu !== null ? menuId : undefined,
        "aria-activedescendant": menu !== null ? activeOption : undefined,
        onKeyDown: (event) => {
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
        },
        onBlur: () => setMenu(null),
      }}
      above={
        <>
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
          {live &&
            (queueOutgoing !== null ||
              queueShows(queue.queued, queue.held, view.notes)) && (
              <ComposerQueue
                queued={queue.queued}
                label="queued for the next step"
                held={queue.held}
                notes={view.notes}
                outgoing={queueOutgoing}
                sendNow={{
                  run: (id) => sendNow.mutate(id),
                  pending: sendNow.isPending
                    ? (sendNow.variables ?? null)
                    : null,
                  can: mode === "steer",
                }}
                remove={{
                  run: (id) => remove.mutate(id),
                  pending: remove.isPending ? (remove.variables ?? null) : null,
                }}
              />
            )}
        </>
      }
      attachments={
        (uploads.length > 0 || skill !== null) && (
          <>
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
          </>
        )
      }
      menuItems={
        hasSkills && (
          <PromptInputActionMenuItem onClick={openSkills}>
            <SquareSlashIcon />
            Use a skill
            <Kbd className="ml-auto">/</Kbd>
          </PromptInputActionMenuItem>
        )
      }
      tools={
        hasSkills && (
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
        )
      }
      options={
        <React.Suspense
          fallback={<Skeleton className="mx-1 h-4 w-24 rounded-md" />}
        >
          <PickMenu run={run} pick={pick} onPick={setPick} next={live} />
        </React.Suspense>
      }
      error={refusal ?? error?.message}
    />
  )
}

/**
 * The steer or note on its way, or one that failed. It shows in the queue
 * until the stream brings it: by the id from the answer of the send, or
 * before that answer, as a message that was not there at the send. One send
 * goes at a time, so that message is this one. Null for none.
 */
function outgoingSteer(
  steer: ReturnType<typeof useSteerRun>,
  view: RunStream,
  known: ReadonlySet<string>,
): Outgoing | null {
  const message = steer.variables
  if (message === undefined || steer.isIdle) return null
  if (steer.isError) return { message, error: steer.error }
  const id = steer.data?.id
  const landed = [...view.steers, ...view.notes].some((s) =>
    id === undefined ? !known.has(s.id) : s.id === id,
  )
  return landed ? null : { message, error: null }
}

type Outgoing = {
  message: SentMessage<SteerRunRequest>
  /** Why the send failed. Null while it is on its way. */
  error: Error | null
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

/** A steer as a row of the queue over the composer. */
function queueEntry(s: RunSteer): QueueEntry {
  return {
    id: s.id,
    text: s.text,
    ...(s.attachments === undefined ? {} : { attachments: s.attachments }),
    ...(s.cut === undefined ? {} : { cut: true }),
  }
}

/**
 * The steers that the model did not read, for the queue over the composer:
 * the queued ones, and the ones that a Send now cut.
 */
function steerQueue(steers: readonly RunSteer[]): {
  queued: QueueEntry[]
  held: QueueEntry[]
} {
  return {
    queued: steers.filter((s) => s.status === "queued").map(queueEntry),
    held: steers.filter((s) => s.status === "held").map(queueEntry),
  }
}
