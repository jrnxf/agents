import * as React from "react"
import { Link } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"

import { keys, useRun } from "@/api/queries"
import { useRunStream, type RunView } from "@/api/sse"
import { runStatusOf } from "@/api/view"
import { StatusText } from "@/components/run/status"

// T18: replace with the run view built on RunView. This page only proves that
// the route, the query and the stream work together.
export function RunPage({ runId }: { runId: string }) {
  // The stream keeps its state, so a new run id needs a new component.
  return <RunPageBody key={runId} runId={runId} />
}

function RunPageBody({ runId }: { runId: string }) {
  const client = useQueryClient()
  const run = useRun(runId)
  const { view, connection } = useRunStream(runId)
  const ended = view.ended
  React.useEffect(() => {
    // The run row holds the cost and the result sentence after the end.
    if (ended) void client.invalidateQueries({ queryKey: keys.run(runId) })
  }, [ended, client, runId])

  if (run.data === undefined) {
    return (
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        {run.isPending ? "Loading the run." : (run.error?.message ?? "")}
      </p>
    )
  }
  const { run: row } = run.data
  const state = view.state ?? row.state
  return (
    <div data-screen="run" className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-14 shrink-0 items-center gap-3 border-b px-6">
        <Link
          to="/agents/$agentId"
          params={{ agentId: row.agentId }}
          className="font-mono text-sm font-medium"
        >
          {row.agentId}
        </Link>
        <span className="text-[0.8125rem] text-muted-foreground num">
          run #{row.number}
        </span>
        <StatusText status={runStatusOf(state)} />
        <span
          data-connection={connection}
          className="ml-auto text-xs text-muted-foreground"
        >
          {connection === "open"
            ? "Live"
            : connection === "closed"
              ? "Stream closed"
              : "Connecting"}
        </span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <h2 className="text-[0.9375rem] font-medium">{row.title}</h2>
        <StepList view={view} />
        <ResultBlock view={view} sentence={row.resultSentence} />
      </div>
    </div>
  )
}

function StepList({ view }: { view: RunView }) {
  if (view.steps.length === 0) {
    return (
      <p className="mt-4 text-[0.8125rem] text-muted-foreground">
        No step yet.
      </p>
    )
  }
  return (
    <ol className="mt-4 grid gap-2">
      {view.steps.map((step) => (
        <li
          key={step.step}
          data-step={step.step}
          data-status={step.status}
          className="rounded-lg border px-3.5 py-2.5 text-[0.8125rem] leading-5"
        >
          <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
            <span className="num">Step {step.step}</span>
            <span>{step.kind === "tool" ? step.toolName : step.kind}</span>
            <span className="ml-auto">{step.status}</span>
          </div>
          {step.text && <p className="mt-1 whitespace-pre-wrap">{step.text}</p>}
          {step.output !== null && (
            <pre className="mt-1 overflow-x-auto font-mono text-xs text-muted-foreground">
              {step.output}
            </pre>
          )}
        </li>
      ))}
    </ol>
  )
}

function ResultBlock({
  view,
  sentence,
}: {
  view: RunView
  sentence: string | null
}) {
  const text = view.result?.text ?? sentence
  if (!view.ended && !text) return null
  return (
    <section data-slot="result" className="mt-5 border-t pt-4">
      <h3 className="text-xs font-medium text-muted-foreground">Result</h3>
      <p className="mt-1 text-[0.8125rem] leading-5 whitespace-pre-wrap">
        {text ?? "The run ended with no result text."}
      </p>
    </section>
  )
}
