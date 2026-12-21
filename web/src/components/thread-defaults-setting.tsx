import { modelLabel } from "@jrnxf/agents/chat/client"
// The defaults of a new thread on the Settings page: the model, the effort
// and the agent that the composer of the new thread page opens on.
import * as React from "react"

import { textAgents } from "@/api/new-thread-view"
import { useAgents } from "@/api/queries"
import { SettingRow } from "@/components/settings-row"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { readsHost } from "@/lib/shell"
import {
  AUTO,
  setThreadDefault,
  useThreadDefaults,
  type ThreadDefaults,
} from "@/lib/thread-defaults"

import type { Effort } from "@platform/http/api-types"

const LAST = "last"

type Option = { value: string; label: string; mono?: boolean }

function DefaultSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: readonly Option[]
  onChange: (value: string) => void
}) {
  const labels = new Map(options.map((o) => [o.value, o.label]))
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next)
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className="max-w-56 min-w-0">
        <SelectValue>
          {(picked: string) =>
            picked === LAST ? "Last used" : (labels.get(picked) ?? picked)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent width="content" align="end">
        <SelectItem value={LAST}>Last used</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className={option.mono ? "font-mono text-xs" : undefined}>
              {option.label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const pick =
  <K extends keyof ThreadDefaults>(key: K) =>
  (value: string) =>
    setThreadDefault(key, value as ThreadDefaults[K])

/** The rows of the "New threads" section. */
export function ThreadDefaultsSetting() {
  const set = useThreadDefaults()
  // The options come with the agents. Until then, each row shows what is set.
  // The shell reads no host (desktop shell spec 5.4), so it shows what is set.
  const { data: entries = [] } = useAgents(readsHost)
  const agents = React.useMemo(() => textAgents(entries), [entries])
  const models = React.useMemo(() => {
    const ids = new Set(agents.flatMap((a) => a.models))
    const options: Option[] = [...ids].map((id) => ({
      value: id,
      label: modelLabel(id),
    }))
    return agents.some((a) => a.modelPick)
      ? [{ value: AUTO, label: "Auto" }, ...options]
      : options
  }, [agents])
  const efforts = React.useMemo(() => {
    const levels = new Set<Effort>(agents.flatMap((a) => a.efforts))
    return [...levels].map((level) => ({
      value: level,
      label: level.charAt(0).toUpperCase() + level.slice(1),
    }))
  }, [agents])
  return (
    <>
      <SettingRow
        data-slot="default-model-setting"
        title="Model"
        description="A new thread opens on it, when its agent allows it."
      >
        <DefaultSelect
          label="Model"
          value={set.model}
          options={models}
          onChange={pick("model")}
        />
      </SettingRow>
      <SettingRow
        title="Effort"
        description="With Auto, the router picks the effort too."
      >
        <DefaultSelect
          label="Effort"
          value={set.effort}
          options={efforts}
          onChange={pick("effort")}
        />
      </SettingRow>
      <SettingRow
        title="Agent"
        description="The agent of the box, until you pick another."
      >
        <DefaultSelect
          label="Agent"
          value={set.agent}
          options={agents.map((a) => ({
            value: a.id,
            label: a.id,
            mono: true,
          }))}
          onChange={pick("agent")}
        />
      </SettingRow>
    </>
  )
}
