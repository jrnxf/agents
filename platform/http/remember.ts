// A slow read of the host, such as a Podman command, behind a route that a
// screen asks again and again. The answer of each key is kept for a time,
// and the requests of one moment share one read. A failed read is not kept.

export function remember<T>(
  read: (key: string) => Promise<T>,
  ms: number,
  now: () => number = Date.now
): (key: string) => Promise<T> {
  const kept = new Map<string, { at: number; value: Promise<T> }>()
  return (key) => {
    const hit = kept.get(key)
    if (hit !== undefined && now() - hit.at < ms) return hit.value
    const entry = { at: now(), value: read(key) }
    kept.set(key, entry)
    entry.value.catch(() => {
      if (kept.get(key) === entry) kept.delete(key)
    })
    return entry.value
  }
}
