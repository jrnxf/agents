// The run profiles that wait for the owner, as rows of the "Needs you"
// filter (desktop shell spec 5.10). A profile is no thread, so each row
// opens the profile page of its repository, where the owner approves it.
import { type ProfileWait } from "@jrnxf/tiller/chat/client"
import { Link } from "@tanstack/react-router"
import { FileCogIcon } from "lucide-react"

import { RepoMark } from "@/components/repo-mark"
import { repositoryParams } from "@/lib/repository-params"

/** The keyboard mark id of a profile row: no thread id looks like it. */
export function profileMark(wait: ProfileWait): string {
  return `profile:${wait.repository.toLowerCase()}`
}

/** What the owner does for the profile, in the words of run profile spec 3.7. */
function waitText(wait: ProfileWait): string {
  switch (wait.state) {
    case "invalid":
      return "The profile fails a check"
    case "removed":
      return "The profile file is gone. Approve the removal"
    case "valid":
      return wait.changed
        ? "The profile changed and waits for approval"
        : "The profile waits for approval"
  }
}

export function ProfileWaitRows({
  waits,
  mark = null,
  onOpen,
  onNavigate,
}: {
  waits: readonly ProfileWait[]
  /** The keyboard mark of the full list (profileMark of a row), or null. */
  mark?: string | null
  /** In the full list: a plain click opens the row as Enter does. */
  onOpen?: (id: string) => void
  /** Runs after a click on a row: the sheet closes. */
  onNavigate?: () => void
}) {
  if (waits.length === 0) return null
  return (
    <ul data-slot="profile-waits" className="flex shrink-0 flex-col gap-0.5">
      {waits.map((wait) => (
        <li key={wait.repository}>
          <Link
            to="/repositories/$owner/$name"
            params={repositoryParams(wait.repository)}
            onClick={(event) => {
              const plain =
                event.button === 0 &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              if (onOpen !== undefined && plain) {
                event.preventDefault()
                onOpen(profileMark(wait))
                return
              }
              onNavigate?.()
            }}
            data-slot="profile-wait-row"
            data-repository={wait.repository}
            data-mark={profileMark(wait)}
            data-marked={mark === profileMark(wait) || undefined}
            className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex h-4 min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
              <FileCogIcon aria-hidden className="size-[11px] shrink-0" />
              <span className="meta-size">Run profile</span>
            </span>
            <span className="flex h-5 min-w-0 items-center gap-1.5">
              <RepoMark label={wait.repository} repository={wait.repository} />
              <span className="truncate text-ui text-foreground">
                {wait.repository}
              </span>
            </span>
            <span
              data-slot="owner-line"
              className="truncate text-xs leading-4 text-soft-foreground"
            >
              {waitText(wait)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
