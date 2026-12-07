import { CheckIcon, TriangleAlertIcon } from "lucide-react"

import { useRepositoryWorkflows } from "@/api/queries"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * One line under the network line (M4 6.15, S12): the workflows of the
 * repository that may run with secrets on a pull request of the agent. The
 * count shows in the line, and the files in a popover. The scan is a text
 * match, so the line says "may". It never blocks a start. Each state has the
 * height of the network line, so the form does not move when it loads.
 */
export function WorkflowLine({ repository }: { repository: string }) {
  const workflows = useRepositoryWorkflows(repository)

  if (workflows.isPending) return <WorkflowLineSkeleton />
  if (workflows.isError) {
    return (
      <div className="flex h-6 min-w-0 items-center justify-between gap-2 text-xs leading-5 text-muted-foreground">
        <p className="truncate">
          <span className="font-medium text-foreground">Workflows:</span> GitHub
          did not answer the check.
        </p>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-me-2"
          disabled={workflows.isFetching}
          onClick={() => void workflows.refetch()}
        >
          Try again
        </Button>
      </div>
    )
  }
  const files = workflows.data
  if (files.length === 0) {
    return (
      <p
        data-workflows="clear"
        className="flex h-6 min-w-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground"
      >
        <CheckIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">
          <span className="font-medium text-foreground">Workflows:</span> no
          secret on a pull request.
        </span>
      </p>
    )
  }
  const [first, ...rest] = files
  const noun = files.length === 1 ? "workflow" : "workflows"
  return (
    <div
      data-workflows="warn"
      className="flex h-6 min-w-0 items-center justify-between gap-2 text-xs leading-5 text-attn"
    >
      <p className="flex min-w-0 items-center gap-1.5">
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">
          <span className="font-medium">Workflows:</span>{" "}
          <span className="num">{files.length}</span> may use secrets on a pull
          request.
        </span>
      </p>
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={100}
          closeDelay={150}
          render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="-me-2 max-w-40"
            />
          }
        >
          <span className="truncate font-mono text-foreground">{first}</span>
          {rest.length > 0 && (
            <span className="shrink-0 font-mono text-foreground num">
              +{rest.length}
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)]">
          <PopoverHeader>
            <PopoverTitle>
              <span className="num">{files.length}</span> {noun} of{" "}
              <span className="font-mono">{repository}</span> may run with
              secrets on a pull request
            </PopoverTitle>
            <PopoverDescription>
              A pull request of the agent starts them before you review it. The
              start is not blocked.
            </PopoverDescription>
          </PopoverHeader>
          {/* The border sits outside the fade, so only the rows fade. */}
          <div className="overflow-hidden rounded-md border">
            <ul
              // A list that scrolls must take the keyboard focus.
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region
              tabIndex={0}
              aria-label="Workflow files"
              className="max-h-40 scroll-fade-y scrollbar-thin divide-y overflow-y-auto overscroll-contain font-mono text-xs leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              {files.map((file) => (
                <li key={file} className="truncate px-2.5 py-1">
                  {file}
                </li>
              ))}
            </ul>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** The place of the workflow line while it loads. */
export function WorkflowLineSkeleton() {
  return (
    <div className="flex h-6 items-center">
      <Skeleton className="h-3.5 w-48" />
    </div>
  )
}
