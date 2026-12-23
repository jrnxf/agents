import { Select as SelectPrimitive } from "@base-ui/react/select"
import { modelLabel } from "@jrnxf/agents/chat/client"

// The controls of a model pick (model pick spec 10): the model and effort
// selects of the start form, and the quiet select of an approval row.
import { samePick, shortModel, type ModelEffort } from "@/api/model-pick-view"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"

import type { Effort } from "@platform/http/api-types"

/** The grey mark of the router's pick in an open select. Never a badge. */
function RouterMark() {
  return (
    <span className="ml-auto self-center pl-3 text-xs text-muted-foreground">
      router's pick
    </span>
  )
}

/** The model select and the effort select of the start form, side by side. */
export function PickSelects({
  models,
  efforts,
  value,
  picked,
  onChange,
  className,
}: {
  /** From the weakest to the strongest. */
  models: readonly string[]
  efforts: readonly Effort[]
  value: ModelEffort
  /** The router's pick. Null before the router answers, or when it failed. */
  picked: ModelEffort | null
  onChange: (pick: ModelEffort) => void
  className?: string
}) {
  return (
    <div className={cn("flex min-w-0 gap-2", className)}>
      <Select
        value={value.model}
        onValueChange={(model) => {
          if (typeof model === "string") onChange({ ...value, model })
        }}
      >
        {/* Base UI Select.Label names the trigger, and the shown text is its
            value: a screen reader says "Model, Opus 5.5", each word once. A
            name that held the value too read it twice. The heading over the
            selects shows the word, so the label stays hidden: the trigger
            still takes its name, and the page reads no stray "Model". */}
        <SelectPrimitive.Label className="hidden">Model</SelectPrimitive.Label>
        <SelectTrigger className="min-w-0 flex-1">
          <SelectValue>{(id: string) => modelLabel(id)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>Model</SelectLabel>
            {models.map((model) => (
              <SelectItem key={model} value={model}>
                {modelLabel(model)}
                {model === picked?.model && <RouterMark />}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <Select
        value={value.effort}
        onValueChange={(effort) => {
          const level = efforts.find((e) => e === effort)
          if (level !== undefined) onChange({ ...value, effort: level })
        }}
      >
        <SelectPrimitive.Label className="hidden">Effort</SelectPrimitive.Label>
        <SelectTrigger className="w-28 flex-none">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>Effort</SelectLabel>
            {efforts.map((effort) => (
              <SelectItem key={effort} value={effort}>
                {effort}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}

// The efforts that an approval row offers for each model. The router's pick
// and the current value always show, also at xhigh or max.
const rowEfforts: readonly Effort[] = ["low", "medium", "high"]

const keyOf = (pick: ModelEffort) => `${pick.model}|${pick.effort}`

/**
 * The pick of one ticket, as a small borderless select that reads as grey
 * text until the owner changes it.
 */
export function InlinePick({
  models,
  efforts,
  value,
  picked,
  onChange,
  label,
}: {
  /** From the weakest to the strongest. */
  models: readonly string[]
  efforts: readonly Effort[]
  value: ModelEffort
  picked: ModelEffort
  onChange: (pick: ModelEffort) => void
  label: string
}) {
  const changed = !samePick(value, picked)
  const choices = models.map((m) => ({
    model: m,
    efforts: efforts.filter(
      (e) =>
        rowEfforts.includes(e) ||
        samePick({ model: m, effort: e }, picked) ||
        samePick({ model: m, effort: e }, value),
    ),
  }))
  return (
    <Select
      value={keyOf(value)}
      onValueChange={(key) => {
        for (const choice of choices) {
          for (const effort of choice.efforts) {
            const pick = { model: choice.model, effort }
            if (keyOf(pick) === key) onChange(pick)
          }
        }
      }}
    >
      <SelectTrigger
        size="sm"
        variant="quiet"
        aria-label={label}
        data-changed={changed || undefined}
        className="flex-none"
      >
        <SelectValue>
          {() => `${shortModel(value.model)} · ${value.effort}`}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} width="content">
        {choices.map((choice) => (
          <SelectGroup key={choice.model}>
            <SelectLabel>{modelLabel(choice.model)}</SelectLabel>
            {choice.efforts.map((effort) => {
              const pick = { model: choice.model, effort }
              return (
                <SelectItem key={effort} value={keyOf(pick)}>
                  {effort}
                  {samePick(pick, picked) && <RouterMark />}
                </SelectItem>
              )
            })}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  )
}
