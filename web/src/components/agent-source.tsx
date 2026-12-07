import { DownloadIcon, FileCode2Icon, WrapTextIcon } from "lucide-react"
import * as React from "react"

import { useSuspenseAgentSource } from "@/api/queries"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { loadHighlighter } from "@/lib/highlighter"
import { cn } from "@/lib/utils"

/** Colored lines for the text, or null until the highlighter is ready. */
function useHighlighted(text: string | undefined, language: string) {
  const [lines, setLines] = React.useState<React.ReactNode[][] | null>(null)
  React.useEffect(() => {
    if (text === undefined) return
    let live = true
    void loadHighlighter(language).then((highlighter) => {
      if (live && highlighter) setLines(highlighter.highlight(text).lines)
    })
    return () => {
      live = false
    }
  }, [text, language])
  return lines
}

function download(path: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/typescript;charset=utf-8" }),
  )
  const link = document.createElement("a")
  link.href = url
  link.download = path.split("/").pop() ?? "agent.ts"
  link.click()
  URL.revokeObjectURL(url)
}

function Action({
  label,
  children,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className={cn(
              "text-muted-foreground hover:text-foreground",
              className,
            )}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

// The widths of the lines of the skeleton, as a share of the line, in the
// rhythm of an agent file: imports, a gap, then an indented object.
const SKELETON_LINES = [
  52, 38, 0, 44, 30, 58, 46, 64, 40, 0, 50, 34, 70, 56, 28, 12,
] as const

// The header and the code of the block share these classes with the
// skeleton, so the file takes the place of the skeleton and nothing moves.
const blockClass = "rounded-xl bg-background"
const headerClass = "px-4 pt-3.5 pb-2.5"
const titleClass =
  "text-[0.9375rem] font-normal [&_svg:not([class*='size-'])]:size-4.5 *:[svg]:me-2.5"
const actionsClass = "me-0 gap-0.5 [&_svg:not([class*='size-'])]:size-4"
const codeClass = "px-4 pb-4 text-[0.8125rem]"

/** The shape of the source block, for the Suspense boundary of the tab. */
export function SourceSkeleton() {
  return (
    <CodeBlock
      data-slot="agent-source-skeleton"
      aria-busy
      className={blockClass}
    >
      <CodeBlockHeader className={headerClass}>
        {/* The icon and the path, in the line of the title. */}
        <CodeBlockTitle className={titleClass}>
          <Skeleton className="me-2.5 inline-block size-4.5 rounded-sm align-middle" />
          <Skeleton className="inline-block h-3.5 w-44 align-middle" />
        </CodeBlockTitle>
        <CodeBlockActions className={actionsClass}>
          {[0, 1, 2].map((key) => (
            <span key={key} className="flex size-7 items-center justify-center">
              <Skeleton className="size-4 rounded-sm" />
            </span>
          ))}
        </CodeBlockActions>
      </CodeBlockHeader>
      {/* The paddings and the line height of the code, with no text. */}
      <div className={cn(codeClass, "grid pt-2 font-mono")}>
        {SKELETON_LINES.map((width, index) => (
          <div key={index} className="flex h-lh items-center gap-3">
            <span className="flex w-6 shrink-0 justify-end">
              <Skeleton className="h-3 w-4 opacity-60" />
            </span>
            {width > 0 && (
              <Skeleton className="h-3" style={{ width: `${width}%` }} />
            )}
          </div>
        ))}
      </div>
    </CodeBlock>
  )
}

/**
 * The definition file of an agent, as the service loaded it. It suspends
 * until the file is in, so its parent gives it a Suspense boundary.
 */
export function AgentSource({ agentId }: { agentId: string }) {
  const source = useSuspenseAgentSource(agentId)
  const { path, text, language } = source.data
  const lines = useHighlighted(text, language)
  const [wrap, setWrap] = React.useState(false)
  const plain = text.replace(/\n$/, "").split("\n")
  return (
    <CodeBlock data-slot="agent-source" className={blockClass}>
      <CodeBlockHeader className={headerClass}>
        <CodeBlockTitle className={titleClass}>
          <FileCode2Icon />
          {path}
        </CodeBlockTitle>
        <CodeBlockActions className={actionsClass}>
          <Action
            label={wrap ? "Do not wrap lines" : "Wrap lines"}
            aria-pressed={wrap}
            className="aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => setWrap((value) => !value)}
          >
            <WrapTextIcon />
          </Action>
          <Action label="Download" onClick={() => download(path, text)}>
            <DownloadIcon />
          </Action>
          <CodeBlockCopyButton
            value={text}
            size="icon-sm"
            className="text-muted-foreground hover:text-foreground"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent lineNumbers wrap={wrap} className={codeClass}>
        {plain.map((line, index) => (
          <CodeBlockLine key={index}>
            {lines?.[index]?.length ? lines[index] : line}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}
