// The skills of a repository (interactive session spec 5.4): the name and the
// description of each `.claude/skills/<name>/SKILL.md`. The files come from a
// repository that the service does not trust, so each read has a cap, and
// the parser of the front matter builds plain data only.

import { builtinCommands } from "../runs/slash"

export type Skill = { name: string; description: string }

/** The caps of spec 8. No data supports them. */
export const skillLimits = {
  /** The most skills in one list. */
  count: 100,
  /** The largest `SKILL.md` that the service reads. */
  fileBytes: 64 * 1024,
  /** The largest front matter that the service parses. */
  frontMatterBytes: 4 * 1024,
  /** The Agent Skills format (spec 3.2). */
  descriptionChars: 1024,
}

/** The folder of the skills in a repository. */
export const skillsDir = ".claude/skills"

/** A skill name of the Agent Skills format: 1 to 64 of a-z, 0-9 and `-`. */
const skillName = /^[a-z0-9-]{1,64}$/

/**
 * True when a folder of `.claude/skills` can hold a skill of the list: its
 * name is a skill name, and not the name of a built-in command of `claude`.
 */
export function canList(folder: string): boolean {
  return skillName.test(folder) && !builtinCommands.has(folder)
}

// The block between a first line `---` and the next line `---`.
const frontMatter = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/

/**
 * The skill of one `SKILL.md`, or null when the list leaves it out: no front
 * matter, front matter over its cap or not a YAML map, a `name` that is not
 * the name of its folder, a description that is not text or is too long, or
 * `user-invocable: false`, which `claude` does not run from a slash. A file
 * with no `name` takes the name of its folder, as `claude` does.
 */
export function parseSkill(folder: string, bytes: Uint8Array): Skill | null {
  if (!canList(folder) || bytes.byteLength > skillLimits.fileBytes) return null
  // The decoder drops a byte order mark.
  const text = new TextDecoder().decode(bytes)
  const match = frontMatter.exec(text)
  if (match === null) return null
  const yaml = match[1] ?? ""
  if (new TextEncoder().encode(yaml).byteLength > skillLimits.frontMatterBytes)
    return null
  let data: unknown
  try {
    // Bun's parser makes plain objects, arrays and scalars only. It runs no
    // tag, and it refuses a document of too many aliases.
    data = Bun.YAML.parse(yaml)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null
  }
  const field = (key: string): unknown =>
    Object.hasOwn(data, key)
      ? (data as Record<string, unknown>)[key]
      : undefined
  const name = field("name") ?? folder
  if (name !== folder) return null
  const description = field("description") ?? ""
  if (
    typeof description !== "string" ||
    description.length > skillLimits.descriptionChars
  ) {
    return null
  }
  if (field("user-invocable") === false) return null
  return { name: folder, description: description.trim() }
}
