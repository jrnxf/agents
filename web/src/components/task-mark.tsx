// The mark of a thread with live tasks in the background (thread screens
// issue 13): "1 task" beside the label of its row. A thread with live tasks
// and no turn is idle, so the mark tells why its agent process lives on.
// Claude Code shows its count of background tasks in the same way: a short
// count beside the status of the session.
import { taskMark, type ThreadRow } from "@jrnxf/tiller/chat/client"

import { cn } from "@/lib/utils"

export function TaskMark({
  tasks,
  className,
}: {
  tasks: ThreadRow["tasks"]
  className?: string
}) {
  const text = taskMark(tasks)
  if (text === null) return null
  return (
    <span
      data-slot="task-mark"
      title={
        text === "1 task"
          ? "1 task runs in the background"
          : `${text} run in the background`
      }
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded-sm bg-fg10 px-1 meta-size whitespace-nowrap text-muted-foreground num",
        className,
      )}
    >
      {text}
    </span>
  )
}
