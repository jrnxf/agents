// The rows of the Repositories screen, from the thread list and the three
// reads of the host (desktop shell spec 5.12 and 5.13). The screen and the
// count of its Workspace row both call `useRepositoryRows`, so the count is
// the number of rows that the screen shows (issue 22).
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import {
  repositoryImagesQuery,
  repositoryMarksQuery,
  sidebarQuery,
} from "@/api/queries"
import { repositoryRows, type RepositoryRow } from "@/api/workspace-view"
import { useThreadListSnapshot } from "@/app/thread-list"
import { readsHost } from "@/lib/shell"

import type { ApiProfileImage } from "@platform/http/api-types"

const NO_WAITS: ReadonlySet<string> = new Set()

export type RepositoryRowsView = {
  rows: RepositoryRow[]
  /**
   * The thread list and each read of the host settled (an answer or a
   * failure), so the rows do not grow after this. With no host, the
   * thread list alone.
   */
  settled: boolean
  /** The marks failed: the rows may miss a repository. */
  marksFailed: boolean
  /** The lowercase repositories whose run profile waits for the owner. */
  waits: ReadonlySet<string>
  /** The image of each lowercase repository. Undefined until it answers. */
  images: Record<string, ApiProfileImage> | undefined
  imagesFailed: boolean
}

export function useRepositoryRows(): RepositoryRowsView {
  const snapshot = useThreadListSnapshot()
  const marks = useQuery({ ...repositoryMarksQuery, enabled: readsHost })
  const images = useQuery({ ...repositoryImagesQuery, enabled: readsHost })
  const waitList = useQuery({
    ...sidebarQuery,
    enabled: readsHost,
    select: (sidebar) =>
      sidebar.profiles.map((need) => need.repository.toLowerCase()),
  })
  const waits = React.useMemo(
    () => (waitList.data === undefined ? NO_WAITS : new Set(waitList.data)),
    [waitList.data],
  )
  const rows = React.useMemo(
    () =>
      repositoryRows(snapshot.groups, {
        marks: (marks.data ?? []).map((mark) => mark.repository),
        images: Object.keys(images.data ?? {}),
        waits: [...waits],
      }),
    [snapshot.groups, marks.data, images.data, waits],
  )
  // A read that is disabled stays pending, so with no host only the list
  // counts.
  const hostSettled =
    !readsHost || (!marks.isPending && !images.isPending && !waitList.isPending)
  return {
    rows,
    settled: snapshot.loaded && hostSettled,
    marksFailed: readsHost && marks.isError,
    waits,
    images: images.data,
    imagesFailed: images.isError,
  }
}
