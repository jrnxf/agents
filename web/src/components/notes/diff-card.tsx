// The diff of a step on a thread page (notes issue 05): a code block with
// the path, the counts, the layout toggle, the wrap toggle, the copy button
// and the expand control, then the rows of the gutter. The chat registry
// part (`chat/diff-block`) stays as it is: this card is the one of the app.
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { Columns2Icon, Rows3Icon } from "lucide-react"
import * as React from "react"

import { type DiffPlace } from "./diff-anchor"
import { DiffRows, type DiffRowsProps } from "./diff-gutter"
import { useDiffLayout, type DiffLayout } from "./diff-layout"
import { callDiff } from "@/components/chat/call-detail"
import { DiffCounts } from "@/components/chat/diff-block"
import { WrapToggle } from "@/components/chat/wrap-toggle"
import { useThreadView } from "@/components/thread/thread-view"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type {
  DiffView,
  StreamStep,
  ThreadEntry,
} from "@jrnxf/agents/chat/client"

export type StepDiffData = { view: DiffView; text: string }

/** The diff of a step, when the step wrote a file and the diff has its text. */
export function stepDiff(step: StreamStep): StepDiffData | null {
  const diff = callDiff(step)
  if (diff === null || diff.text === null) return null
  return { view: diff.view, text: diff.text }
}

/** The segmented control of the diff layout: unified or split. */
export function DiffLayoutToggle() {
  const [layout, setLayout] = useDiffLayout()
  const item = (value: DiffLayout, label: string, Icon: typeof Rows3Icon) => (
    <Toggle
      value={value}
      aria-label={label}
      title={label}
      className={cn(
        "flex h-5 w-6 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
        layout === value
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon aria-hidden className="size-3" />
    </Toggle>
  )
  return (
    <ToggleGroup
      value={[layout]}
      onValueChange={(value: DiffLayout[]) => {
        const next = value[0]
        if (next !== undefined) setLayout(next)
      }}
      aria-label="Diff layout"
      className="flex items-center rounded-md border p-0.5"
    >
      {item("unified", "Unified", Rows3Icon)}
      {item("split", "Split", Columns2Icon)}
    </ToggleGroup>
  )
}

export type DiffCardProps = {
  view: DiffView
  text: string
  /** Where the diff comes from. With none, the lines take no notes. */
  place: DiffPlace | null
  /** The layout toggle in the header. The dialog has its own. */
  toggle?: boolean
  /** The control that opens the diff on a larger surface. */
  expand?: React.ReactNode
  /** The block keeps to a height and scrolls. The dialog block does not. */
  capped?: boolean
  afterAdd?: DiffRowsProps["afterAdd"]
}

/** A diff in a code block, with the numbers of the old and the new file. */
export function DiffCard({
  view,
  text,
  place,
  toggle = true,
  expand,
  capped = true,
  afterAdd,
}: DiffCardProps) {
  const [wrap, setWrap] = React.useState(false)
  const [chosen] = useDiffLayout()
  const phone = useIsPhone()
  // A phone has no room for two files side by side.
  const layout = phone ? "unified" : chosen
  return (
    <CodeBlock data-slot="diff-block" size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>
          <span className="font-mono">{view.path}</span>
        </CodeBlockTitle>
        <CodeBlockActions>
          <DiffCounts view={view} className="meta-size" />
          {toggle && !phone && <DiffLayoutToggle />}
          <WrapToggle wrap={wrap} onChange={setWrap} />
          <CodeBlockCopyButton
            value={text}
            aria-label="Copy the diff"
            // oxlint-disable-next-line shadcn/no-restyle -- muted as the wrap toggle beside it and the diff block of the chat
            className="text-muted-foreground hover:text-foreground"
          />
          {expand}
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent
        wrap={wrap}
        className={cn(
          capped && "max-h-72",
          // The halves of a split row truncate, so the code takes the width
          // of the block, not the width of its longest line.
          layout === "split" && "*:data-[slot=code-block-code]:min-w-0",
        )}
      >
        <DiffRows
          lines={view.lines}
          layout={layout}
          place={place}
          afterAdd={afterAdd}
        />
      </CodeBlockContent>
    </CodeBlock>
  )
}

/**
 * The seq of the result of a call: the source of a diff note on its diff.
 * Null while the call runs.
 */
export function resultSeq(
  entries: readonly ThreadEntry[],
  toolUseId: string | null,
): number | null {
  if (toolUseId === null) return null
  const entry = entries.find(
    (one) =>
      one.event.type === "tool.result" &&
      "toolUseId" in one.event &&
      one.event.toolUseId === toolUseId,
  )
  return entry?.seq ?? null
}

/**
 * The place of the diff of a call, for the anchor of a note on it. Null
 * while the call runs: a note needs the seq of its result.
 */
export function useStepPlace(step: StreamStep, path: string): DiffPlace | null {
  const { log } = useThreadView()
  const seq = React.useMemo(
    () => resultSeq(log.entries, step.toolUseId),
    [log.entries, step.toolUseId],
  )
  return React.useMemo(
    () =>
      seq === null ? null : { file: path, oldFile: path, source: { seq } },
    [seq, path],
  )
}
