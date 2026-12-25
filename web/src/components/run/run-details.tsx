import { formatCount, modelName } from "@jrnxf/agents/chat/client"
import { useThrottledValue } from "@tanstack/react-pacer"
import { Link } from "@tanstack/react-router"
import {
  BotIcon,
  ChevronDownIcon,
  CircleDollarSignIcon,
  ClockIcon,
  SparkleIcon,
} from "lucide-react"
import * as React from "react"

import { type HeadLine } from "@/api/transcript"
import { type ResultLink } from "@/api/view"
import { panelMotion } from "@/components/ai/panel-motion"
import { HEADER_NUMBER_RATE_MS } from "@/components/chat/live-timing"
import {
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"

import type { ApiRun } from "@platform/http/api-types"

const iconClass = "size-3 shrink-0 text-muted-foreground/70"

function Fact({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("inline-flex min-w-0 items-center gap-1.5", className)}
      {...props}
    />
  )
}

/**
 * The cost in the header. While the run is live it is the spend of the
 * replies that ended, which only goes up. The most the run may have spent
 * while a model request is open shows apart, in a popover (live run
 * stability spec 4.5). The final cost shows at once.
 *
 * The popover, not a tooltip: Base UI turns tooltips off on touch, and the
 * figure is not a hint to skip. The trigger opens on hover, on a tap, on
 * Tab and on Enter or Space.
 */
function HeaderCost({ head }: { head: HeadLine }) {
  const figures = React.useMemo(
    () => ({ cost: head.cost, ceiling: head.costCeiling }),
    [head.cost, head.costCeiling],
  )
  // One throttle for both, so the popover never names a request that ended.
  const [throttled] = useThrottledValue(figures, {
    wait: HEADER_NUMBER_RATE_MS,
  })
  const { cost, ceiling } = head.live ? throttled : figures
  const [open, setOpen] = React.useState(false)
  return (
    <Fact>
      <CircleDollarSignIcon aria-hidden className={iconClass} />
      {head.live ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            data-slot="run-cost"
            openOnHover
            nativeButton={false}
            // The facts line is itself a button: the trigger must not also
            // toggle the details panel.
            onClick={(event) => event.stopPropagation()}
            // A tooltip opens when a key brings focus to it, a popover does
            // not. Tab opens this one, and the focus stays on the figure.
            onFocus={(event) => {
              if (event.currentTarget.matches(":focus-visible")) setOpen(true)
            }}
            onBlur={() => setOpen(false)}
            onKeyDown={(event) => {
              // Close first, so the popup does not catch the focus that Tab
              // moves on.
              if (event.key === "Tab") setOpen(false)
            }}
            render={
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes the cost as the text of the control
              <span
                role="button"
                tabIndex={0}
                className="rounded-sm num underline decoration-muted-foreground/50 decoration-dotted underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            }
          >
            {cost}
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            fit
            initialFocus={false}
            // The popup sits inside the facts button in the React tree, so a
            // click in it must not toggle the details panel.
            onClick={(event) => event.stopPropagation()}
          >
            {ceiling === null ? (
              "Spent so far"
            ) : (
              <span>
                Up to <span className="num">{ceiling}</span> while a model
                request is open
              </span>
            )}
          </PopoverContent>
        </Popover>
      ) : (
        <span data-slot="run-cost" className="num">
          {cost}
        </span>
      )}
    </Fact>
  )
}

function modelWords(head: HeadLine): string | null {
  if (head.model === null) return null
  return head.effort === null ? head.model : `${head.model} · ${head.effort}`
}

/**
 * The facts line under the title: icon-led facts with no box. The line opens
 * the details panel. A phone has no hover, so the chevron at the end always
 * shows, and a press darkens the line.
 */
export function RunFactsTrigger({
  run,
  head,
}: {
  run: ApiRun
  head: HeadLine
}) {
  const model = modelWords(head)
  return (
    <CollapsibleTrigger
      data-slot="run-facts"
      render={
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes the facts as the text of the button
        <button
          type="button"
          className="group/facts mt-0.5 -ml-1.5 flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs leading-4 whitespace-nowrap text-muted-foreground transition duration-150 ease-out outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-98 active:bg-accent data-panel-open:bg-accent motion-reduce:active:scale-100"
        />
      }
    >
      {/* The state never clips: a cut glyph of the clock reads as another
          character. */}
      <Fact className="shrink-0">
        <ClockIcon aria-hidden className={iconClass} />
        <span data-slot="run-state" className="font-medium text-foreground">
          {head.short}
        </span>
        {head.clock !== null && <span className="num">{head.clock}</span>}
      </Fact>
      {/* A fact that does not fit wraps to a second line that the box hides,
          so each fact shows whole or not at all. The margin goes with it, and
          the -ml-1.5 takes back the gap of the button. */}
      <span className="-ml-1.5 flex h-4 min-w-0 flex-wrap items-center overflow-hidden *:ml-3.5">
        {model !== null && (
          <Fact>
            <SparkleIcon
              aria-hidden
              className={cn(iconClass, "fill-current")}
            />
            <span className="truncate font-medium text-foreground">
              {model}
            </span>
          </Fact>
        )}
        <HeaderCost head={head} />
        <Fact className="max-md:hidden">
          <BotIcon aria-hidden className={iconClass} />
          <span className="truncate">
            {run.agentId} <span className="num">#{run.number}</span>
          </span>
        </Fact>
      </span>
      <ChevronDownIcon
        aria-hidden
        className="size-3 shrink-0 transition-transform duration-200 ease-out group-data-panel-open/facts:rotate-180"
      />
    </CollapsibleTrigger>
  )
}

function Cell({
  label,
  value,
  children,
  className,
  ...props
}: {
  label: string
  value: React.ReactNode
  children?: React.ReactNode
} & React.ComponentProps<"div">) {
  return (
    <div className={cn("min-w-0", className)} {...props}>
      <dt className="text-xs tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="text-ui leading-5 font-medium">{value}</dd>
      {children}
    </div>
  )
}

function Note({ className, ...props }: React.ComponentProps<"dd">) {
  return (
    <dd
      className={cn(
        "mt-px text-xs leading-snug text-muted-foreground",
        className,
      )}
      {...props}
    />
  )
}

/** Every fact of the run, in a grid under the header row. */
export function RunDetailsPanel({
  run,
  head,
  context,
  link,
}: {
  run: ApiRun
  head: HeadLine
  /** The tokens of context, or null before the first model call. */
  context: number | null
  link: ResultLink | null
}) {
  const model = modelWords(head)
  const pick = run.modelPick
  return (
    <CollapsibleContent render={<div className={panelMotion} />}>
      <dl
        data-slot="run-details"
        className="mx-auto grid w-full max-w-3xl grid-cols-2 gap-x-3.5 gap-y-3 pt-1 pb-3.5 md:grid-cols-5 md:pl-7"
      >
        {(model !== null || pick !== null) && (
          <Cell
            label="Model"
            value={
              model === null
                ? "Not known yet"
                : head.effort === null
                  ? model
                  : `${model} effort`
            }
            className="col-span-full"
          >
            {pick !== null && (
              <>
                <Note data-slot="run-pick-reason">
                  {pick.reason}
                  {pick.overridden && " You changed the router's pick."}
                </Note>
                {/* The reason of a fallback already says the router failed. */}
                {!pick.fallback && (
                  <Note>Picked by the {modelName(pick.router)} router.</Note>
                )}
              </>
            )}
          </Cell>
        )}
        <Cell label={head.live ? "State" : "Result"} value={head.lead}>
          {link !== null && (
            <Note>
              <a
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm underline decoration-muted-foreground/50 underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {link.open}
                <span className="sr-only">, opens in a new tab</span>
              </a>
            </Note>
          )}
        </Cell>
        <Cell
          label="Time"
          value={<span className="num">{head.worked ?? "Not started"}</span>}
        >
          <Note className="num">{head.start}</Note>
        </Cell>
        <Cell label="Cost" value={<span className="num">{head.cost}</span>}>
          <Note>
            {run.pool === "plan"
              ? `At API prices, on ${head.pool}`
              : `On ${head.pool}`}
          </Note>
        </Cell>
        {context !== null && (
          <Cell
            label="Context"
            value={<span className="num">{formatCount(context)}</span>}
          >
            <Note>tokens</Note>
          </Cell>
        )}
        <Cell
          label="Agent"
          value={
            <Link
              to="/agents/$agentId"
              params={{ agentId: run.agentId }}
              className="rounded-sm underline decoration-muted-foreground/50 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {run.agentId}
            </Link>
          }
        >
          <Note className="num">Run #{run.number}</Note>
        </Cell>
      </dl>
    </CollapsibleContent>
  )
}
