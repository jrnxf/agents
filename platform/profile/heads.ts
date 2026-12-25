// The run profile at the head of the default branch, and its approval by
// the owner (docs/specs/run-profile/spec.md 3.2).
//
// The service reads the two profile files with git from its mirror, never
// from a workspace. It reads them when the owner opens the profile page,
// when the owner approves, and when a run fetches the head of the default
// branch. Each read is kept in `profile_heads`, so the sidebar can list a
// profile that waits.
//
// Only the owner approves, through the web app. No tool and no run reaches
// these functions. Approve sends the hash that the page showed, and the
// service reads the head again: when the head holds other content, it
// refuses, so the owner approves only what they read.

import {
  forgetProfileHead,
  profileHeadNames,
  recordProfileHead,
  waitingProfiles,
  type ProfileHeadState,
  type WaitingProfile,
} from "../db/profile-heads"
import {
  approveProfile,
  clearApprovedProfile,
  getApprovedProfile,
  listApprovedProfiles,
} from "../db/profiles"
import {
  LostRepositoryError,
  MissingCommitError,
  UnreadableFileError,
} from "../repo/mirror"
import {
  checkProfileFiles,
  PROFILE_FILE_MAX_BYTES,
  readProfile,
  type ProfileFiles,
  type ProfileRead,
} from "./load"
import { profileLimits, type RunProfile } from "./schema"

import type { Db } from "../db/pool"
import type {
  ApiProfileStatus,
  RepositoryProfileResponse,
} from "../http/api-types"
import type { Mirrors } from "../repo/mirror"
import type { ProfileImages } from "./image"

/** Why the service refused an approval. */
export class ProfileApprovalError extends Error {
  override name = "ProfileApprovalError"
  constructor(
    /** `changed`: the head holds other content than the page showed. */
    readonly code: "changed" | "refused",
    message: string,
  ) {
    super(message)
  }
}

export type ProfileHeads = {
  /** Reads the head of the default branch, for the profile page. */
  view(
    repository: string,
    signal?: AbortSignal,
  ): Promise<RepositoryProfileResponse>
  /**
   * Approves the content with this hash. Throws a ProfileApprovalError when
   * the head holds other content, or content that fails a check.
   */
  approve(
    repository: string,
    hash: string,
    signal?: AbortSignal,
  ): Promise<RepositoryProfileResponse>
  /**
   * Approves the removal of the profile files: the approval with this
   * hash ends, so runs use the platform defaults. Throws a
   * ProfileApprovalError when the head holds profile files again, or the
   * approved profile is not this one any more.
   */
  remove(
    repository: string,
    approvedHash: string,
    signal?: AbortSignal,
  ): Promise<RepositoryProfileResponse>
  /**
   * A run fetched this head commit. The service reads the profile at it in
   * the background, so the sidebar shows a change. Never throws.
   */
  seen(repository: string, commit: string): void
  /**
   * The profiles that wait for the owner, for Needs you: head profiles that
   * are not approved or fail a check, and approved profiles that no longer
   * fit the pool.
   */
  waiting(): Promise<WaitingProfile[]>
}

/**
 * The reasons why the pool refuses a profile (spec 3.4): its memory must
 * fit in SANDBOX_MEMORY_TOTAL_MB, or its runs could never start.
 */
export function poolProblems(profile: RunProfile, poolMb: number): string[] {
  const { memoryMb } = profileLimits(profile)
  return memoryMb > poolMb
    ? [
        `limits.memoryMb: ${memoryMb} MB is over the memory of all sandboxes together, ${poolMb} MB (SANDBOX_MEMORY_TOTAL_MB). Lower it, or raise the setting of the host first`,
      ]
    : []
}

type Listener = () => void
const listeners = new Set<Listener>()

/**
 * Tells each open tab that a profile started or stopped waiting: the live
 * stream of /api/events sends a `profiles` frame.
 */
export function publishProfileChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      console.error(`A profile change listener failed: ${text}`)
    }
  }
}

/** Listens to the profile changes until the returned function runs. */
export function subscribeProfileChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function createProfileHeads(deps: {
  db: Db
  mirrors: Pick<Mirrors, "head" | "files" | "exists">
  /** SANDBOX_MEMORY_TOTAL_MB. */
  poolMb: number
  /**
   * The profile images (3.6). With them, an approval starts the build of
   * the image, so the next run need not wait for it.
   */
  images?: Pick<ProfileImages, "ensure">
  log?: (message: string) => void
}): ProfileHeads {
  const { db, mirrors, poolMb, images, log = () => undefined } = deps

  // The build at an approval (3.6). The owner does not wait for it: a run
  // that starts during the build waits for the same build, and a failed
  // build is built again at the next run start, which shows the failure.
  function buildImage(repository: string, hash: string, files: ProfileFiles) {
    if (images === undefined || files.containerfile === null) return
    const { containerfile } = files
    void images.ensure({ repository, hash, containerfile }).then(
      (result) => {
        if (result.ok) {
          log(
            `The image ${result.image} of the run profile ${hash} of ${repository} is ready (${result.how}).`,
          )
        } else {
          log(
            `The image of the run profile ${hash} of ${repository} did not build at its approval: ${result.reason}`,
          )
        }
      },
      (error: unknown) => {
        log(
          `The image of the run profile ${hash} of ${repository} did not build at its approval: ${error instanceof Error ? error.message : String(error)}`,
        )
      },
    )
  }

  // The profile at one commit, with the pool check. A file that the mirror
  // does not read (a link, a folder, a file over the limit) makes the
  // profile invalid. Any other failure, such as a lost mirror, throws.
  async function readAt(
    repository: string,
    commit: string,
    signal: AbortSignal | undefined,
  ): Promise<ProfileRead> {
    let read: ProfileRead
    const exists = mirrors.exists?.bind(mirrors)
    const options = signal === undefined ? {} : { signal }
    try {
      read = await readProfile(
        (paths) =>
          mirrors.files(repository, commit, paths, {
            maxBytes: PROFILE_FILE_MAX_BYTES,
            ...options,
          }),
        exists && ((paths) => exists(repository, commit, paths, options)),
      )
    } catch (error) {
      if (!(error instanceof UnreadableFileError)) throw error
      return {
        kind: "invalid",
        reasons: [error.message],
        files: null,
        hash: null,
      }
    }
    if (read.kind !== "valid") return read
    const pool = poolProblems(read.profile, poolMb)
    return pool.length === 0
      ? read
      : { kind: "invalid", reasons: pool, files: read.files, hash: read.hash }
  }

  async function record(
    repository: string,
    commit: string,
    read: ProfileRead,
    readAt: Date,
  ): Promise<void> {
    const state: ProfileHeadState = read.kind
    const changed = await recordProfileHead(db, {
      repository,
      commit,
      state,
      hash: read.kind === "none" ? null : read.hash,
      readAt,
    })
    if (changed) publishProfileChange()
  }

  async function readHead(repository: string, signal: AbortSignal | undefined) {
    const started = new Date()
    const commit = await mirrors
      .head(repository, signal)
      .catch(async (error: unknown) => {
        // The App lost the repository: its row leaves Needs you, as no
        // read can end the wait any more.
        if (
          error instanceof LostRepositoryError &&
          (await forgetProfileHead(db, repository))
        ) {
          publishProfileChange()
        }
        throw error
      })
    const read = await readAt(repository, commit, signal)
    await record(repository, commit, read, started)
    return { commit, read }
  }

  async function viewOf(
    repository: string,
    commit: string,
    read: ProfileRead,
  ): Promise<RepositoryProfileResponse> {
    const approved = await getApprovedProfile(db, repository)
    const approvedCheck =
      approved === null
        ? null
        : checkProfileFiles({
            fileName: approved.fileName,
            profile: approved.profile,
            containerfile: approved.containerfile,
          })
    const approvedLimits =
      approvedCheck?.kind === "valid"
        ? profileLimits(approvedCheck.profile)
        : null
    // No file on the default branch, with an approval: runs keep the
    // approved profile until the owner approves the removal (choice 7).
    const status: ApiProfileStatus =
      read.kind === "none"
        ? approved === null
          ? "none"
          : "removed"
        : approved !== null && read.hash === approved.hash
          ? "approved"
          : approved !== null
            ? "changed"
            : "waits"
    return {
      repository,
      commit,
      status,
      head:
        read.kind === "none"
          ? null
          : read.kind === "valid"
            ? {
                files: read.files,
                hash: read.hash,
                limits: profileLimits(read.profile),
                check: (read.profile.check ?? []).map((step) => step.name),
                problems: [],
              }
            : {
                files: read.files,
                hash: read.hash,
                limits: null,
                check: [],
                problems: read.reasons,
              },
      approved:
        approved === null
          ? null
          : {
              files: {
                fileName: approved.fileName,
                profile: approved.profile,
                containerfile: approved.containerfile,
              },
              hash: approved.hash,
              approvedAt: approved.approvedAt.toISOString(),
              limits: approvedLimits,
              overPool:
                approvedLimits !== null && approvedLimits.memoryMb > poolMb,
            },
      canApprove:
        read.kind === "valid" && (status === "changed" || status === "waits"),
      poolMb,
    }
  }

  return {
    async view(repository, signal) {
      const { commit, read } = await readHead(repository, signal)
      return viewOf(repository, commit, read)
    },

    async approve(repository, hash, signal) {
      const { commit, read } = await readHead(repository, signal)
      if (read.kind === "none" || read.hash !== hash) {
        throw new ProfileApprovalError(
          "changed",
          "The profile on the default branch changed after the page showed it. Read the new content, then approve it.",
        )
      }
      if (read.kind !== "valid") {
        throw new ProfileApprovalError(
          "refused",
          `The service refuses this profile: ${read.reasons.join(". ")}`,
        )
      }
      await approveProfile(db, {
        repository,
        hash,
        files: read.files,
        approvedBy: "owner",
      })
      // The head is the same, but it no longer waits.
      publishProfileChange()
      log(`The owner approved the run profile ${hash} of ${repository}.`)
      buildImage(repository, hash, read.files)
      return viewOf(repository, commit, read)
    },

    async remove(repository, approvedHash, signal) {
      const { commit, read } = await readHead(repository, signal)
      if (read.kind !== "none") {
        throw new ProfileApprovalError(
          "changed",
          "The default branch has profile files again. Read them, then approve them.",
        )
      }
      if (!(await clearApprovedProfile(db, repository, approvedHash))) {
        throw new ProfileApprovalError(
          "changed",
          "The approved profile changed after the page showed it. Read the page again.",
        )
      }
      // The head is the same, but it no longer waits.
      publishProfileChange()
      log(
        `The owner approved the removal of the run profile ${approvedHash} of ${repository}. Its runs use the platform defaults.`,
      )
      return viewOf(repository, commit, read)
    },

    seen(repository, commit) {
      const started = new Date()
      void readAt(repository, commit, undefined)
        .then((read) => record(repository, commit, read, started))
        .catch((error: unknown) => {
          // The mirror can lose the commit to a newer fetch. The next run or
          // page read looks again.
          if (error instanceof MissingCommitError) return
          const text = error instanceof Error ? error.message : String(error)
          log(`The read of the run profile of ${repository} failed: ${text}`)
        })
    },

    async waiting() {
      const [heads, approved, names] = await Promise.all([
        waitingProfiles(db),
        listApprovedProfiles(db),
        profileHeadNames(db),
      ])
      const listed = new Set(heads.map((row) => row.repository.toLowerCase()))
      // An approved profile that the pool refuses now, as after a lower
      // SANDBOX_MEMORY_TOTAL_MB: its runs cannot start until the owner acts.
      const overPool = approved.flatMap((profile): WaitingProfile[] => {
        if (listed.has(profile.repository)) return []
        const check = checkProfileFiles(profile)
        if (check.kind !== "valid") return []
        if (poolProblems(check.profile, poolMb).length === 0) return []
        return [
          {
            repository: names.get(profile.repository) ?? profile.repository,
            state: "invalid",
            changed: true,
            since: profile.currentSince,
          },
        ]
      })
      return [...heads, ...overPool].toSorted(
        (a, b) => b.since.getTime() - a.since.getTime(),
      )
    },
  }
}
