import * as React from "react"

import type { FileView } from "@/api/review"

/** What the owner did in the review of one approval. */
export type FileMarks = {
  viewed: ReadonlySet<string>
  collapsed: ReadonlySet<string>
  /** The view that the owner picked for a file. A file with none has its default. */
  views: Readonly<Record<string, FileView>>
}

const NO_MARKS: FileMarks = {
  viewed: new Set(),
  collapsed: new Set(),
  views: {},
}

type ReviewState = {
  /** The approval whose review takes the page, or null for the chat. */
  open: string | null
  setOpen: (approvalId: string | null) => void
  marks: (approvalId: string) => FileMarks
  update: (approvalId: string, change: (marks: FileMarks) => FileMarks) => void
}

const ReviewContext = React.createContext<ReviewState | null>(null)

/**
 * The review of the changed files of an approval. The card and the review
 * page read one state, so the card counts the files that the page marked.
 * It lives as long as the run page, and a reload starts it again.
 */
export function ReviewProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState<string | null>(null)
  const [all, setAll] = React.useState<ReadonlyMap<string, FileMarks>>(
    new Map(),
  )
  const value = React.useMemo<ReviewState>(
    () => ({
      open,
      setOpen,
      marks: (approvalId) => all.get(approvalId) ?? NO_MARKS,
      update: (approvalId, change) =>
        setAll((before) =>
          new Map(before).set(
            approvalId,
            change(before.get(approvalId) ?? NO_MARKS),
          ),
        ),
    }),
    [open, all],
  )
  return <ReviewContext value={value}>{children}</ReviewContext>
}

export function useReview(): ReviewState {
  const review = React.useContext(ReviewContext)
  if (review === null) throw new Error("useReview needs a ReviewProvider.")
  return review
}

/** Marks a file as viewed or not. A viewed file folds, and an unviewed one opens. */
export function markViewed(marks: FileMarks, path: string, on: boolean) {
  const viewed = new Set(marks.viewed)
  const collapsed = new Set(marks.collapsed)
  if (on) {
    viewed.add(path)
    collapsed.add(path)
  } else {
    viewed.delete(path)
    collapsed.delete(path)
  }
  return { ...marks, viewed, collapsed }
}

export function toggleCollapsed(marks: FileMarks, path: string): FileMarks {
  const collapsed = new Set(marks.collapsed)
  if (collapsed.has(path)) collapsed.delete(path)
  else collapsed.add(path)
  return { ...marks, collapsed }
}
