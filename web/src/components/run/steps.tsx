import {
  BotIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  MailIcon,
  SearchIcon,
  SquareTerminalIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import { bashView, isBuiltinStep } from "@/api/builtin-steps"
import { formatStepDuration } from "@/api/transcript"
import { buttonVariants } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useElapsedMs } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

import type { StreamStep } from "@/api/sse"
import type { ResultLink } from "@/api/view"

export function toolIcon(tool: string) {
  if (tool === "Agent") return <BotIcon />
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github")) return <GitPullRequestArrowIcon />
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

/** The clock of a step that runs now. */
export function LiveDuration({ startedAt }: { startedAt: number | null }) {
  const elapsed = useElapsedMs(startedAt)
  return elapsed === null ? null : formatStepDuration(elapsed)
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

/**
 * The link of the result of a run (M4 8, E4), such as its pull request. It
 * opens in a new tab, so the run stays open.
 */
export function ResultLinkButton({
  link,
  className,
}: {
  link: ResultLink
  className?: string
}) {
  // Not a Button: Base UI would give the link the role of a button.
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "gap-2 px-3",
        className,
      )}
    >
      {link.open}
      <ExternalLinkIcon aria-hidden className="text-muted-foreground" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}
