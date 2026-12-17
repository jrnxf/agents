// The checks of the image file of a profile, `.agents/Containerfile`
// (docs/specs/run-profile/spec.md 3.1). The service checks the text before a
// build:
//
// - Its first two instructions are `ARG AGENTS_BASE` and `FROM ${AGENTS_BASE}`,
//   so the build always starts from the base image that the service passes.
// - It has one stage, and no COPY and no ADD: the build gets an empty folder
//   as its context, so the two profile files are all that the approval covers.
// - It does not set `LABEL agents.*`, USER, ENTRYPOINT or CMD, so the labels
//   and the setup of the base reach the run untouched.
//
// The parse is stricter than the one of the builder. It refuses a parser
// directive (`# escape=` can change the line continuation, `# syntax=` names
// another frontend), and it looks at every line, also inside a heredoc or a
// continued line, for a refused instruction. A false refusal costs one edit
// of the file. A missed instruction would change the image of every run.

const BASE_ARG = "AGENTS_BASE"

// The instructions that the file may not hold anywhere.
const refused: Record<string, string> = {
  COPY: "COPY is not allowed: the build has an empty context. Download a file in a RUN step with a checksum",
  ADD: "ADD is not allowed: the build has an empty context. Download a file in a RUN step with a checksum",
  USER: "USER is not allowed: the run sets the user of the base image",
  ENTRYPOINT: "ENTRYPOINT is not allowed: the run sets the command",
  CMD: "CMD is not allowed: the run sets the command",
  ONBUILD: "ONBUILD is not allowed",
}

type Instruction = { line: number; keyword: string; args: string }

/** The reasons why the service refuses to build the image file, or none. */
export function containerfileProblems(text: string): string[] {
  const reasons: string[] = []
  const lines = text.split(/\r?\n/)

  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (
      /^#\s*[a-z]+\s*=/i.test(line) &&
      isBeforeFirstInstruction(lines, index)
    ) {
      reasons.push(
        `line ${index + 1}: a parser directive is not allowed (${line})`,
      )
    }
    const keyword = /^([A-Za-z]+)(\s|$)/.exec(line)?.[1]?.toUpperCase()
    if (keyword === undefined) continue
    const reason = refused[keyword]
    if (reason !== undefined) reasons.push(`line ${index + 1}: ${reason}`)
    if (keyword === "LABEL" && /(^|[\s"'])agents\./i.test(line.slice(5))) {
      reasons.push(
        `line ${index + 1}: a label agents.* is not allowed: the labels of the base image must reach the run`,
      )
    }
  }

  const instructions = parse(lines)
  const [first, second] = instructions
  if (first?.keyword !== "ARG" || first.args !== BASE_ARG) {
    reasons.push(
      `The first instruction must be "ARG ${BASE_ARG}", with no default value`,
    )
  }
  if (
    second?.keyword !== "FROM" ||
    (second.args !== `\${${BASE_ARG}}` && second.args !== `$${BASE_ARG}`)
  ) {
    reasons.push(`The second instruction must be "FROM \${${BASE_ARG}}"`)
  }
  for (const from of instructions
    .slice(2)
    .filter((i) => i.keyword === "FROM")) {
    reasons.push(
      `line ${from.line}: a second FROM is not allowed: the image file has one stage`,
    )
  }
  return reasons
}

function isBeforeFirstInstruction(lines: string[], index: number): boolean {
  return lines
    .slice(0, index)
    .every((line) => line.trim() === "" || line.trim().startsWith("#"))
}

// The instructions of the file: a line that ends with a backslash goes on in the next
// line, and a comment or an empty line inside it is left out, as the builder
// does.
function parse(lines: string[]): Instruction[] {
  const instructions: Instruction[] = []
  let current: { line: number; text: string } | null = null
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim()
    if (line === "" || line.startsWith("#")) continue
    const continues = line.endsWith("\\")
    const part = continues ? line.slice(0, -1) : line
    current =
      current === null
        ? { line: index + 1, text: part }
        : { line: current.line, text: `${current.text} ${part}` }
    if (continues) continue
    instructions.push(instruction(current.line, current.text))
    current = null
  }
  if (current !== null)
    instructions.push(instruction(current.line, current.text))
  return instructions
}

function instruction(line: number, raw: string): Instruction {
  const text = raw.trim()
  const space = text.search(/\s/)
  return {
    line,
    keyword: (space === -1 ? text : text.slice(0, space)).toUpperCase(),
    args: space === -1 ? "" : text.slice(space).trim().replace(/\s+/g, " "),
  }
}
