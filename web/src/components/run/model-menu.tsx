import { modelLabel } from "@jrnxf/agents/chat/client"
// The model and effort menu of the composer (interactive session spec 5.6).
// It lists the models and efforts that the agent allows and returns a pick.
// The parent keeps the pick and sends it with the start, the follow-up or the
// retry.
import { ChevronDownIcon } from "lucide-react"

import { useSuspenseListedAgent } from "@/api/queries"
import { DEFAULT_EFFORT, type RunPick } from "@/api/run-pick"
import { formatCost } from "@/api/view"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { cn } from "@/lib/utils"

import type { Effort } from "@platform/http/api-types"

export type ModelMenuProps = {
  agentId: string
  value: RunPick
  onChange: (pick: RunPick) => void
  /**
   * The menu of a live run. A pick there applies to the next follow-up, so
   * the label says so (spec 5.6).
   */
  next?: boolean
  /**
   * The effort of the run that the menu continues. A follow-up or a retry
   * with no pick keeps it, so the menu marks it, not the default of claude.
   * Null: the run sent none, so the next one uses the default too.
   */
  keeps?: Effort | null
  className?: string
}

/**
 * The trigger shows the pick as "Opus 5.5 · high". The menu keeps open on a
 * pick, so the owner can pick a model and an effort in one visit. An agent
 * placeholder starts no run, so it shows no menu.
 */
export function ModelMenu({
  agentId,
  value,
  onChange,
  next = false,
  keeps = null,
  className,
}: ModelMenuProps) {
  const { data: agent } = useSuspenseListedAgent(agentId)
  if (agent?.kind !== "agent") return null
  // With no effort, claude uses medium. Show it only when the agent allows
  // it, so the trigger never names an effort that the menu does not list.
  const effort =
    value.effort ??
    (agent.efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : null)
  const maxUsd = agent.workspace?.limits.maxUsd
  // The effort that the next run uses when the owner picks none.
  const unpicked = keeps ?? DEFAULT_EFFORT

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <InputGroupButton
            size="xs"
            aria-label="Model and effort"
            className={cn(
              "min-w-0 gap-1 text-muted-foreground data-popup-open:bg-muted data-popup-open:text-foreground",
              className,
            )}
          />
        }
      >
        <span className="truncate">
          {modelLabel(value.model)}
          {effort !== null && ` · ${effort}`}
        </span>
        <ChevronDownIcon className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {next ? "Model, from the next follow-up" : "Model"}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value.model}
            onValueChange={(model: string) => onChange({ ...value, model })}
          >
            {agent.models.map((model) => (
              <DropdownMenuRadioItem key={model} value={model} title={model}>
                {modelLabel(model)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={effort ?? ""}
            onValueChange={(picked: Effort) =>
              onChange({ ...value, effort: picked })
            }
          >
            {agent.efforts.map((level) => (
              <DropdownMenuRadioItem key={level} value={level}>
                {level}
                {level === unpicked && (
                  <span className="text-muted-foreground">
                    {keeps === null ? "(default)" : "(this run)"}
                  </span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {maxUsd !== undefined && (
          <>
            <DropdownMenuSeparator />
            <p className="px-1.5 py-1 text-[0.6875rem] leading-4 text-muted-foreground">
              The run keeps the spend cap of the agent: {formatCost(maxUsd)}.
            </p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
