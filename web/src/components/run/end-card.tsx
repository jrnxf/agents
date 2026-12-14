import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { CodeSpans } from "@/components/chat/code-spans"
import { cn } from "@/lib/utils"

import type { AnchorRef } from "@/components/chat/anchors"

/** Red for a failed run, amber for a queued run that a limit holds. */
export type EndTone = "failed" | "held"

/** A closed part of the card, such as the input of the failed call. */
export type EndPane = { label: string; body: React.ReactNode }

/**
 * Custom: the one card at the end of a run that stopped. Its header says
 * where the run stopped and why, with the error once. Then come the steps
 * of the fix, the closed panes and the footer with the next action.
 */
export function EndCard({
  slot,
  tone,
  icon,
  title,
  subtitle,
  error,
  fix,
  children,
  panes,
  note,
  buttons,
  anchorRef,
  alert,
  ...props
}: {
  slot: string
  tone: EndTone
  icon: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  /** The error message, in a red line under the header. */
  error?: string | null
  /** The steps of the fix. A `code` span is a key or a command. */
  fix?: string[]
  /** More body parts, under the steps of the fix. */
  children?: React.ReactNode
  panes?: EndPane[]
  note?: React.ReactNode
  buttons?: React.ReactNode
  /** Receives the buttons, for a pinned bar. */
  anchorRef?: AnchorRef
  /** An error of the last action of the card. */
  alert?: string | null
} & Omit<React.ComponentProps<"section">, "title">) {
  const shown = (panes ?? []).filter((pane) => pane.body !== null)
  return (
    <section
      data-slot={slot}
      data-tone={tone}
      className={cn(
        "overflow-hidden rounded-xl border bg-card text-sm leading-5",
        tone === "failed" ? "border-destructive/40" : "border-attn/45",
      )}
      {...props}
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span
          aria-hidden
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg [&_svg]:size-4",
            tone === "failed"
              ? "bg-destructive/10 text-destructive"
              : "bg-attn-soft text-attn",
          )}
        >
          {icon}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="text-sm leading-7 font-medium text-foreground">
            {title}
          </h4>
          {subtitle && (
            <p className="text-ui text-muted-foreground">{subtitle}</p>
          )}
          {error && (
            <p
              data-slot="end-error"
              className={cn(
                "mt-2 rounded-md px-2.5 py-1.5 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap",
                tone === "failed"
                  ? "bg-destructive/8 text-destructive"
                  : "bg-attn-soft text-attn",
              )}
            >
              {error}
            </p>
          )}
        </div>
      </div>
      {fix !== undefined && fix.length > 0 && (
        <div className="border-t px-3.5 py-2.5 text-ui">
          <h5 className="font-medium text-foreground">What to do</h5>
          <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-foreground marker:text-muted-foreground">
            {fix.map((step) => (
              <li key={step} className="pl-0.5">
                <CodeSpans text={step} />
              </li>
            ))}
          </ol>
        </div>
      )}
      {children}
      {shown.length > 0 && <Panes panes={shown} />}
      {(note || buttons) && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t px-3.5 py-2.5">
          <p className="min-w-48 flex-1 text-ui text-muted-foreground">
            {note}
          </p>
          {buttons && (
            <div
              ref={anchorRef}
              className="ml-auto flex flex-wrap items-center gap-2"
            >
              {buttons}
            </div>
          )}
        </div>
      )}
      {alert && (
        <p
          role="alert"
          className="border-t px-3.5 py-2 text-xs leading-5 text-destructive"
        >
          {alert}
        </p>
      )}
    </section>
  )
}

/** A body part of the card, with a line above it. */
export function EndPart({ children }: { children: React.ReactNode }) {
  return <div className="border-t px-3.5 py-2.5 text-ui">{children}</div>
}

/**
 * The closed panes of the card, as a row of toggles. One pane opens at a
 * time, under the row.
 */
function Panes({ panes }: { panes: EndPane[] }) {
  const [open, setOpen] = React.useState<string | null>(null)
  const id = React.useId()
  const pane = panes.find((one) => one.label === open)
  return (
    <>
      <div className="flex flex-wrap gap-4 border-t px-3.5 py-2 text-ui text-muted-foreground">
        {panes.map((one) => {
          const on = one.label === open
          return (
            <button
              key={one.label}
              type="button"
              data-slot="end-pane-toggle"
              aria-expanded={on}
              aria-controls={on ? `${id}-pane` : undefined}
              onClick={() => setOpen(on ? null : one.label)}
              className="group/pane -mx-1 inline-flex items-center gap-1 rounded-sm px-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:text-foreground"
            >
              <ChevronRightIcon
                aria-hidden
                className="size-3 transition-transform group-aria-expanded/pane:rotate-90"
              />
              {one.label}
            </button>
          )
        })}
      </div>
      {pane && (
        <div
          id={`${id}-pane`}
          data-slot="end-pane"
          className="border-t px-3.5 py-2.5 text-ui"
        >
          {pane.body}
        </div>
      )}
    </>
  )
}

/** The text of an input, as the call sent it. */
export function PaneCode({ text }: { text: string }) {
  return (
    <pre className="font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-foreground">
      {text}
    </pre>
  )
}

/**
 * Custom: the line at the end of a run that ended with no card, such as a
 * cancelled run: an icon, what happened, and the next action.
 */
export function EndMark({
  slot,
  icon,
  tone,
  children,
  buttons,
}: {
  slot: string
  icon: React.ReactNode
  tone: "plain" | "held"
  children: React.ReactNode
  buttons?: React.ReactNode
}) {
  return (
    <div
      data-slot={slot}
      className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t py-2.5 text-ui text-muted-foreground"
    >
      <span className="flex min-w-48 flex-1 items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "flex shrink-0 [&_svg]:size-4",
            tone === "held" ? "text-attn" : "text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <span>{children}</span>
      </span>
      {buttons}
    </div>
  )
}
