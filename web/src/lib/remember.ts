// A small fact of the last visit, kept in the browser, so that a skeleton
// can take the shape of what loads after it. A browser that blocks storage
// remembers nothing, and the skeleton then takes its default shape.

/** The remembered value of `key`, or null with none. */
export function recall<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? null : (JSON.parse(raw) as T)
  } catch {
    return null
  }
}

export function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Blocked or full storage: the next skeleton takes its default shape.
  }
}
