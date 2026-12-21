// The title rule of a thread, shared by the runner and the views: the first
// line of a text with words, without markdown marks (thread screens spec
// 5.2). The runner gives it to the summary of a thread that has no title,
// and the header of a thread shows the same words.

/** The longest derived title: the first line of a message may be this long. */
export const TITLE_MAX = 120

/**
 * The longest named title: one that a person types in Rename or a model
 * writes. The host API takes 1 to this many characters, so it is lower
 * than a derived title.
 */
export const RENAME_MAX = 60

/** The first line of a text with words, without markdown marks. */
export function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) =>
        l
          .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/, "")
          .replace(/\*\*|__/g, "")
          .trim(),
      )
      .find((l) => l !== "") ?? ""
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line
}
