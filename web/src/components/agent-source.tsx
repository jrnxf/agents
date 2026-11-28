import * as React from "react"
import { cn } from "cn"
import { DownloadIcon, FileCode2Icon, WrapTextIcon } from "lucide-react"

import { useAgentSource } from "@/api/queries"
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
import { Spinner } from "@/components/ui/spinner"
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

/** The definition file of an agent, as the service loaded it. */
export function AgentSource({ agentId }: { agentId: string }) {
  const source = useAgentSource(agentId, true)
  const text = source.data?.text
  const lines = useHighlighted(text, source.data?.language ?? "typescript")
  const [wrap, setWrap] = React.useState(false)

  if (source.isPending) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Spinner /> Loading the file
      </div>
    )
  }
  if (source.isError || !source.data) {
    return (
      <p className="py-6 text-sm text-destructive">
        The file cannot be loaded. {source.error?.message}
      </p>
    )
  }

  const { path } = source.data
  const plain = source.data.text.replace(/\n$/, "").split("\n")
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
          <Action
            label="Download"
            onClick={() => download(path, source.data.text)}
          >
            <DownloadIcon />
          </Action>
          <CodeBlockCopyButton
            value={source.data.text}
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
