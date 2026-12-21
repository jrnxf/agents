// The Repositories section of Settings (needs-you sidebar, decision 7): one
// row for each repository that a thread names, with its mark, the upload
// of the owner and a link to its run profile. An upload wins over an icon
// file of the repository.
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import {
  repositoryMarksQuery,
  useDeleteRepositoryMark,
  useUploadRepositoryMark,
} from "@/api/queries"
import { RepoMark } from "@/components/repo-mark"
import { SettingRow } from "@/components/settings-row"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

import type { ApiRepositoryMark } from "@platform/http/api-types"

/** The formats and the size that the service takes. */
const ACCEPT = "image/png,image/jpeg,image/webp"
const MAX_BYTES = 256 * 1024

/** What the mark of a repository shows now. */
function sourceLine(mark: ApiRepositoryMark): string {
  if (mark.version === null)
    return "Two letters. Upload an image to replace them."
  if (mark.source === "upload") return "Your upload."
  return `From ${mark.path ?? "the repository"}.`
}

function RepositoryRow({ mark }: { mark: ApiRepositoryMark }) {
  const input = React.useRef<HTMLInputElement>(null)
  const upload = useUploadRepositoryMark()
  const remove = useDeleteRepositoryMark()
  const [problem, setProblem] = React.useState<string | null>(null)
  const name = mark.repository.split("/").at(-1) ?? mark.repository
  const owner = mark.repository.split("/")[0] ?? ""
  const busy = upload.isPending || remove.isPending

  function pick(file: File | undefined) {
    if (file === undefined) return
    if (file.size > MAX_BYTES) {
      setProblem("The image is over 256KB.")
      return
    }
    setProblem(null)
    upload.mutate(
      { repository: mark.repository, file },
      { onError: (error) => setProblem(error.message) },
    )
  }

  return (
    <SettingRow
      data-repository={mark.repository}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <RepoMark label={mark.repository} repository={mark.repository} />
          <span className="min-w-0 truncate">{mark.repository}</span>
        </span>
      }
      description={
        problem === null ? (
          sourceLine(mark)
        ) : (
          <span className="text-destructive">{problem}</span>
        )
      }
    >
      <div className="flex items-center gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={
            <Link to="/repositories/$owner/$name" params={{ owner, name }} />
          }
        >
          Run profile
        </Button>
        {mark.source === "upload" && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setProblem(null)
              remove.mutate(mark.repository, {
                onError: (error) => setProblem(error.message),
              })
            }}
          >
            Remove
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {mark.source === "upload" ? "Replace" : "Upload"}
        </Button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          hidden
          aria-label={`The mark of ${mark.repository}`}
          onChange={(event) => {
            pick(event.target.files?.[0])
            // The same file again is a new pick.
            event.target.value = ""
          }}
        />
      </div>
    </SettingRow>
  )
}

/** Two rows in the shape of a repository row, while the list loads. */
function RepositoryRowsSkeleton() {
  return (
    <>
      {[0, 1].map((index) => (
        <div
          key={index}
          className="flex items-center gap-4 px-3.5 py-3 not-first:border-t"
        >
          <div className="flex min-w-0 grow flex-col gap-1">
            <div className="flex h-5 items-center gap-2">
              <Skeleton className="size-4" />
              <Skeleton className="h-3 w-40" />
            </div>
            <div className="flex h-4 items-center">
              <Skeleton className="h-2.5 w-56" />
            </div>
          </div>
          <Skeleton className="h-7 w-16" />
        </div>
      ))}
    </>
  )
}

/** The rows of the Repositories section. */
export function RepositoryMarksSetting() {
  const { data, isPending, isError } = useQuery(repositoryMarksQuery)
  if (isPending) return <RepositoryRowsSkeleton />
  if (isError) {
    return (
      <p className="px-3.5 py-3 text-xs text-muted-foreground">
        The repositories did not load. Reload the page to try again.
      </p>
    )
  }
  if (data.length === 0) {
    return (
      <p className="px-3.5 py-3 text-xs text-muted-foreground">
        No thread names a repository yet.
      </p>
    )
  }
  return (
    <>
      {data.map((mark) => (
        <RepositoryRow key={mark.repository} mark={mark} />
      ))}
    </>
  )
}
