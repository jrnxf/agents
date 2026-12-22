import {
  bashView,
  formatDuration,
  isBuiltinStep,
  type CallKind,
  type StreamStep,
} from "@jrnxf/agents/chat/client"
import {
  BotIcon,
  DatabaseIcon,
  FilePenLineIcon,
  FileTextIcon,
  FolderIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  ListTodoIcon,
  MailIcon,
  PencilIcon,
  SearchIcon,
  SparklesIcon,
  SquareTerminalIcon,
  Trash2Icon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"
import * as React from "react"

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useElapsedSecs } from "@/hooks/use-elapsed-ms"

export function toolIcon(tool: string) {
  if (tool === "Agent") return <BotIcon />
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github") || tool.startsWith("pr.")) {
    return <GitPullRequestArrowIcon />
  }
  if (tool.startsWith("ci")) return <WorkflowIcon />
  if (tool.startsWith("mail")) return <MailIcon />
  return <WrenchIcon />
}

// A step with a block has the icon of its block. The format of the tool
// picks it, as it picks the block (M4 8, E1).
export function stepIcon(step: StreamStep) {
  if (step.format === "terminal") return <SquareTerminalIcon />
  if (step.format === "diff") return <FilePenLineIcon />
  return toolIcon(step.toolName ?? "tool")
}

/**
 * The kind icon of a step row: what the call did (ran, read, edited),
 * from its class. A call of no known kind has the icon of its tool.
 */
export function kindIcon(kind: CallKind, step: StreamStep) {
  switch (kind) {
    case "run":
      return <SquareTerminalIcon />
    case "read":
      return <FileTextIcon />
    case "search":
      return <SearchIcon />
    case "list":
      return <FolderIcon />
    case "edit":
      return <PencilIcon />
    case "delete":
      return <Trash2Icon />
    case "task":
      return <ListTodoIcon />
    case "skill":
      return <SparklesIcon />
    case "other":
      return stepIcon(step)
  }
}

/**
 * The clock of a call row that runs now, from its first whole second, so a
 * fast call never shows "0s" and then no time.
 *
 * An approval holds the call: the stream drops its start until the resume.
 * The clock then stops at the value it showed, and after the resume it
 * counts on from there, as Codex CLI pauses its timer under an approval.
 * The value it showed, not the time of the event: the page counts on until
 * the event comes, so the event can be a second behind the clock.
 */
export function LiveTimer({ startedAt }: { startedAt: number | null }) {
  const secs = useElapsedSecs(startedAt) ?? 0
  const [count, setCount] = React.useState({ startedAt, before: 0, secs: 0 })
  const moved = count.startedAt !== startedAt
  if (moved) {
    setCount({ startedAt, before: count.before + count.secs, secs: 0 })
  } else if (secs !== count.secs) {
    setCount({ ...count, secs })
  }
  const shown = count.before + (moved ? count.secs : secs)
  if (shown < 1) return null
  return <span className="text-live">{formatDuration(shown)}</span>
}

/* ------------------------------------------------------------------
   Step kinds
------------------------------------------------------------------ */

export function IoBlock({
  label,
  value,
  destructive,
}: {
  label: string
  value: string
  destructive?: boolean
}) {
  return (
    <CodeBlock
      size="sm"
      variant={destructive ? "destructive" : "default"}
      className="bg-background"
    >
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-56">
        {value}
      </CodeBlockContent>
    </CodeBlock>
  )
}

export function inputText(step: StreamStep): string | null {
  return step.input === null ? null : JSON.stringify(step.input, null, 2)
}

export function showsError(step: StreamStep): boolean {
  // A failed command of `claude` is a result with an exit code, or a
  // command that it stopped or moved to the background: its terminal block
  // shows it. A call that `claude` refused, as `<tool_use_error>`, has no
  // such end, so it shows as an error.
  if (
    isBuiltinStep(step) &&
    step.format === "terminal" &&
    step.output !== null
  ) {
    return step.isError && bashView(step).end.kind === "unknown"
  }
  return step.kind === "tool" && (step.status === "error" || step.isError)
}

/** What the model got when a call failed, and why the run failed there. */
export function CallError({
  failureMessage,
  output,
}: {
  failureMessage: string | null
  output: string | null
}) {
  if (!failureMessage && !output) return null
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted p-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap">
      {/* The error of the tool is the reason of the run. The model gets
          only the result below it. */}
      {failureMessage && <p className="text-destructive">{failureMessage}</p>}
      {output && (
        <p
          className={
            failureMessage ? "text-muted-foreground" : "text-destructive"
          }
        >
          {output}
        </p>
      )}
    </div>
  )
}
