import { PaperclipIcon, XIcon } from "lucide-react"
import * as React from "react"

import { MarkdownText, markdownProse } from "@/components/ai/markdown"
import { Button } from "@/components/ui/button"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** The roles of the `ai` package, kept local so no package is needed. */
export type Role = "user" | "assistant" | "system"

export type FilePart = {
  type: "file"
  url: string | null
  mediaType: string
  filename: string
  /** Where the file is in the sandbox, when it is a file there. */
  path?: string
  size?: number
}

/** One message: a bubble on the right from you, full width from the agent. */
export function Message({
  className,
  from,
  ...props
}: React.ComponentProps<"div"> & { from: Role }) {
  return (
    <div
      data-slot="message"
      data-from={from}
      className={cn(
        "group/message flex w-full min-w-0 flex-col gap-2",
        from === "user"
          ? "is-user ml-auto max-w-[85%] items-end md:max-w-[80%]"
          : "is-assistant",
        className,
      )}
      {...props}
    />
  )
}

export function MessageContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-content"
      className={cn(
        "flex w-fit max-w-full min-w-0 flex-col gap-3 text-[0.9375rem] leading-7 wrap-break-word",
        "group-[.is-user]/message:rounded-[1.25rem] group-[.is-user]/message:bg-muted group-[.is-user]/message:px-4 group-[.is-user]/message:py-2.5 group-[.is-user]/message:leading-6 dark:group-[.is-user]/message:bg-secondary",
        "group-[.is-assistant]/message:w-full group-[.is-assistant]/message:text-foreground",
        className,
      )}
      {...props}
    />
  )
}

// The few fields of a HTML syntax tree node that the caret reads.
type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

// Elements that hold no text, so the caret goes after them, not in them.
const voids = new Set(["br", "hr", "img", "input"])

/**
 * A rehype plugin that puts the caret at the end of the last text: in the
 * last item of a list, the last cell of a table or the last line of code.
 */
function caretAtEnd() {
  return (tree: Node) => {
    let parent = tree
    for (;;) {
      const last = (parent.children ?? []).findLast(
        (child) => !(child.type === "text" && child.value?.trim() === ""),
      )
      if (last?.type !== "element" || voids.has(last.tagName ?? "")) break
      parent = last
    }
    parent.children = [
      ...(parent.children ?? []),
      {
        type: "element",
        tagName: "span",
        properties: { className: ["caret"], dataSlot: "caret" },
        children: [],
      },
    ]
  }
}

/**
 * The text of a reply, rendered as Markdown (GFM), as AI Elements does with
 * streamdown. While the model writes, a caret blinks at the end of the text.
 */
export function MessageResponse({
  text,
  streaming = false,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  text: string
  streaming?: boolean
}) {
  return (
    <div
      data-slot="message-response"
      className={cn(markdownProse, className)}
      {...props}
    >
      <MarkdownText
        text={text}
        rehypePlugins={streaming ? [caretAtEnd] : undefined}
      />
    </div>
  )
}

export function MessageActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-actions"
      className={cn("-ml-1.5 flex items-center gap-0.5", className)}
      {...props}
    />
  )
}

export function MessageAction({
  tooltip,
  label,
  children,
  variant = "ghost",
  size = "icon-sm",
  className,
  ...props
}: React.ComponentProps<typeof Button> & {
  tooltip?: string
  label?: string
}) {
  const button = (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={label ?? tooltip}
      className={cn("text-muted-foreground hover:text-foreground", className)}
      {...props}
    >
      {children}
    </Button>
  )
  if (!tooltip) return button
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

export function MessageAttachments({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "ml-auto flex w-fit flex-wrap items-start justify-end gap-2",
        className,
      )}
      {...props}
    />
  )
}

/**
 * One file of a message. An image shows as a thumbnail, another file as a
 * chip. A hover card says where the file went.
 */
export function MessageAttachment({
  data,
  onRemove,
  onImageError,
  note,
  detail,
  href,
  className,
}: {
  data: FilePart
  onRemove?: () => void
  /** The thumbnail did not load, as for a file that the sweep removed. */
  onImageError?: () => void
  /** One line in the hover card, under the name. */
  note?: React.ReactNode
  /** The second line of a file chip. Unset: the extension of the name. */
  detail?: React.ReactNode
  /** Where a click goes: the full image, or the download of a file. */
  href?: string
  className?: string
}) {
  const image = data.mediaType.startsWith("image/") && data.url !== null
  const frame = cn(
    "group/att relative overflow-hidden rounded-xl border bg-card outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
    image ? "size-24" : "flex h-14 max-w-60 items-center gap-2.5 pr-3 pl-2",
    className,
  )
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={150}
        render={
          href === undefined ? (
            <div
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard opens the tooltip from here
              tabIndex={0}
              className={frame}
            />
          ) : (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${image ? "Open" : "Download"} ${data.filename}`}
              className={frame}
            />
          )
        }
      >
        {image ? (
          <img
            src={data.url ?? ""}
            alt={data.filename}
            onError={onImageError}
            className="size-full object-cover"
          />
        ) : (
          <>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              <PaperclipIcon className="size-4 text-muted-foreground" />
            </span>
            <span className="flex min-w-0 flex-col text-left">
              <span className="truncate text-sm font-medium">
                {data.filename}
              </span>
              {detail === undefined ? (
                <span className="truncate text-xs text-muted-foreground uppercase">
                  {data.filename.split(".").pop()}
                </span>
              ) : (
                <span className="truncate text-xs text-muted-foreground">
                  {detail}
                </span>
              )}
            </span>
          </>
        )}
        {onRemove && (
          <Button
            variant="secondary"
            size="icon-xs"
            aria-label={`Remove ${data.filename}`}
            className="absolute top-1 right-1 rounded-full opacity-0 group-hover/att:opacity-100 focus-visible:opacity-100"
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        )}
      </HoverCardTrigger>
      <HoverCardContent side="top" className="w-auto max-w-80 p-2">
        {image && (
          <div className="mb-2 flex max-h-60 w-72 items-center justify-center overflow-hidden rounded-md border">
            <img
              src={data.url ?? ""}
              alt=""
              className="max-h-full max-w-full object-contain"
            />
          </div>
        )}
        <div className="flex flex-col gap-0.5 px-0.5">
          <span className="truncate text-sm font-medium">{data.filename}</span>
          {note && (
            <span className="text-xs text-muted-foreground">{note}</span>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}
