// The Known issues screen (findings spec 5.8): every finding of every
// agent, open first. The header holds the state views, the body the kind
// and repository filters and one list for each state. A row opens the
// panel of its finding. The filters and the open panel live in the URL.
import * as React from "react"

import {
  filterOptions,
  findingGroups,
  findingViews,
  viewCounts,
  type FilterOption,
  type FindingFilter,
  type FindingSearch,
  type FindingView,
} from "@/api/findings-view"
import { useSuspenseFindings } from "@/api/queries"
import {
  FINDING_GROUPS,
  FindingLine,
  FindingPanel,
  findingList,
} from "@/components/known-issues"
import { PageHeader, SectionLabel } from "@/components/page"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useMinute } from "@/hooks/use-minute"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/** The body of the screen. Its width moves the buttons of a row. */
export const issuesBody =
  "@container/issues min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8"

const viewTab =
  "inline-flex h-6.5 shrink-0 items-center gap-1.5 rounded-md border border-transparent px-2.5 text-ui whitespace-nowrap text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none aria-pressed:border-border aria-pressed:bg-selected aria-pressed:text-foreground"

/** The state views, as the views of the run feed. */
export function FindingViews({
  view,
  counts,
  onView,
}: {
  view: FindingView
  /** With none the tabs show no count, as in a skeleton. */
  counts?: Record<FindingView, number>
  /** With none the tabs only show, as in a skeleton. */
  onView?: (view: FindingView) => void
}) {
  return (
    <div
      role="group"
      aria-label="States"
      className="no-scrollbar flex min-w-0 flex-1 scroll-fade-x items-center gap-0.5 overflow-x-auto"
    >
      {findingViews.map((item) => (
        <button
          key={item.view}
          type="button"
          data-view={item.view}
          aria-pressed={view === item.view}
          disabled={onView === undefined}
          onClick={() => onView?.(item.view)}
          className={viewTab}
        >
          {item.label}
          <span className="text-xs text-muted-foreground num">
            {counts?.[item.view] ?? ""}
          </span>
        </button>
      ))}
    </div>
  )
}

const ALL = "all"

function FilterSelect({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string
  all: string
  value: string | null
  options: FilterOption[]
  onChange: (value: string | null) => void
}) {
  // A value from the URL that no finding holds still shows, with 0.
  const shown =
    value === null || options.some((option) => option.value === value)
      ? options
      : [...options, { value, label: value, count: 0 }]
  const labels = new Map(shown.map((option) => [option.value, option.label]))
  return (
    <Select
      value={value ?? ALL}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next === ALL ? null : next)
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className="max-w-64 min-w-0">
        <SelectValue>
          {(picked: string) =>
            picked === ALL ? all : (labels.get(picked) ?? picked)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent width="content" align="start">
        <SelectItem value={ALL}>{all}</SelectItem>
        {shown.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className="truncate">{option.label}</span>
            <span className="ml-auto pl-3 text-xs text-muted-foreground num">
              {option.count}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The words of an empty list, for the view and the filters. */
function emptyWords(filter: FindingFilter): string {
  const narrowed = filter.kind !== null || filter.repository !== null
  if (narrowed) return "No finding matches these filters."
  if (filter.view === "fixed") return "No finding is fixed."
  if (filter.view === "known") return "No finding is known."
  if (filter.view === "open") return "No finding is open."
  return "No agent has reported a finding."
}

export function KnownIssuesScreen({
  filter,
  findingId,
  onSearch,
}: {
  filter: FindingFilter
  /** The finding of the open panel. */
  findingId: string | null
  onSearch: (next: FindingSearch) => void
}) {
  const { data } = useSuspenseFindings()
  const now = useMinute()
  const groups = findingGroups(data.findings, filter, now)
  const options = filterOptions(data.findings, filter)
  const shape = groups.map((group) => [group.label, group.rows.length])
  React.useEffect(() => {
    remember(FINDING_GROUPS, shape)
  })
  const searchOf = (next: Partial<FindingFilter>, finding = findingId) => {
    const merged = { ...filter, ...next }
    const search: FindingSearch = {}
    if (merged.view !== "active") search.view = merged.view
    if (merged.kind !== null) search.kind = merged.kind
    if (merged.repository !== null) search.repository = merged.repository
    if (finding !== null) search.finding = finding
    return search
  }
  const open = data.findings.find((finding) => finding.id === findingId) ?? null
  return (
    <div data-screen="known-issues" className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Known issues"
        toolbar={
          <FindingViews
            view={filter.view}
            counts={viewCounts(data.counts)}
            onView={(view) => onSearch(searchOf({ view }))}
          />
        }
      />
      <div className={issuesBody}>
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect
            label="Kind"
            all="All kinds"
            value={filter.kind}
            options={options.kinds}
            onChange={(kind) => onSearch(searchOf({ kind }))}
          />
          <FilterSelect
            label="Repository"
            all="All repositories"
            value={filter.repository}
            options={options.repositories}
            onChange={(repository) => onSearch(searchOf({ repository }))}
          />
        </div>
        {groups.length === 0 && (
          <p
            data-section="no-findings"
            className={cn(
              findingList,
              "mt-5 px-3.5 py-5 text-ui leading-5 text-muted-foreground",
            )}
          >
            {emptyWords(filter)}
          </p>
        )}
        {groups.map((group) => (
          <section
            key={group.state}
            data-section={group.state}
            className="mt-5"
          >
            <SectionLabel count={group.rows.length}>{group.label}</SectionLabel>
            <div className={findingList}>
              {group.rows.map((row) => (
                <FindingLine
                  key={row.id}
                  row={row}
                  onOpen={(id) => onSearch(searchOf({}, id))}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
      <FindingPanel
        finding={open}
        onClose={() => onSearch(searchOf({}, null))}
      />
    </div>
  )
}
