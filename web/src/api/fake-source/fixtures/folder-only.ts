// A thread that "Choose a folder" started: its place has a folder and no
// repository, so the top bar shows the last part of the folder path.
import {
  ago,
  block,
  message,
  read,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const FOLDER_ONLY_ID = "4b8e1f27-6c3d-4a95-8e12-7d0c9b6a5e21"

export const folderOnly: FakeFixture = {
  id: FOLDER_ONLY_ID,
  start: {
    title: "Sort the notes by date",
    place: { folder: "/home/user/field-notes" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message(
      "f1",
      ago(130),
      "Sort the notes in this folder by date, newest first.",
    ),
    runStart("f1", ago(130)),
    ...read(
      "f1",
      1,
      "/home/user/field-notes/index.md",
      ago(129, 58),
      ago(129, 55),
    ),
    ...block(
      "f1",
      2,
      "text",
      "The index lists the notes newest first now.\n\nTwo notes had no date. They stay at the end.",
      ago(129, 40),
      ago(129, 30),
    ),
    result("f1", ago(129, 30)),
  ],
  // A folder with no git: no pull request, nothing to commit or push.
  gaps: (now) => ({
    stateSince: now - ago(129, 30),
    latestEvent: "The index lists the notes newest first now.",
    pullRequests: [],
    uncommitted: null,
    toPush: null,
  }),
}
