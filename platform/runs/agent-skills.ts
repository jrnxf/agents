// The skills of the agent project (decision 0004). An agent names them in
// `workspace.skills`. The registry reads each one from `skills/<name>/` beside
// the agents folder once, at its load. At the start of each sandbox run, the
// files go into the volume as one local plugin named `shared`, and `claude`
// gets its path with the SDK option `plugins`. So a run calls a skill as
// `shared:<name>`, and the work tree of the repository gets no file.

import { lstat, readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { skillNamePattern } from "../define/ids"
import { parseSkillFile, skillLimits, type SkillFile } from "../repo/skills"
import { WORK } from "../sandbox/paths"

import type { Sandbox } from "../sandbox/types"

/** One file of a skill, by its path in the folder of the skill. */
export type AgentSkillFile = Readonly<{ path: string; bytes: Uint8Array }>

/** A skill of the agent project, as the registry read it. */
export type AgentSkill = Readonly<
  SkillFile & { files: readonly AgentSkillFile[] }
>

/** The name of the plugin, and so the prefix of each skill in `claude`. */
export const pluginName = "shared"

/**
 * The caps of one skill. `SKILL.md` has the cap of a skill of a repository
 * (`skillLimits.fileBytes`). No data supports the two caps below. They keep
 * a large folder, such as one with a `node_modules`, out of each volume.
 */
export const agentSkillLimits = {
  files: 40,
  bytes: 512 * 1024,
}

/** The folder of the skills of an agent project, beside its agents folder. */
export function skillsFolderOf(agentsFolder: string): string {
  return join(agentsFolder, "..", "skills")
}

/**
 * Reads the skill `name` from `skillsFolder`. Throws with the reason when the
 * folder or its `SKILL.md` is absent, `SKILL.md` is not a valid skill, an
 * entry is a symbolic link, not a plain file or executable, or the skill
 * passes a cap. A reason names a path in the project, never a path on the
 * host.
 */
export async function readAgentSkill(
  skillsFolder: string,
  name: string,
): Promise<AgentSkill> {
  if (!skillNamePattern.test(name)) {
    throw new Error(`${JSON.stringify(name)} is not a skill name`)
  }
  const root = join(skillsFolder, name)
  const where = `skills/${name}`
  const files: AgentSkillFile[] = []
  let total = 0
  // Each entry by lstat, so a link is never followed, and a size is checked
  // before the read.
  const visit = async (path: string): Promise<void> => {
    const shown = path === "" ? where : `${where}/${path}`
    const full = path === "" ? root : join(root, path)
    let info
    try {
      info = await lstat(full)
    } catch {
      throw new Error(`${shown} cannot be read`)
    }
    if (info.isSymbolicLink()) throw new Error(`${shown} is a symbolic link`)
    if (info.isDirectory()) {
      let entries
      try {
        entries = await readdir(full)
      } catch {
        throw new Error(`${shown} cannot be read`)
      }
      for (const entry of entries.toSorted((a, b) => a.localeCompare(b))) {
        await visit(path === "" ? entry : `${path}/${entry}`)
      }
      return
    }
    if (path === "") throw new Error(`${where} is not a folder`)
    if (!info.isFile()) throw new Error(`${shown} is not a plain file`)
    // The volume gets each file with the default mode, so a script would
    // lose its executable bit there. The skill runs it with `sh` or `bun`.
    if ((info.mode & 0o111) !== 0) {
      throw new Error(
        `${shown} is executable, and the sandbox does not keep the mode: make it a plain file, and run it with sh or bun`,
      )
    }
    if (files.length === agentSkillLimits.files) {
      throw new Error(`${where} has more than ${agentSkillLimits.files} files`)
    }
    total += info.size
    if (total > agentSkillLimits.bytes) {
      throw new Error(
        `${where} is larger than ${agentSkillLimits.bytes / 1024} KiB`,
      )
    }
    let bytes
    try {
      bytes = new Uint8Array(await readFile(full))
    } catch {
      throw new Error(`${shown} cannot be read`)
    }
    files.push(Object.freeze({ path, bytes }))
  }
  try {
    await lstat(root)
  } catch {
    throw new Error(`the folder ${where} does not exist`)
  }
  await visit("")

  const main = files.find((file) => file.path === "SKILL.md")
  if (main === undefined) throw new Error(`${where}/SKILL.md does not exist`)
  if (main.bytes.byteLength > skillLimits.fileBytes) {
    throw new Error(
      `${where}/SKILL.md is larger than ${skillLimits.fileBytes / 1024} KiB`,
    )
  }
  const skill = parseSkillFile(name, main.bytes)
  if (skill === null) {
    throw new Error(
      `${where}/SKILL.md is not a valid skill: it needs front matter with a description, and a name that is the name of its folder`,
    )
  }
  return Object.freeze({ ...skill, files: Object.freeze(files) })
}

/** The plugin of a run, as the runner passes it to `claude`. */
export type SkillPlugin = Readonly<{
  /** The folder of the plugin in the container. */
  path: string
  /** The names of its skills, without the prefix. */
  skills: readonly string[]
  /**
   * The names that the init frame of `claude` lists, with the prefix. A
   * skill with `user-invocable: false` loads, and the model sees it, but
   * `claude` 2.1.332 leaves it out of the init frame (a check, 2026-12-08).
   */
  listed: readonly string[]
}>

/** The folder in the volume that holds the plugins of the runs. */
export const pluginsFolder = `${WORK}/.agent-skills`

// The marker that the last write of a placement leaves. A folder with it
// holds the whole set.
const marker = ".complete"

/**
 * A hash of the names and the bytes of a set of skills. A follow-up copies
 * the volume of the run before it, so a changed set must get a new folder,
 * and a skill that the owner removed must not load from the old one.
 */
export function skillSetHash(skills: readonly AgentSkill[]): string {
  const hasher = new Bun.CryptoHasher("sha256")
  const encoder = new TextEncoder()
  for (const skill of skills.toSorted((a, b) => a.name.localeCompare(b.name))) {
    for (const file of skill.files) {
      hasher.update(
        encoder.encode(
          `${skill.name}\0${file.path}\0${file.bytes.byteLength}\0`,
        ),
      )
      hasher.update(file.bytes)
    }
  }
  return hasher.digest("hex").slice(0, 16)
}

/**
 * Writes the skills into the volume of a run as one plugin, and returns it.
 * A folder that a placement finished is kept as it is, so a resume costs one
 * read. Returns undefined for an empty set: the run then gets the options of
 * an agent with no skills.
 */
export async function placeAgentSkills(
  sandbox: Pick<Sandbox, "readFile" | "writeFile">,
  runId: string,
  skills: readonly AgentSkill[],
): Promise<SkillPlugin | undefined> {
  if (skills.length === 0) return undefined
  const path = `${pluginsFolder}/${skillSetHash(skills)}`
  const plugin: SkillPlugin = Object.freeze({
    path,
    skills: Object.freeze(skills.map((skill) => skill.name)),
    listed: Object.freeze(
      skills
        .filter((skill) => skill.userInvocable)
        .map((skill) => `${pluginName}:${skill.name}`),
    ),
  })
  if ((await sandbox.readFile(runId, `${path}/${marker}`)) !== undefined) {
    return plugin
  }
  const encoder = new TextEncoder()
  await sandbox.writeFile(
    runId,
    `${path}/.claude-plugin/plugin.json`,
    encoder.encode(`${JSON.stringify({ name: pluginName })}\n`),
  )
  for (const skill of skills) {
    for (const file of skill.files) {
      await sandbox.writeFile(
        runId,
        `${path}/skills/${skill.name}/${file.path}`,
        file.bytes,
      )
    }
  }
  await sandbox.writeFile(runId, `${path}/${marker}`, new Uint8Array())
  return plugin
}
