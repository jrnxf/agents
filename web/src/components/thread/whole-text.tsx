// "Show the whole output" (thread protocol issue 15): the runner cuts a
// string over the entry limit and keeps the whole string in a file (issue
// 08). The action reads the file from the source of the thread, and the
// part shows the whole text in place of the cut one.
import {
  wholeFiles,
  withWholeText,
  type StreamStep,
} from "@jrnxf/agents/chat/client"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { CallDetail } from "@/components/chat/call-detail"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

export type WholeText = {
  /** The whole text of each file, once it came. Null before. */
  texts: ReadonlyMap<string, string> | null
  /** The row under the part: the action, the skeleton or the failure. Null for none. */
  action: React.ReactNode
}

/**
 * The whole texts of the files of one cut part. `files` is null when the
 * part has no cut, or a cut with no file: then there is no action. The ids
 * name the bytes (a hash), so a text never changes: it stays in the cache.
 */
export function useWholeText(
  files: readonly string[] | null,
  label: string,
): WholeText {
  const actions = useThreadActions()
  const [asked, setAsked] = React.useState(false)
  const client = actions?.client ?? null
  const query = useQuery({
    queryKey: [
      "protocol",
      "attachment",
      actions?.threadId ?? null,
      files?.join(",") ?? "",
    ],
    queryFn: async ({ signal }) => {
      if (client === null || files === null) return new Map<string, string>()
      const texts = await Promise.all(
        files.map((file) => client.attachmentText(file, signal)),
      )
      return new Map(files.map((file, index) => [file, texts[index] ?? ""]))
    },
    enabled: asked && client !== null && files !== null,
    staleTime: Infinity,
    retry: false,
  })
  if (client === null || files === null) return { texts: null, action: null }
  if (query.isSuccess) return { texts: query.data, action: null }
  // A retry keeps the error status while it fetches: it shows the skeleton.
  if (query.isError && !query.isFetching) {
    return {
      texts: null,
      action: (
        <p
          data-slot="whole-text-failed"
          role="alert"
          className="flex h-6 items-center gap-2 text-xs text-destructive"
        >
          <span className="min-w-0 truncate">
            The whole text did not load. {query.error.message}
          </span>
          <span className="text-foreground">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </span>
        </p>
      ),
    }
  }
  if (asked) {
    // A line of text in the place of the action, at its height, so nothing
    // under it moves when the text comes.
    return {
      texts: null,
      action: (
        <div
          data-slot="whole-text-loading"
          className="flex h-6 items-center px-2"
        >
          <Skeleton className="h-3 w-48" />
        </div>
      ),
    }
  }
  return {
    texts: null,
    action: (
      <div className="flex h-6 items-center text-muted-foreground">
        <Button
          data-slot="whole-text-show"
          size="xs"
          variant="ghost"
          onClick={() => setAsked(true)}
        >
          {label}
        </Button>
      </div>
    ),
  }
}

/**
 * What a call of the thread sent and got, as the run page shows it. A cut
 * input or output has an action under it that shows its whole text.
 */
export function ThreadCallDetail({ step: stored }: { step: StreamStep }) {
  const output = useWholeText(
    wholeFiles(stored, "output"),
    "Show the whole output",
  )
  const input = useWholeText(
    wholeFiles(stored, "input"),
    "Show the whole input",
  )
  let step = stored
  if (output.texts !== null) step = withWholeText(step, "output", output.texts)
  if (input.texts !== null) step = withWholeText(step, "input", input.texts)
  return (
    <div className="flex flex-col gap-1">
      <CallDetail step={step} />
      {input.action}
      {output.action}
    </div>
  )
}
