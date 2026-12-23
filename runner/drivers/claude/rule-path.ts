// A path as the pattern of an `Edit` rule of Claude Code. Its own module, so
// the rules of the data folder (`driver.ts`) and of the places that run
// code later (`later-run.ts`) share it with no import loop.

/** The characters that a rule of Claude Code reads as a glob. */
export const GLOB = /[*?[\]\\]/

/**
 * A path as the pattern of a rule. Claude Code reads an `Edit` rule as a
 * gitignore pattern, and gives it to the Bash sandbox as a glob, so a glob
 * character in the last folder would change what the rule names: a folder
 * `d[x]` would stay writable. A backslash escape holds for the Write tool
 * but not for the sandbox, so each such character becomes `?`, which both
 * read as one character (live runs of Claude Code 2.1.332: the Write tool,
 * a `touch` and a `mv` of the folder were all refused). The rule then also
 * covers a path that differs only in that character. A glob character above
 * the last folder must be refused by the caller (`globAbove`).
 */
export function rulePath(path: string): string {
  return path.replace(new RegExp(GLOB.source, "g"), "?")
}

/**
 * Whether a folder above the last part of the path has a glob character.
 * Such a folder stays free to move: in a live run of Claude Code 2.1.332,
 * sandboxed Bash moved `d[x]` past the rule `d?x?/runner/**`.
 */
export function globAbove(path: string): boolean {
  return path
    .split("/")
    .slice(0, -1)
    .some((segment) => GLOB.test(segment))
}
