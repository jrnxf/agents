// T29: replace with the phone approval page. This route holds the URL, so the
// push link of spec 6 has a place to land.
export function ApprovalPage({ runId }: { runId: string }) {
  return (
    <div
      data-screen="approve"
      className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-2 px-6 text-sm"
    >
      <h1 className="text-base font-medium">Approval</h1>
      <p className="text-muted-foreground">
        The approval page for run <span className="font-mono">{runId}</span> is
        not built yet.
      </p>
    </div>
  )
}
