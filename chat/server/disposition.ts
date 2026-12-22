// The `Content-Disposition` of a stored file, for the host and the runner.
// A name from the owner goes as an ASCII fallback and as UTF-8 (RFC 6266).

/**
 * The header for a file read. The ASCII `filename` has `_` for each
 * character outside printable ASCII and for `"` and `\`. `filename*` holds
 * the whole name.
 */
export function disposition(
  kind: "inline" | "attachment",
  name: string,
): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_")
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}
