import { Fragment } from "react"

/**
 * Plain text with its `code` spans set in mono. The model writes a command
 * in backticks, and the owner reads and copies it from the text.
 */
export function CodeSpans({ text }: { text: string }) {
  const parts = text.split(/`([^`\n]+)`/)
  // split with one group gives text at even places and code at odd places.
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <code
        key={i}
        data-slot="code-span"
        className="rounded bg-muted px-1 py-px font-mono text-[0.8125rem]"
      >
        {part}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  )
}
