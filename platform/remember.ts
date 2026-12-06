// A slow read of the host, such as a Podman command, behind a route that a
// screen asks again and again, or a check that each held run makes in turn.
// The answer of each key is kept for a time,
// and the requests of one moment share one read. A failed read is kept for a
// shorter time, so a hung Podman makes one request in that time wait for its
// time limit, not each request. The time of an answer starts when it comes: a
// read that waits in a queue starts no second read of its key. An answer past
// its time leaves the memory at the next read of any key.

export function remember<T>(
  read: (key: string) => Promise<T>,
  ms: number,
  options: { failMs?: number; now?: () => number } = {},
): (key: string) => Promise<T> {
  const { failMs = Math.min(ms, 30_000), now = Date.now } = options
  const kept = new Map<string, { until: number; value: Promise<T> }>()
  return (key) => {
    const time = now()
    const hit = kept.get(key)
    if (hit !== undefined && time < hit.until) return hit.value
    // A failed answer has a shorter time than the answers before it, so
    // each answer is checked, not only the oldest ones.
    for (const [oldKey, old] of kept) {
      if (time >= old.until) kept.delete(oldKey)
    }
    // A read that has no answer yet stays.
    const entry = { until: Infinity, value: read(key) }
    kept.set(key, entry)
    entry.value.then(
      () => {
        entry.until = now() + ms
      },
      () => {
        // The failure is kept for `failMs` from the time that it comes.
        entry.until = now() + failMs
      },
    )
    return entry.value
  }
}
