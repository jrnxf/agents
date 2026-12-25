import { CircleAlertIcon, RefreshCwIcon } from "lucide-react"
import * as React from "react"

import {
  fileViews,
  limitRows,
  profileOnPage,
  statusWords,
  type FileView,
} from "@/api/profile-view"
import {
  useApproveProfile,
  useRemoveProfile,
  useSuspenseProfile,
} from "@/api/queries"
import { sinceLabel } from "@/api/repository-view"
import { DiffCounts, DiffLineRow } from "@/components/chat/diff-block"
import { PageHeader, SectionLabel } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { RepositoryProfileResponse } from "@platform/http/api-types"

/** The frame of the page, which the skeleton shares. */
export const profilePane = "min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8"
export const profileColumn = "flex max-w-3xl flex-col gap-6"
export const profileCard = "mt-2 rounded-xl border bg-card"

const fileStateWords: Record<FileView["state"], string | null> = {
  new: null,
  same: "approved",
  changed: null,
  removed: "removed",
}

/** One file of the head, in full, with the lines that changed marked. */
function ProfileFile({ file }: { file: FileView }) {
  const note = fileStateWords[file.state]
  return (
    <CodeBlock data-slot="profile-file" data-state={file.state} size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>{file.path}</CodeBlockTitle>
        <CodeBlockActions>
          {note !== null && (
            <span className="text-xs text-muted-foreground">{note}</span>
          )}
          {file.diff !== null && (
            <DiffCounts
              view={{ path: file.path, ...file.diff }}
              className="text-xs"
            />
          )}
          {file.state !== "removed" && (
            <CodeBlockCopyButton
              value={file.text}
              aria-label={`Copy ${file.path}`}
            />
          )}
        </CodeBlockActions>
      </CodeBlockHeader>
      {file.diff === null ? (
        <CodeBlockContent lineNumbers>{file.text}</CodeBlockContent>
      ) : (
        <CodeBlockContent lineNumbers>
          {file.diff.lines.map((line, index) => (
            <DiffLineRow key={index} line={line} />
          ))}
        </CodeBlockContent>
      )}
    </CodeBlock>
  )
}

/** The line under the status: the head commit and the last approval. */
function statusNote(profile: RepositoryProfileResponse, minute: number) {
  const head = `Head ${profile.commit.slice(0, 7)} of the default branch`
  return profile.approved === null
    ? `${head}. No profile approved yet.`
    : `${head}. Approved ${sinceLabel(profile.approved.approvedAt, minute)} ago.`
}

function ApproveButton({
  profile,
  stale,
}: {
  profile: RepositoryProfileResponse
  /** True when the head changed under the page: Approve waits for a read. */
  stale: boolean
}) {
  const approve = useApproveProfile(profile.repository)
  const remove = useRemoveProfile(profile.repository)
  // A removal approves the end of the approval that the page showed.
  const removal = profile.status === "removed"
  const action = removal ? remove : approve
  const hash = removal
    ? (profile.approved?.hash ?? null)
    : profile.canApprove
      ? (profile.head?.hash ?? null)
      : null
  if (hash === null) return null
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        data-slot={removal ? "profile-remove" : "profile-approve"}
        size="sm"
        disabled={action.isPending || stale}
        onClick={() => action.mutate(hash)}
      >
        {action.isPending && <Spinner />}
        {removal ? "Approve removal" : "Approve"}
      </Button>
      {action.isError && (
        <p
          role="alert"
          data-slot="profile-approve-error"
          className="max-w-72 text-right text-xs text-destructive"
        >
          {action.error.message}
        </p>
      )}
    </div>
  )
}

/**
 * The run profile page of a repository (run profile spec 3.2): the state
 * of the profile at the head of the default branch, its limits against the
 * approved ones, and the full text of both files with the lines that
 * changed since the approval. Approve sends the hash of what the page
 * shows. A profile that fails a check, or asks for more memory than the
 * pool has, shows its problems and no Approve.
 */
export function RepositoryProfileScreen({
  repository,
}: {
  repository: string
}) {
  const { data: latest } = useSuspenseProfile(repository)
  // The read that the owner sees. A `profiles` frame reads the head again,
  // and a new head must not replace the text under the owner's eyes.
  const [kept, setKept] = React.useState(latest)
  const { profile, newer } = profileOnPage(kept, latest)
  const minute = useMinute()
  const files = React.useMemo(() => fileViews(profile), [profile])
  const head = profile.head
  const headLimits = head?.limits ?? null
  const limits =
    headLimits === null
      ? []
      : limitRows(headLimits, profile.approved?.limits ?? null)
  return (
    <div data-screen="profile" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Run profile" sub={profile.repository} />
      <div className={profilePane}>
        <div className={profileColumn}>
          <section>
            <SectionLabel>State</SectionLabel>
            <div className={profileCard}>
              <div className="flex flex-wrap items-start gap-x-4 gap-y-2 px-3.5 py-3">
                <div className="min-w-0 grow basis-48">
                  <p
                    data-slot="profile-status"
                    data-status={profile.status}
                    className="text-ui font-medium"
                  >
                    {statusWords[profile.status]}
                  </p>
                  <p className="text-xs text-muted-foreground num">
                    {statusNote(profile, minute)}
                  </p>
                </div>
                <ApproveButton profile={profile} stale={newer !== null} />
              </div>
              {newer !== null && (
                <div
                  role="status"
                  data-slot="profile-stale"
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-3.5 py-3 text-xs"
                >
                  <div className="min-w-0 grow basis-48">
                    <p className="font-medium text-attn">The profile changed</p>
                    <p className="text-muted-foreground">
                      The default branch has new content. Read it before you
                      approve.
                    </p>
                  </div>
                  <Button
                    data-slot="profile-show-new"
                    size="sm"
                    variant="outline"
                    onClick={() => setKept(newer)}
                  >
                    <RefreshCwIcon />
                    Show the new content
                  </Button>
                </div>
              )}
              {head !== null && head.problems.length > 0 && (
                <ProblemList
                  slot="profile-problems"
                  lead="The service cannot approve this profile:"
                  problems={head.problems}
                />
              )}
              {profile.approved?.overPool === true && (
                <ProblemList
                  slot="profile-over-pool"
                  lead="The approved profile does not fit the pool:"
                  problems={[
                    `Its runs ask for ${profile.approved.limits?.memoryMb ?? 0} MB, and all sandboxes together have ${profile.poolMb} MB (SANDBOX_MEMORY_TOTAL_MB). Its runs cannot start.`,
                  ]}
                />
              )}
              {profile.status === "none" && (
                <p className="border-t px-3.5 py-3 text-xs text-muted-foreground">
                  The default branch has no .tiller/profile.jsonc. Runs use the
                  default sandbox.
                </p>
              )}
              {profile.status === "removed" && profile.approved !== null && (
                <p
                  data-slot="profile-removed"
                  className="border-t px-3.5 py-3 text-xs text-muted-foreground"
                >
                  The default branch has no .tiller/
                  {profile.approved.files.fileName}. Runs still use the approved
                  profile. Approve the removal to run in the default sandbox,
                  with no profile image and no check.
                </p>
              )}
            </div>
          </section>
          {limits.length > 0 && (
            <section>
              <SectionLabel>Limits</SectionLabel>
              <dl
                data-slot="profile-limits"
                className={cn(profileCard, "text-ui")}
              >
                {limits.map((row) => (
                  <div
                    key={row.key}
                    className="flex items-baseline gap-4 px-3.5 py-2 not-first:border-t"
                  >
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd className="ml-auto flex items-baseline gap-2 num">
                      {row.was !== null && (
                        <span className="text-xs text-muted-foreground line-through">
                          {row.was}
                        </span>
                      )}
                      <span className={cn(row.was !== null && "font-medium")}>
                        {row.value}
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          {head !== null && head.check.length > 0 && (
            <section>
              <SectionLabel count={head.check.length}>Check</SectionLabel>
              <ol
                data-slot="profile-check"
                className={cn(profileCard, "text-ui")}
              >
                {head.check.map((name, index) => (
                  <li
                    key={`${index}-${name}`}
                    className="flex items-baseline gap-3 px-3.5 py-2 not-first:border-t"
                  >
                    <span className="w-4 text-xs text-muted-foreground num">
                      {index + 1}
                    </span>
                    <span className="font-mono text-xs">{name}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {files.length > 0 && (
            <section className="flex flex-col gap-2">
              <SectionLabel>Files</SectionLabel>
              {files.map((file) => (
                <ProfileFile key={file.path} file={file} />
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

function ProblemList({
  slot,
  lead,
  problems,
}: {
  slot: string
  lead: string
  problems: string[]
}) {
  return (
    <div
      role="alert"
      data-slot={slot}
      className="flex gap-2 border-t px-3.5 py-3 text-xs text-destructive"
    >
      <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{lead}</p>
        <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4 wrap-break-word">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}
