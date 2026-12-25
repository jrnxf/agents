import { useQueryClient } from "@tanstack/react-query"
// The composer of the new thread page: one box for the first message, with
// the agent, the repository, the model and the effort in its foot. Enter or
// Send starts the thread. A start with no repository opens the repository
// menu, and a pick there starts it.
import { useNavigate } from "@tanstack/react-router"
import * as React from "react"

import { sizeLabel } from "@/api/attachments"
import {
  type FootFaces,
  footFaces,
  type FootKey,
  footKey,
  openingAgent,
  repositoryMode,
  type StartAgent,
} from "@/api/new-thread-view"
import { runQuery, useModelPick, useStartRun } from "@/api/queries"
import { PromptInputAttachment } from "@/components/ai/prompt-input"
import { ComposerShell } from "@/components/chat/composer"
import {
  MENTION_WORD,
  MentionMenu,
  type MentionMenuHandle,
} from "@/components/new-thread/mention-menu"
import {
  AgentPicker,
  EffortPicker,
  ModelPicker,
  RepositoryPicker,
} from "@/components/new-thread/pickers"
import { depart } from "@/components/new-thread/send-motion"
import { useRepositoryPick } from "@/components/repository-field"
import { Button } from "@/components/ui/button"
import { useUploads } from "@/hooks/use-uploads"
import { recall, remember } from "@/lib/remember"
import {
  AUTO,
  openingEffort,
  openingModel,
  rememberStart,
  useWantedDefaults,
} from "@/lib/thread-defaults"

import type { Effort, StartRunRequest } from "@platform/http/api-types"

/** What the page asks of the composer: a chip that needs a repository. */
export type ComposerHandle = {
  /** Picks the agent and opens the repository menu, which then starts it. */
  askRepository: (agent: StartAgent) => void
  focus: () => void
}

/**
 * Where the browser keeps the box of the composer at rest from the last
 * visit: its width and height. The skeleton of the page takes that height,
 * so the page does not move when the composer replaces it. A long
 * repository name wraps the foot of the composer to a second row.
 */
export const COMPOSER_BOX = "new-thread-composer-box"
export type ComposerBox = { width: number; height: number }

/**
 * Remembers the box of the composer while it is at rest: the shape that the
 * next visit opens with, before the owner types or adds a file.
 */
function useRestingBox(
  field: React.RefObject<HTMLTextAreaElement | null>,
  resting: boolean,
) {
  React.useEffect(() => {
    const root = field.current?.closest<HTMLElement>("[data-slot=composer]")
    if (!resting || !root) return
    // A hidden composer has no width, and its box must not replace the last
    // good one.
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === 0) return
      remember(COMPOSER_BOX, {
        width: root.clientWidth,
        height: root.offsetHeight,
      } satisfies ComposerBox)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [field, resting])
}

/**
 * Where the browser keeps the faces of the foot at rest from the last
 * visit: what each picker showed. The skeleton draws them before the agents
 * come, so the pickers do not move when the composer replaces it.
 */
export const COMPOSER_FOOT = "new-thread-composer-foot"

/**
 * Remembers the faces of the foot while the composer is at rest, with the
 * key they hold under. Only a value that differs from the one this tab last
 * wrote or read is written.
 */
function useRestingFaces(
  kept: { key: FootKey; faces: FootFaces } | null,
  resting: boolean,
) {
  const written = React.useRef<string>(undefined)
  const text = kept === null ? null : JSON.stringify(kept)
  React.useEffect(() => {
    if (!resting || text === null) return
    written.current ??= JSON.stringify(recall(COMPOSER_FOOT))
    if (written.current === text) return
    written.current = text
    remember(COMPOSER_FOOT, JSON.parse(text))
  }, [resting, text])
}

/**
 * Holds the composer at the height of the last visit while `held`: the
 * repository list is late, so the foot does not yet show the repository
 * that sets the shape. The skeleton had that height, so the swap and the
 * late list do not move the page. A new width holds nothing.
 */
function useHeldBox(
  field: React.RefObject<HTMLTextAreaElement | null>,
  held: boolean,
) {
  React.useLayoutEffect(() => {
    const root = field.current?.closest<HTMLElement>("[data-slot=composer]")
    const box = recall<ComposerBox>(COMPOSER_BOX)
    if (!held || !root || box === null || box.width !== root.clientWidth) {
      return
    }
    root.style.minHeight = `${box.height}px`
    return () => {
      root.style.minHeight = ""
    }
  }, [field, held])
}

/**
 * Puts focus on the field when a read again gives the list. The error line
 * leaves with its Try again control, so focus that was on it falls to the
 * body. Focus that the owner moved elsewhere during the read stays there.
 */
function useFocusAfterList(
  field: React.RefObject<HTMLTextAreaElement | null>,
  failed: boolean,
  listed: boolean,
) {
  const wasFailed = React.useRef(false)
  React.useEffect(() => {
    if (failed) {
      wasFailed.current = true
      return
    }
    if (!wasFailed.current) return
    wasFailed.current = false
    const active = document.activeElement
    if (listed && (active === null || active === document.body)) {
      field.current?.focus({ preventScroll: true })
    }
  }, [field, failed, listed])
}

/** The value, once it has not changed for `ms`. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = React.useState(value)
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

export function NewThreadComposer({
  ref,
  agents,
  agent: wantedAgent,
  root,
}: {
  ref: React.Ref<ComposerHandle>
  /** The agents that take a text. */
  agents: readonly StartAgent[]
  /** The agent of the URL, when it takes a text. */
  agent: string | undefined
  /** The root of the page, for the snapshot of the send motion. */
  root: React.RefObject<HTMLElement | null>
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const wanted = useWantedDefaults()
  const field = React.useRef<HTMLTextAreaElement>(null)

  // The agent of the box: the one of the URL, else the default of Settings,
  // else the first. A chip can put an agent here that takes no text.
  const [picked, setPicked] = React.useState<StartAgent | null>(null)
  const agent = picked ?? openingAgent(agents, wantedAgent, wanted.agent)

  const [text, setText] = React.useState("")
  // The model and the effort that the owner picked in this box, for the
  // agent they were picked for. Else the defaults.
  const [choice, setChoice] = React.useState<{
    agent: string
    model?: string
    effort?: Effort
  } | null>(null)
  const [refusal, setRefusal] = React.useState<string | null>(null)
  const [repoOpen, setRepoOpen] = React.useState(false)
  const [repoPicked, setRepoPicked] = React.useState(false)
  // The header of the repository menu when a start opened it.
  const [asked, setAsked] = React.useState<string | null>(null)
  const [mention, setMention] = React.useState<{ query: string } | null>(null)
  const [activeOption, setActiveOption] = React.useState<string>()
  const mentionMenu = React.useRef<MentionMenuHandle>(null)
  const menuId = React.useId()

  const start = useStartRun()
  // The run started, and the page opens it. A second send must wait.
  const [leaving, setLeaving] = React.useState(false)
  const pending = start.isPending || leaving
  const mode =
    agent === undefined ? ({ kind: "none" } as const) : repositoryMode(agent)
  const repositoryPick = useRepositoryPick(
    mode.kind === "pick" ? agent?.id : undefined,
  )
  const repository =
    mode.kind === "pick"
      ? repositoryPick.value
      : mode.kind === "fixed"
        ? mode.name
        : null
  const files = useUploads({
    chatFiles: () => [],
    imagesOnly: agent?.workspace === null,
    onRefusal: setRefusal,
  })

  const own = choice !== null && choice.agent === agent?.id ? choice : null
  const model =
    agent === undefined
      ? AUTO
      : (own?.model ?? openingModel(agent, wanted.model))
  const effort =
    agent === undefined
      ? null
      : (own?.effort ?? openingEffort(agent, wanted.effort))
  const auto = model === AUTO

  // The router picks the model when the owner stops typing for 1s (model
  // pick spec 6).
  const trimmed = text.trim()
  const settled = useSettled(trimmed, 1000)
  const routed = useModelPick(
    auto && agent !== undefined && settled !== ""
      ? { agentId: agent.id, input: settled, repository }
      : null,
  )
  const routerPick = routed.data ?? null
  const current =
    routerPick !== null && !routed.isFetching && settled === trimmed

  const manual = agent?.triggers.find((t) => t.kind === "manual")
  const required = manual?.kind === "manual" && manual.input?.required === true
  const takesText = manual?.kind === "manual" && manual.input !== null

  // The agent, model and repository of the next visit are not the ones
  // picked here by hand, and an error line or a file adds rows. In pick mode
  // the repository sets the shape, so the box waits for it. A list that
  // failed every read shows its error line, so it saves no box: the next
  // skeleton keeps the last good one. The hold ends at the first failure, so
  // a list that fails shows the short composer at once. (A query that is off
  // stays pending, so only pick mode counts.)
  const pickMode = mode.kind === "pick"
  // With no list, the picker has nothing to show, so the error line says so.
  // A read again resets the query to pending while it has no data, so the
  // line keys on a past error and stays until a list comes.
  const listFailed =
    pickMode &&
    repositoryPick.list.data === undefined &&
    repositoryPick.list.errorUpdateCount > 0
  const listLate =
    pickMode &&
    repositoryPick.pending &&
    repositoryPick.list.failureCount === 0 &&
    !listFailed
  const listPending = pickMode && repositoryPick.pending
  const resting =
    picked === null &&
    choice === null &&
    !repoPicked &&
    !listPending &&
    !listFailed &&
    text === "" &&
    files.uploads.length === 0 &&
    refusal === null &&
    !start.isError
  useRestingBox(field, resting)
  useRestingFaces(
    agent === undefined
      ? null
      : {
          key: footKey(wantedAgent, wanted),
          faces: footFaces(agent, wanted, repository),
        },
    resting,
  )
  useHeldBox(field, listLate)
  useFocusAfterList(field, listFailed, repositoryPick.list.data !== undefined)

  React.useImperativeHandle(
    ref,
    () => ({
      askRepository(next) {
        setPicked(next)
        setAsked(`Pick a repository to run ${next.id}`)
        setRepoOpen(true)
      },
      focus() {
        field.current?.focus({ preventScroll: true })
      },
    }),
    [],
  )

  if (agent === undefined) return null

  // A pick that sends at once runs before the render that sets repoPicked.
  function send(name: string | null, handPicked = repoPicked) {
    if (agent === undefined || pending) return
    const body: StartRunRequest & { modelPickId?: string } = {
      agentId: agent.id,
      ...(takesText && trimmed !== "" ? { input: trimmed } : {}),
      ...(name === null ? {} : { repository: name }),
      ...(files.ids.length > 0 ? { attachments: files.ids } : {}),
      // With Auto, a pick of the text now goes with the start. Else the run
      // picks at its first stream.
      ...(auto
        ? current
          ? {
              model: routerPick.model,
              effort: routerPick.effort,
              modelPickId: routerPick.id,
            }
          : {}
        : { model, ...(effort === null ? {} : { effort }) }),
    }
    start.mutate(body, {
      onSuccess: async ({ run }) => {
        setLeaving(true)
        rememberStart({ agent: agent.id, model, effort: auto ? null : effort })
        // The repository picked here is now the last one of the agent, so
        // the kept faces may name an old one.
        if (handPicked) remember(COMPOSER_FOOT, null)
        // The thread page reads the run first. It loads here, so the page
        // opens with no skeleton and the motion plays on the real page.
        await client.prefetchQuery(runQuery(run.chain))
        const node = root.current
        if (node !== null) depart(node, run.chain)
        void navigate({
          to: "/threads/$threadId",
          params: { threadId: run.chain },
        })
      },
    })
  }

  function submit() {
    if (pending) return
    if (mode.kind === "pick" && repository === null) {
      // The error line already says that no list came, and the menu would
      // only say it again.
      if (listFailed) return
      // No repository yet: ask for one, and a pick sends.
      setAsked("Pick a repository to start the thread")
      setRepoOpen(true)
      return
    }
    send(repository)
  }

  const placeholder = takesText
    ? "Ask an agent to do something"
    : `${agent.id} takes no text. Send starts it.`

  return (
    <ComposerShell
      value={text}
      onChange={(event) => {
        const value = event.target.value
        setText(value)
        if (start.isError) start.reset()
        const before = value.slice(0, event.target.selectionStart)
        const match = MENTION_WORD.exec(before)
        setMention(match ? { query: match[1] ?? "" } : null)
      }}
      onSubmit={submit}
      placeholder={placeholder}
      label={
        manual?.kind === "manual"
          ? (manual.input?.label ?? "Message")
          : "Message"
      }
      empty={required ? trimmed === "" : false}
      send={{ pending, ready: !files.uploading }}
      files={{ add: files.add, can: takesText }}
      textarea={{
        ref: field,
        id: "start-input",
        // An agent that takes no text came from a chip. Send starts it.
        readOnly: !takesText,
        "aria-autocomplete": "list",
        "aria-controls": mention !== null ? menuId : undefined,
        "aria-activedescendant": mention !== null ? activeOption : undefined,
        onKeyDown: (event) => {
          if (mention !== null && mentionMenu.current?.handleKey(event)) return
        },
        onBlur: () => setMention(null),
      }}
      above={
        mention !== null && (
          <MentionMenu
            ref={mentionMenu}
            id={menuId}
            agents={agents}
            query={mention.query}
            onClose={() => setMention(null)}
            onActiveChange={setActiveOption}
            onPick={(next) => {
              // The @ word leaves the text, and the agent goes to its picker.
              const node = field.current
              const caret = node?.selectionStart ?? text.length
              const before = text
                .slice(0, caret)
                .replace(/(^|\s)@[\w-]*$/, "$1")
              setText((before + text.slice(caret)).replace(/^\s+/, ""))
              setPicked(next)
              setMention(null)
              node?.focus()
            }}
          />
        )
      }
      attachments={
        files.uploads.length > 0 &&
        files.uploads.map((u) => (
          <PromptInputAttachment
            key={u.key}
            name={u.name}
            url={u.url}
            progress={u.attachment === null ? u.progress : 1}
            note={
              <>
                {sizeLabel(u.bytes)} ·{" "}
                {u.kind === "image" ? "as an image" : "to /work/attachments"}
              </>
            }
            onRemove={() => {
              files.remove(u)
              field.current?.focus()
            }}
          />
        ))
      }
      tools={
        <>
          <AgentPicker
            agents={agents}
            agent={agent}
            onPick={(next) => {
              setPicked(next)
              setAsked(null)
              if (start.isError) start.reset()
            }}
          />
          <RepositoryPicker
            mode={mode}
            pick={repositoryPick}
            cap={agent.workspace?.maxNetwork ?? "none"}
            open={repoOpen}
            onOpenChange={(open) => {
              setRepoOpen(open)
              if (!open) setAsked(null)
            }}
            asked={asked}
            onPick={(name) => {
              repositoryPick.pick(name)
              setRepoPicked(true)
              setRepoOpen(false)
              if (start.isError) start.reset()
              if (asked !== null) {
                setAsked(null)
                send(name, true)
              }
            }}
          />
        </>
      }
      options={
        <>
          <ModelPicker
            agent={agent}
            value={model}
            routed={auto ? routerPick : null}
            routing={auto && routed.isFetching}
            onChange={(next) =>
              setChoice({ ...own, agent: agent.id, model: next })
            }
          />
          <EffortPicker
            agent={agent}
            value={effort}
            auto={auto}
            routed={auto ? routerPick : null}
            onChange={(next) =>
              setChoice({ ...own, agent: agent.id, effort: next })
            }
          />
        </>
      }
      error={
        refusal ??
        start.error?.message ??
        (listFailed ? (
          <>
            Couldn’t read the repositories.
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="ml-auto aria-disabled:pointer-events-none"
              disabled={repositoryPick.list.isFetching}
              focusableWhenDisabled
              onClick={() => void repositoryPick.list.refetch()}
            >
              <span className="text-foreground">Try again</span>
            </Button>
          </>
        ) : undefined)
      }
    />
  )
}
