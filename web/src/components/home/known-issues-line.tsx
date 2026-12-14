import { useSuspenseQuery } from "@tanstack/react-query"
// The line of Known issues in the rail of Home (findings spec 5.8): how many
// findings are open, with a link to the screen. With none it is absent.
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"

import { knownIssuesLine } from "@/api/findings-view"
import { findingCountsQuery } from "@/api/queries"
import { Dot } from "@/components/home/parts"

export function KnownIssuesLine() {
  const { data: counts } = useSuspenseQuery({
    ...findingCountsQuery,
    refetchInterval: 60_000,
  })
  const line = knownIssuesLine(counts)
  if (line === null) return null
  return (
    <Link
      to="/known-issues"
      data-section="known-issues"
      className="-my-1 inline-flex h-7 items-center gap-2 justify-self-start rounded-md px-2 text-ui text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 @min-[1100px]/home:px-3"
    >
      <Dot kind="warn" />
      <span className="num">{line}</span>
      <ChevronRightIcon aria-hidden className="size-3" />
    </Link>
  )
}
