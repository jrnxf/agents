// The loader of the run profile (docs/specs/run-profile/spec.md 3.1, 3.2).
//
// The service reads the profile files of a repository with git from its
// mirror, at the head of the default branch or at the commit of a push event,
// never from a workspace. The caller passes a reader of files at that
// commit. The loader reads the files, checks them and hashes them. The hash
// is what the owner approves.

import { createHash } from "node:crypto"

import { containerfileProblems } from "./containerfile"
import { profileProblems, type RunProfile } from "./schema"

/** The folder of the profile files in a repository. */
export const PROFILE_DIR = ".tiller"

export const PROFILE_FILE_NAMES = ["profile.jsonc", "profile.json"] as const
export type ProfileFileName = (typeof PROFILE_FILE_NAMES)[number]

export const CONTAINERFILE_NAME = "Containerfile"

// The largest profile file and image file that the service reads. No data
// supports 64 KiB: the first profile of the spec is under 2 KiB, and a page
// must show the whole text.
export const PROFILE_FILE_MAX_BYTES = 64 * 1024

export const TWO_PROFILE_FILES_ERROR = `Two profile files in ${PROFILE_DIR}/: keep one`

/**
 * The folder of the profile files before the rename (the tiller identifiers
 * spec, section 5.8). The loader never reads a byte there. Only when
 * `.tiller/` has no profile file does it ask whether an entry is there, so a
 * repository that has not moved its folder gets a reason that names the
 * move, not "no profile".
 */
export const OLD_PROFILE_DIR = ".agents"

// A profile with no image file keeps its hash after the move, because the
// hash does not cover the folder. An image file must change its base line,
// so its hash changes.
export const MOVE_PROFILE_ERROR = `The profile files are in ${OLD_PROFILE_DIR}/, and tiller reads only ${PROFILE_DIR}/: move them to ${PROFILE_DIR}/. A profile with an image file also needs TILLER_BASE and a new approval.`

/**
 * The bytes of files of the repository at the commit that the caller reads,
 * by their paths from the root, in the order of `paths`: null when the
 * commit has no such file.
 */
export type ReadRepositoryFiles = (
  paths: readonly string[],
) => Promise<(Uint8Array | null)[]>

/**
 * Whether the commit that the caller reads has an entry at each path, in
 * the order of `paths`: a file, a link, a folder or a submodule. It reads
 * no bytes, so no entry makes it throw.
 */
export type RepositoryPathsExist = (
  paths: readonly string[],
) => Promise<boolean[]>

/** The text of the profile files, as the `profiles` table keeps it. */
export type ProfileFiles = {
  fileName: ProfileFileName
  profile: string
  /** Null when the repository has no image file. */
  containerfile: string | null
}

export type ProfileRead =
  /** No profile file: the run gets the base image and the defaults. */
  | { kind: "none" }
  /**
   * Files that fail a check. The page shows the reasons and no Approve, and
   * a run treats the profile as one that waits for approval. `files` and
   * `hash` are null when the files cannot be told apart (two profile files)
   * or read as text.
   */
  | {
      kind: "invalid"
      reasons: string[]
      files: ProfileFiles | null
      hash: string | null
    }
  | { kind: "valid"; profile: RunProfile; files: ProfileFiles; hash: string }

/**
 * Reads, checks and hashes the profile files of one commit. `exists` asks
 * about the folder before the rename, and only when `.tiller/` has no file.
 * With none, the loader does not ask, and that folder does not count.
 */
export async function readProfile(
  read: ReadRepositoryFiles,
  exists?: RepositoryPathsExist,
): Promise<ProfileRead> {
  const names = [...PROFILE_FILE_NAMES, CONTAINERFILE_NAME]
  const [jsonc = null, json = null, image = null] = await read(
    names.map((name) => `${PROFILE_DIR}/${name}`),
  )
  if (jsonc !== null && json !== null) {
    return {
      kind: "invalid",
      reasons: [TWO_PROFILE_FILES_ERROR],
      files: null,
      hash: null,
    }
  }
  const found: [ProfileFileName, Uint8Array] | null =
    jsonc !== null
      ? ["profile.jsonc", jsonc]
      : json !== null
        ? ["profile.json", json]
        : null
  if (found === null) {
    if (image === null) {
      const old =
        exists === undefined
          ? []
          : await exists(names.map((name) => `${OLD_PROFILE_DIR}/${name}`))
      if (!old.includes(true)) return { kind: "none" }
      return {
        kind: "invalid",
        reasons: [MOVE_PROFILE_ERROR],
        files: null,
        hash: null,
      }
    }
    return {
      kind: "invalid",
      reasons: [
        `${PROFILE_DIR}/${CONTAINERFILE_NAME} needs a profile file: add ${PROFILE_DIR}/profile.jsonc`,
      ],
      files: null,
      hash: null,
    }
  }
  const [fileName, bytes] = found
  const profile = utf8(bytes)
  const containerfile = image === null ? null : utf8(image)
  if (profile === undefined || containerfile === undefined) {
    return {
      kind: "invalid",
      reasons: ["A profile file is not UTF-8 text"],
      files: null,
      hash: null,
    }
  }
  return checkProfileFiles({ fileName, profile, containerfile })
}

/**
 * Checks the text of the profile files. A run reads its approved profile
 * from the `profiles` table with this, never from git again.
 */
export function checkProfileFiles(files: ProfileFiles): ProfileRead {
  const hash = profileHash(files)
  const reasons: string[] = []
  let value: unknown
  try {
    value = Bun.JSONC.parse(files.profile)
  } catch (error) {
    reasons.push(
      `${PROFILE_DIR}/${files.fileName} is not valid JSONC: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const parsed = reasons.length === 0 ? profileProblems(value) : null
  if (parsed !== null) {
    reasons.push(
      ...parsed.reasons.map(
        (reason) => `${PROFILE_DIR}/${files.fileName}: ${reason}`,
      ),
    )
  }
  if (files.containerfile !== null) {
    reasons.push(
      ...containerfileProblems(files.containerfile).map(
        (reason) => `${PROFILE_DIR}/${CONTAINERFILE_NAME}: ${reason}`,
      ),
    )
  }
  if (!parsed?.profile || reasons.length > 0) {
    return { kind: "invalid", reasons, files, hash }
  }
  return { kind: "valid", profile: parsed.profile, files, hash }
}

/**
 * The hash that an approval pins: SHA-256 of the name of the profile file,
 * its bytes, "Containerfile" and the bytes of the image file, with a zero
 * byte between each two. A missing image file hashes as empty bytes. So a
 * rename of the profile file with the same bytes asks for a new approval.
 */
export function profileHash(files: ProfileFiles): string {
  const zero = new Uint8Array([0])
  return createHash("sha256")
    .update(files.fileName)
    .update(zero)
    .update(files.profile, "utf8")
    .update(zero)
    .update(CONTAINERFILE_NAME)
    .update(zero)
    .update(files.containerfile ?? "", "utf8")
    .digest("hex")
}

// The text of UTF-8 bytes, with a byte order mark kept, so that the text
// gives the same bytes again. Undefined for bytes that are not UTF-8: the
// table keeps text, and a hash of other bytes would not match it. Undefined
// too for a zero byte: a Postgres text column refuses it, and the hash puts
// one between the files.
function utf8(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    )
  } catch {
    return undefined
  }
}
