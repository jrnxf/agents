// The size limit of an entry on the screen (thread protocol issue 15): a
// test log of 300 KiB that the runner cut, with its whole text in a file,
// a text of the agent cut the same way, a query whose cut input has its
// whole text in a file, and an Edit whose cut input has no file (`file:
// null`, over the file limit). The thread takes files, so a long draft
// offers "Send as a file" here.
import {
  ago,
  block,
  call,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

export const ENTRY_LIMIT_ID = "6c2f8a41-d93e-4b7a-8e15-3a9c0f7b2d64"

/** The id of the file of the cut test log: a hash, as the runner names it. */
export const LOG_FILE =
  "9b3e5d7f1a2c4e6b8d0f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b"
const TEXT_FILE =
  "4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f"
const QUERY_FILE =
  "2c4e6b8d0f2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2c4e"

/** The size label of the cut line, as `sizeLabel` of `runner/thread/cut.ts`. */
function sizeLabel(bytes: number): string {
  return bytes < 999_500
    ? `${Math.round(bytes / 1000)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`
}

/**
 * A string as the runner cuts it: its start and its end, 6 parts to 1, with
 * the cut line between them. The text here is ASCII, so a character is a
 * byte.
 */
function cutText(whole: string, keep: number): string {
  const head = Math.round((keep * 6) / 7)
  const tail = keep - head
  const cut = whole.length - head - tail
  return `${whole.slice(0, head)}\n[… ${sizeLabel(cut)} cut …]\n${whole.slice(-tail)}`
}

function testLog(): string {
  const lines = ["bun test v1.3.4", ""]
  for (let index = 1; lines.join("\n").length < 300 * 1024; index++) {
    const name = String(index).padStart(4, "0")
    const ms = 3 + ((index * 37) % 400)
    lines.push(
      `(pass) tests/race/split-${name}.test.ts > keeps the split time [${ms}.00ms]`,
    )
  }
  lines.push(
    "",
    `${lines.length - 3} pass`,
    "0 fail",
    "Ran the tests in 48.20s",
  )
  return lines.join("\n")
}

function slowReport(): string {
  const lines = ["The slowest tests, by time:", ""]
  for (let index = 1; lines.join("\n").length < 90 * 1024; index++) {
    const name = String(index).padStart(4, "0")
    lines.push(`- \`tests/race/split-${name}.test.ts\` waits for the clock.`)
  }
  return lines.join("\n")
}

/** One statement that writes 600 split times, about 14 KiB. */
function splitsQuery(): string {
  const rows: string[] = []
  for (let index = 1; index <= 600; index++) {
    const rider = String(((index - 1) % 40) + 1).padStart(2, "0")
    const ms = 61_000 + ((index * 7919) % 9000)
    rows.push(`('rider-${rider}', ${Math.ceil(index / 40)}, ${ms})`)
  }
  return `INSERT INTO splits (rider, lap, ms) VALUES ${rows.join(", ")};`
}

/** The whole log of 300 KiB, in the file of its cut. */
export const LOG_TEXT = testLog()
const REPORT_TEXT = slowReport()
const QUERY_TEXT = splitsQuery()

const NEW_STRING = '{"rows": [\n\n[… 60 MB cut …]\n]}'

function withCut(line: Line, cut: Record<string, unknown>[]): Line {
  return { ...line, event: { ...line.event, cut } }
}

function cutLines(): Line[] {
  const test = call(
    "e1",
    1,
    "Bash",
    { command: "bun test" },
    ago(6, 40),
    ago(5, 50),
    cutText(LOG_TEXT, 4 * 1024),
  )
  const edit = call(
    "e1",
    3,
    "Edit",
    {
      file_path: "tests/fixtures/splits.json",
      old_string: "{}",
      new_string: NEW_STRING,
    },
    ago(5, 20),
    ago(5, 19),
    "The file was updated.",
  )
  const query = call(
    "e1",
    4,
    "mcp__race_db__query",
    { database: "race-timer", sql: cutText(QUERY_TEXT, 2 * 1024) },
    ago(5, 18),
    ago(5, 17),
    "600 rows written.",
  )
  const report = block(
    "e1",
    2,
    "text",
    // As large as a real cut: 48 KiB of the start and 8 KiB of the end.
    cutText(REPORT_TEXT, 56 * 1024),
    ago(5, 40),
    ago(5, 30),
  )
  return [
    ...test.map((line) =>
      line.event.type === "tool.result"
        ? withCut(line, [
            { path: ["output"], bytes: LOG_TEXT.length, file: LOG_FILE },
          ])
        : line,
    ),
    ...report.map((line) =>
      line.event.type === "step.end"
        ? withCut(line, [
            { path: ["text"], bytes: REPORT_TEXT.length, file: TEXT_FILE },
          ])
        : line,
    ),
    ...edit.map((line) =>
      line.event.type === "tool.input"
        ? withCut(line, [
            {
              path: ["input", "new_string"],
              bytes: 62_914_560,
              file: null,
            },
          ])
        : line,
    ),
    ...query.map((line) =>
      line.event.type === "tool.input"
        ? withCut(line, [
            {
              path: ["input", "sql"],
              bytes: QUERY_TEXT.length,
              file: QUERY_FILE,
            },
          ])
        : line,
    ),
  ]
}

export const entryLimit: FakeFixture = {
  id: ENTRY_LIMIT_ID,
  start: {
    title: "Find why the full test run is slow",
    place: { repository: "example/race-timer", branch: "fix/slow-tests" },
    provider: "claude",
    model: MODEL,
    permissionMode: "auto",
  },
  state: "idle",
  can: {
    attachments: { kinds: ["image", "file"], maxBytes: 5 * 1024 * 1024 },
  },
  files: [
    { id: LOG_FILE, name: "tool.result-output.txt", text: LOG_TEXT },
    { id: TEXT_FILE, name: "step.end-text.txt", text: REPORT_TEXT },
    { id: QUERY_FILE, name: "tool.input-input-sql.txt", text: QUERY_TEXT },
  ],
  lines: [
    message("e1", ago(7), "Run the whole test suite and find the slow tests."),
    runStart("e1", ago(7)),
    ...cutLines(),
    ...block(
      "e1",
      5,
      "text",
      "Each slow test waits for the real clock. A fake clock in `tests/race/setup.ts` would cut the run from 48s to about 6s.",
      ago(5, 10),
      ago(5, 5),
    ),
    result("e1", ago(5)),
  ],
}
