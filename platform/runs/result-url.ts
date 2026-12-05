// The link of a result (M4 7, 8 E4). The model writes it, so it is not
// trusted: the UI makes a link of it, and a `javascript:` URL in a link runs
// in the page of the owner. Only a plain https URL passes.

const maxLength = 2048

/** The URL as the UI may link it, or null. */
export function safeResultUrl(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (text === "" || text.length > maxLength) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  // A name and a password in a URL can hide its real host from the reader.
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return null
  }
  return url.href
}
