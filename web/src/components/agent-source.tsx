import * as React from "react"
import { cn } from "cn"
import { DownloadIcon, FileCode2Icon, WrapTextIcon } from "lucide-react"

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
    new Blob([text], { type: "text/typescript;charset=utf-8" })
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
              className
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

/** The shape of the source block, for the Suspense boundary of the tab. */
export function SourceSkeleton() {
  return (
    <CodeBlock
      data-slot="agent-source-skeleton"
      aria-busy
      className="rounded-xl bg-background"
    >
      <CodeBlockHeader className="justify-between px-4 pt-3.5 pb-2.5">
        <div className="flex items-center">
          <Skeleton className="me-2.5 size-4.5 rounded-sm" />
          <Skeleton className="h-4 w-44" />
        </div>
        <div className="flex gap-0.5">
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="m-1 size-6 rounded-md" />
          ))}
        </div>
      </CodeBlockHeader>
      <div className="grid gap-[0.4375rem] px-4 pt-1 pb-4">
        {SKELETON_LINES.map((width, index) => (
          <div key={index} className="flex h-3.5 items-center gap-4">
            <Skeleton className="h-3 w-4 shrink-0 opacity-60" />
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
    <CodeBlock data-slot="agent-source" className="rounded-xl bg-background">
      <CodeBlockHeader className="px-4 pt-3.5 pb-2.5">
        <CodeBlockTitle className="text-[0.9375rem] font-normal [&_svg:not([class*='size-'])]:size-4.5 *:[svg]:me-2.5">
          <FileCode2Icon />
          {path}
        </CodeBlockTitle>
        <CodeBlockActions className="me-0 gap-0.5 [&_svg:not([class*='size-'])]:size-4">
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
      <CodeBlockContent
        lineNumbers
        wrap={wrap}
        className="px-4 pb-4 text-[0.8125rem]"
      >
        {plain.map((line, index) => (
          <CodeBlockLine key={index}>
            {lines?.[index]?.length ? lines[index] : line}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}
