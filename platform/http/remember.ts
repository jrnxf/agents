// A slow read of the host, such as a Podman command, behind a route that a
// screen asks again and again. The answer of each key is kept for a time,
// and the requests of one moment share one read. A failed read is kept for a
// shorter time, so a hung Podman makes one request in that time wait for its
// time limit, not each request. An answer past its time leaves the memory at
// the next read of any key.

export function remember<T>(
  read: (key: string) => Promise<T>,
  ms: number,
  options: { failMs?: number; now?: () => number } = {}
): (key: string) => Promise<T> {
  const { failMs = Math.min(ms, 30_000), now = Date.now } = options
  const kept = new Map<string, { at: number; value: Promise<T> }>()
  return (key) => {
    const time = now()
    const hit = kept.get(key)
    if (hit !== undefined && time - hit.at < ms) return hit.value
    // A map holds its keys in the order of their insert, so the oldest
    // answers come first. A key that is read again moves to the end.
    kept.delete(key)
    for (const [oldKey, old] of kept) {
      if (time - old.at < ms) break
      kept.delete(oldKey)
    }
    const entry = { at: time, value: read(key) }
    kept.set(key, entry)
    entry.value.catch(() => {
      // The failure is kept for `failMs` from the time that it comes.
      if (kept.get(key) === entry) entry.at = now() - ms + failMs
    })
    return entry.value
  }
}
