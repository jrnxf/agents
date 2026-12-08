import {
  QueryErrorResetBoundary,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { SparklesIcon } from "lucide-react"
// The skill menu of the composer (interactive session spec 5.4). It lists the
// skills of the repository, then the skills of the agent project as
// `shared:<name>` in a group of their own (decision 0004), with name and
// description, and returns the skill that the owner picks. The parent puts
// `/name` in its text.
//
// The text field keeps the focus while the menu is open, as in a combobox.
// So the parent sends each key of the field to `handleKey` first, and the
// menu moves, picks or closes. The parent must be `relative`: the menu sits
// above it, at its full width.
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { skillsQuery, useSuspenseSkills, type SkillSource } from "@/api/queries"
import { filterSkills } from "@/api/run-pick"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type { ApiSkill } from "@platform/http/api-types"

export type SkillMenuHandle = {
  /**
   * Takes a key of the text field. True when the menu used it, so the field
   * must do nothing more with it. Enter and Tab pick only when a skill
   * matches, so Enter sends a text that names no skill.
   */
  handleKey: (event: React.KeyboardEvent) => boolean
}

export type SkillMenuProps = {
  ref?: React.Ref<SkillMenuHandle>
  source: SkillSource
  /** The text after the slash. */
  query: string
  onPick: (skill: ApiSkill) => void
  onClose: () => void
  /** "owner/name", for the header. */
  repository?: string
  /** The id of the list, for `aria-controls` on the text field. */
  id?: string
  /** The id of the active option, for `aria-activedescendant`. */
  onActiveChange?: (optionId: string | undefined) => void
  className?: string
}

type ListHandle = SkillMenuHandle

export function SkillMenu({
  ref,
  source,
  query,
  onPick,
  onClose,
  repository,
  id,
  onActiveChange,
  className,
}: SkillMenuProps) {
  const ownId = React.useId()
  const listId = id ?? ownId
  const list = React.useRef<ListHandle | null>(null)
  const client = useQueryClient()
  const { queryKey } = skillsQuery(source)
  const sourceKey = JSON.stringify(queryKey)
  // The header reads the list that the Suspense list below fetches, and
  // fetches nothing itself. It names the repository and its skills folder
  // only once the list holds skills of the repository. The header keeps its
  // height, so the change moves nothing.
  const { data: known } = useQuery({ ...skillsQuery(source), enabled: false })
  const readsRepository = known?.repositorySkills === "listed"
  // A failed list stays in the cache, and a Suspense query does not fetch it
  // again on mount. So each open of the menu drops a failed list and reads it
  // again: a run with no base commit yet has one a few seconds later.
  React.useState(() => {
    if (client.getQueryState(queryKey)?.status === "error") {
      client.removeQueries({ queryKey, exact: true })
    }
  })

  React.useImperativeHandle(
    ref,
    () => ({
      handleKey(event) {
        // An IME uses its keys to finish a word. Safari sends the last Enter
        // of a word with isComposing false and the key code 229.
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return false
        if (event.key === "Escape") {
          event.preventDefault()
          onClose()
          return true
        }
        return list.current?.handleKey(event) ?? false
      },
    }),
    [onClose],
  )

  // The list sets the active option. The parent may pass a new function on
  // each render, so the effect reads the latest one and does not run again
  // for it. The menu closes, so no option is active.
  const [activeId, setActiveId] = React.useState<string | undefined>()
  const reportActive = React.useEffectEvent((optionId: string | undefined) =>
    onActiveChange?.(optionId),
  )
  React.useEffect(() => {
    reportActive(activeId)
    return () => reportActive(undefined)
  }, [activeId])

  return (
    <div
      data-slot="skill-menu"
      className={cn(
        "absolute inset-x-0 bottom-full z-20 mb-1.5 animate-in overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 fade-in-0 slide-in-from-bottom-2",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
        <span className="truncate">
          {repository && readsRepository ? `Skills of ${repository}` : "Skills"}
        </span>
        {readsRepository && (
          <span className="shrink-0 font-mono font-normal">.claude/skills</span>
        )}
      </div>
      <QueryErrorResetBoundary>
        {({ reset }) => (
          // A new source starts with no error.
          <SkillErrorBoundary key={sourceKey} onReset={reset}>
            <React.Suspense fallback={<SkillListSkeleton />}>
              <SkillList
                ref={list}
                source={source}
                query={query}
                listId={listId}
                onPick={onPick}
                onActiveChange={setActiveId}
              />
            </React.Suspense>
          </SkillErrorBoundary>
        )}
      </QueryErrorResetBoundary>
    </div>
  )
}

// The footer of a list with no skills of the repository says why.
const unlisted = {
  at_start: "The repository comes with the run",
  no_repository: "This run has no repository",
  no_mirror: "This service reads no skills of a repository",
} as const

function SkillList({
  ref,
  source,
  query,
  listId,
  onPick,
  onActiveChange,
}: {
  ref: React.Ref<ListHandle>
  source: SkillSource
  query: string
  listId: string
  onPick: (skill: ApiSkill) => void
  onActiveChange: (optionId: string | undefined) => void
}) {
  const { data } = useSuspenseSkills(source)
  // The keys move through the repository group, then the agent group.
  const matches = filterSkills(data.skills, query)
  const skills = [
    ...matches.filter((skill) => skill.source === "repository"),
    ...matches.filter((skill) => skill.source === "agent"),
  ]
  const agentStart = skills.findIndex((skill) => skill.source === "agent")
  // Only a list that read the repository can say it has no skills.
  const repositoryEmpty =
    data.repositorySkills === "listed" &&
    query === "" &&
    agentStart === 0 &&
    !data.skills.some((skill) => skill.source === "repository")
  // A new query starts at the best match, also a query that goes back to an
  // earlier one. It can be in the agent group, below the repository group.
  const first = matches[0]
  const best = first === undefined ? 0 : skills.indexOf(first)
  const [moved, setMoved] = React.useState({ query, active: best })
  if (moved.query !== query) setMoved({ query, active: best })
  const active =
    moved.query === query ? Math.min(moved.active, skills.length - 1) : best
  const optionId = (skill: ApiSkill) => `${listId}-${skill.name}`
  const activeSkill = skills[active]
  const activeId = activeSkill ? optionId(activeSkill) : undefined

  React.useEffect(() => {
    onActiveChange(activeId)
    if (activeId) {
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" })
    }
    // An error or a reload of the list leaves no active option.
    return () => onActiveChange(undefined)
  }, [activeId, onActiveChange])

  React.useImperativeHandle(
    ref,
    () => ({
      handleKey(event) {
        // A key with a modifier keeps its own job: a new line, a send
        // shortcut, a text selection or a focus move back.
        if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
          return false
        }
        const n = skills.length
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          if (n === 0) return true
          const step = event.key === "ArrowDown" ? 1 : -1
          setMoved({ query, active: (active + step + n) % n })
          return true
        }
        if ((event.key === "Enter" || event.key === "Tab") && activeSkill) {
          event.preventDefault()
          onPick(activeSkill)
          return true
        }
        return false
      },
    }),
    [skills.length, active, activeSkill, query, onPick],
  )

  const from =
    data.repositorySkills === "listed" ? (
      <>
        {"runId" in source
          ? "From the base commit "
          : "From the default branch at "}
        <span className="font-mono">{data.commit.slice(0, 7)}</span>
      </>
    ) : (
      unlisted[data.repositorySkills]
    )

  const option = (skill: ApiSkill, i: number) => (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the text field keeps the focus and its keys pick (aria-activedescendant)
    <div
      key={skill.name}
      id={optionId(skill)}
      role="option"
      aria-selected={i === active}
      onMouseMove={() => {
        if (i !== active) setMoved({ query, active: i })
      }}
      // A press must not take the focus from the text field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(skill)}
      className={cn(
        "col-span-3 grid cursor-default grid-cols-subgrid items-baseline gap-x-2 rounded-md px-2 py-1.5 text-sm",
        i === active && "bg-accent text-accent-foreground",
      )}
    >
      <SparklesIcon className="size-3.5 translate-y-0.5 text-muted-foreground" />
      <span className="max-w-52 truncate font-mono text-ui">/{skill.name}</span>
      <span className="truncate text-xs text-muted-foreground">
        {skill.description}
      </span>
    </div>
  )
  // An id of its own: an option id holds a skill name, which can be any
  // text after the list id.
  const agentHeaderId = React.useId()

  return (
    <>
      <div
        id={listId}
        role="listbox"
        aria-label="Skills"
        // One grid for all options, so the descriptions start in one column.
        className="grid max-h-72 grid-cols-[auto_auto_minmax(0,1fr)] content-start gap-x-2 overflow-y-auto p-1"
      >
        {skills.length === 0 && (
          <p className="col-span-3 px-2 py-3 text-center text-xs text-muted-foreground">
            {data.skills.length > 0
              ? `No skill matches "${query}".`
              : data.repositorySkills === "listed"
                ? "The repository and the agent have no skills."
                : "No skills."}
          </p>
        )}
        {repositoryEmpty && (
          <p className="col-span-3 px-2 py-1.5 text-xs text-muted-foreground">
            The repository has no skills.
          </p>
        )}
        {(agentStart === -1 ? skills : skills.slice(0, agentStart)).map(
          (skill, i) => option(skill, i),
        )}
        {agentStart !== -1 && (
          <div
            role="group"
            aria-labelledby={agentHeaderId}
            className="col-span-3 grid grid-cols-subgrid"
          >
            <div
              id={agentHeaderId}
              className={cn(
                "col-span-3 flex items-center justify-between gap-2 px-1.5 pt-2 pb-1 text-xs font-medium text-muted-foreground",
                agentStart > 0 || repositoryEmpty ? "mt-1 border-t" : "",
              )}
            >
              <span className="truncate">Skills of the agent</span>
              <span className="shrink-0 font-mono font-normal">shared:</span>
            </div>
            {skills
              .slice(agentStart)
              .map((skill, i) => option(skill, agentStart + i))}
          </div>
        )}
      </div>
      <SkillFooter>{from}</SkillFooter>
    </>
  )
}

function SkillFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 border-t px-2.5 py-1.5 text-[0.6875rem] text-muted-foreground">
      <span className="flex items-center gap-1.5 max-sm:hidden">
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd> move <span className="text-muted-foreground/40">·</span>
        <Kbd>Enter</Kbd> pick{" "}
        <span className="text-muted-foreground/40">·</span>
        <Kbd>Esc</Kbd> close
      </span>
      <span className="ml-auto truncate">{children}</span>
    </div>
  )
}

// The shape of two skills and the footer, so the menu does not jump when the
// list comes.
function SkillListSkeleton() {
  return (
    <>
      <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] gap-x-2 p-1">
        {[0, 1].map((row) => (
          <div
            key={row}
            className="col-span-3 grid grid-cols-subgrid items-center gap-x-2 px-2 py-1.5"
          >
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-full max-w-56" />
          </div>
        ))}
      </div>
      <SkillFooter>
        <Skeleton className="h-3 w-40" />
      </SkillFooter>
    </>
  )
}

function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 404) {
      return "The repository or its commit is not there now."
    }
    // The run has no base commit or no repository yet.
    if (error.status === 409) return `${error.message} Try again soon.`
    if (error.status === 503) return "The repository is busy. Try again soon."
  }
  return "The skills could not be read."
}

class SkillErrorBoundary extends React.Component<
  { onReset: () => void; children: React.ReactNode },
  { error: unknown }
> {
  override state: { error: unknown } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error }
  }

  override render() {
    if (this.state.error === null) return this.props.children
    return (
      <>
        <div className="flex items-center justify-between gap-2 px-2.5 py-2.5 text-xs text-muted-foreground">
          <span>{errorText(this.state.error)}</span>
          <Button
            size="xs"
            variant="outline"
            // A press must not take the focus from the text field.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              this.props.onReset()
              this.setState({ error: null })
            }}
          >
            Try again
          </Button>
        </div>
        <SkillFooter>{null}</SkillFooter>
      </>
    )
  }
}
