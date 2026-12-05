// The rule for an entry of an egress list (M4 6.8). The definition of an
// agent checks it, and the egress proxy checks it again before it writes
// the config of Envoy.

/**
 * The host of the model API. Model requests of a sandbox pass the model
 * proxy, which adds the credential and holds the spend cap (M4 6.11). So an
 * egress list must not name this host: the sandbox would reach it with no
 * cap (M4 6.8).
 */
export const MODEL_API_HOST = "api.anthropic.com"

// Letters, digits and hyphens in dot-separated labels. Envoy reads `*` in a
// domain as a pattern, and a port as part of the domain.
const HOST_NAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

/**
 * Whether an entry is a plain host name. An IP address is refused: Envoy
 * connects to an address in a request with no DNS lookup, so the address
 * filter never sees it. A last label that starts with a digit is an IPv4
 * address in some parsers (`127.1`, `0x7f000001`), and no top-level domain
 * starts with one.
 */
export function isEgressHost(entry: string): boolean {
  const host = entry.toLowerCase()
  const last = host.slice(host.lastIndexOf(".") + 1)
  return HOST_NAME.test(host) && !/^[0-9]/.test(last)
}
