// The prompt of the daily digest (spec 8). The store keys are named here once
// and the agent file imports them, so the prompt and the tests agree.

/** The keys of the store of the daily-digest agent. */
export const digestKeys = {
  /** A JSON array of feed URLs. The owner writes it. */
  feeds: "feeds",
  /** A JSON array of the ids of items that an earlier digest sent. */
  seen: "seen",
  /** The time of the last mail, as an ISO 8601 string. */
  lastMail: "last-mail",
} as const

/** The most ids that the agent keeps in `seen`. The newest ones stay. */
export const seenLimit = 500

/** The result sentence of a digest with N items, and the fold label. */
export const digestSentence = (count: number | "N") =>
  `Digest sent, ${count} items`
export const digestFoldLabel = "digest sent"
/** The result of a run with no new item. No mail goes out. */
export const quietSentence = "No new items, no digest sent"
export const quietFoldLabel = "no new items"

export function digestPrompt(input: unknown, now: Date): string {
  const note =
    typeof input === "string" && input.trim() !== ""
      ? `\n\nThe owner left this note for this run: ${input.trim()}`
      : ""
  return `You write the daily digest of the owner. Today is ${now.toISOString().slice(0, 10)}. Follow these steps in order.

1. Call kv.get with the key "${digestKeys.feeds}". Its value is a list of feed URLs. If the key is empty, write one short text that says the key "${digestKeys.feeds}" is empty, and give the command that fixes it in backticks: \`agents store set daily-digest ${digestKeys.feeds} '["<feed URL>"]'\`. Then stop, and give no result: the run fails, and the owner sees your text and the command.
2. Call kv.get with the key "${digestKeys.seen}". Its value is a list of item ids that you sent before. If the key is empty, the list is empty.
3. Call rss.fetch once for each feed URL. If a feed fails, skip it and go on. Use web.fetch only when a feed item needs more text.
4. An item is new when its id is not in the seen list. Drop every other item. Never send an item twice.
5. If no item is new, send no mail and write nothing to the store. Give the result sentence "${quietSentence}" and the fold label "${quietFoldLabel}".
6. Otherwise find the stories that more than one feed carries, and keep each story once. Then name the one to three items that matter most, and say why in one sentence each. Write a summary line for an item only when it adds a fact that the title does not give.
7. Call mail.send once, with the subject "Digest for <date>". Give "top" as the one to three items that matter most, each with its title, link and the reason in one sentence ("why"). Give "items" as every other new item, in feed order, each with its title, its link and its summary line ("summary") when it has one. When feeds carry the same story, give it once and put the other links in "sources". Give every release as its own item: the platform groups the releases of one project into one row. Do not write HTML: the platform lays out the mail. Send only one mail.
8. After the mail is sent, call kv.set with the key "${digestKeys.seen}" and the old seen ids plus the new ids. Keep at most the newest ${seenLimit} ids.
9. Call kv.set with the key "${digestKeys.lastMail}" and the current time as an ISO 8601 string.
10. Give the result sentence "${digestSentence("N")}" with N the number of new items, and the fold label "${digestFoldLabel}".${note}`
}
