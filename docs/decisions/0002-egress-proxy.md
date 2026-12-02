# 0002: The egress proxy

Status: accepted (2026-11-30). Spec: M4 section 6.8. Task: the egress proxy task in the build's task list, kept outside this repository.

## Question

Section 6.8 of the M4 spec needs a proxy between the sandbox and the web. Can a stock proxy do the job, or must the service run its own `CONNECT` proxy?

The rule of the task: a stock proxy wins if it meets all four needs. If none does, the service runs its own `CONNECT` proxy that reuses `platform/tools/address-guard.ts`.

The four needs of section 6.8:

1. **A Unix socket for each run.** The proxy listens on a Unix socket, which the service mounts into the container of the run.
2. **A host list for each run.** The proxy allows `CONNECT` only to the hosts on the list of the agent of that run, and only to port 443.
3. **The address rule after its own DNS lookup.** The proxy resolves the name itself. It refuses a private, loopback or link-local address, and it connects only to an address that it checked.
4. **A log line that the service can read.** One line for each connection, allowed or refused.

## Result

Versions checked: tinyproxy 1.11.3, Squid 6.13 (the Debian 13 package) and 7, Envoy 1.40.2.

| Need | tinyproxy | Squid | Envoy |
|---|---|---|---|
| 1. A Unix socket for each run | **Fail.** `Listen` takes an address and `Port` takes a port. `listen_sock` resolves them with `getaddrinfo`, so it opens only TCP sockets. Sources: [config reference, `Listen`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in#L50), [`listen_sock` in `src/sock.c`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/src/sock.c#L323) | **Fail.** `http_port` takes `port`, `hostname:port` or `ip:port`. The directive has no Unix socket form. Source: [`http_port`](https://www.squid-cache.org/Doc/config/http_port/) | **Pass.** A listener address can be a `Pipe`, which is a Unix socket path with a file mode. Source: [`Pipe` in `address.proto`](https://github.com/envoyproxy/envoy/blob/v1.40.2/api/envoy/config/core/v3/address.proto#L23). Local test: the listener made the socket with mode 0600 |
| 2. A host list for each run | **Pass.** `Filter` with `FilterDefaultDeny Yes` is an allow list of domains. The filter also runs on a `CONNECT` request. `ConnectPort 443` limits the port. One process for each run gives one list for each run. Sources: [`Filter`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in#L280), [`FilterDefaultDeny`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in#L349), [`ConnectPort`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in#L375), [the filter call in `src/reqs.c`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/src/reqs.c#L482) | **Pass.** A `dstdomain` ACL holds the list, and the stock `SSL_ports` rule limits `CONNECT` to port 443. A `myportname` ACL ties a list to one listening port. Source: [`acl`](https://www.squid-cache.org/Doc/config/acl/) | **Pass.** The virtual host of the route holds the list as `host:443` entries. A route with `connect_matcher` takes the `CONNECT` request. Sources: [HTTP upgrades and `CONNECT`](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/upgrades). Local test: a host off the list and a listed host on port 8443 both got 404 `route_not_found` |
| 3. The address rule after its own DNS lookup | **Fail.** `opensock` resolves the name and connects to the first address that answers, with no check of the address. `Allow` and `Deny` check only the client address. Sources: [`opensock` in `src/sock.c`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/src/sock.c#L136), [`Allow` and `Deny`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in) | **Pass, with a gap.** A `dst` ACL resolves the host and matches if any of its addresses is in a listed range. `http_access deny` with that ACL refuses the request. Sources: [`acl`, type `dst`](https://www.squid-cache.org/Doc/config/acl/), [`ACLDestinationIP::match` in Squid 6.13](https://github.com/squid-cache/squid/blob/SQUID_6_13/src/acl/DestinationIp.cc#L65). The gap: the check reads the IP cache of Squid. This check did not confirm in the source that the tunnel connects only to addresses from that same cache entry | **Pass.** `resolved_address_filter` of the DNS cache removes every resolved address in a listed range before a connection. If no address is left, the lookup fails. The connection uses only the addresses that stay in the cache, so a second lookup cannot bring back a blocked address. Added in Envoy 1.39.0 as SSRF protection. Sources: [`resolved_address_filter` in `dns_cache.proto`](https://github.com/envoyproxy/envoy/blob/v1.40.2/api/envoy/extensions/common/dynamic_forward_proxy/v3/dns_cache.proto#L159), [the pull request](https://github.com/envoyproxy/envoy/pull/45380). Local test: a listed host that resolves to `::1` and `localhost` both got 503 `dns_resolution_failure{address_denied}` |
| 4. A log line that the service can read | **Pass.** `LogFile` writes to a file. Refused requests have a line ("Proxying refused on filtered domain"). The format is a debug log, not a fixed format for each connection. Sources: [`LogFile`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/docs/man5/tinyproxy.conf.txt.in#L110), [`src/reqs.c`](https://github.com/tinyproxy/tinyproxy/blob/1.11.3/src/reqs.c#L482) | **Pass.** `access_log` writes one line for each request in a `logformat` that the config sets, to a file, a daemon, syslog, UDP or TCP. Source: [`access_log`](https://www.squid-cache.org/Doc/config/access_log/) | **Pass.** The file access logger writes one JSON line for each connection, with the authority, the response code, the reason and the upstream address. Sources: [access log usage](https://www.envoyproxy.io/docs/envoy/latest/configuration/observability/access_log/usage). Local test: 5 probes gave 5 JSON lines |
| **All four** | No (needs 1 and 3 fail) | No (need 1 fails) | **Yes** |

### The local test of Envoy

Envoy 1.40.2 from the official image ran in a throwaway Podman container on 2026-11-30, with one listener on a Unix socket and the private, loopback and link-local ranges of `address-guard.ts` in `resolved_address_filter`. The multicast and reserved ranges were not in the test config. A relay on the loopback of the test machine stood in for the relay of the container. The container was removed after the test.

| Probe | Result | Log reason |
|---|---|---|
| A listed public host (`registry.npmjs.org:443`) | `CONNECT` 200, then a TLS request with status 200 | `DC` (the client closed) |
| A host off the list | 404 | `route_not_found` |
| A listed host on port 8443 | 404 | `route_not_found` |
| A listed host that resolves to `::1` | 503 | `dns_resolution_failure{address_denied}` |
| `localhost` on the list | 503 | `dns_resolution_failure{address_denied}` |

The process used 15.6 MB of memory at rest.

## Decision

**Envoy.** It is the only one of the three that meets all four needs. The service runs one Envoy process for each run, with a config file that the service writes: one listener on the Unix socket of the run, one virtual host with the list of the agent, the address ranges of `address-guard.ts` in `resolved_address_filter`, and a file access log in JSON that the service copies into the transcript.

What the build must handle:

- **Install.** Debian 13 has no Envoy package. The build runs the official image in rootless Podman, not a host binary. See [How Envoy runs](#how-envoy-runs). Section 6.8 and the dependencies row of the M4 spec expect "a host package", so this is a small change from the spec.
- **A part marked work-in-progress.** Envoy 1.40.2 warns at start that the address ranges use `xds.core.v3.CidrRange`, a message in a proto file marked work-in-progress: "not covered by the threat model, are not supported by the security team, and are subject to breaking changes". The two extensions that use it (the dynamic forward proxy filter and cluster) are `stable` and `robust_to_untrusted_downstream` ([extension metadata](https://github.com/envoyproxy/envoy/blob/v1.40.2/source/extensions/extensions_metadata.yaml)). The probes of criterion 30 must cover the address rule, so an upgrade that breaks it fails the tests.
- **A host with mixed addresses.** Envoy removes each blocked address and connects to the rest. `address-guard.ts` refuses the whole host if any address is blocked. Both never connect to a blocked address. The log line differs: Envoy logs a refusal only when no address is left.
- **The ranges.** The config must hold the same ranges as `blockedV4` and `blockedV6` in `address-guard.ts`, plus the IPv4-mapped (`::ffff:0:0/96`) and NAT64 (`64:ff9b::/96`) forms, which the guard handles in code. A test can compare the two lists.
- **The socket path.** A Unix socket path holds at most 108 bytes on Linux. The service must keep the path of each run short. The build meets this with short paths inside the containers, so the host path has no limit.

## How Envoy runs

Added 2026-11-30, with the build of the egress proxy (`platform/sandbox/egress.ts`).

**Envoy runs in a rootless Podman container for each run, from the official image `docker.io/envoyproxy/envoy:v1.40.2`, pinned by its index digest.** The host needs no Envoy binary.

Why a container and not the static binary:

- **No install step.** The host already has rootless Podman for the sandbox. One `podman pull` by digest replaces a download, a checksum check and a path on the host. The digest pins the bytes, as the checksum would.
- **The same life as the sandbox.** A detached container outlives a restart of the service, as the sandbox container does. A child process of the service would stop with it, and a resumed run would have no proxy.
- **The cost is small.** Measured on the development machine on 2026-11-30: a start takes about 200 ms to a ready socket, and each container uses about 14.5 MB of memory at rest. A start with the same list, while the container runs, takes about 30 ms.

The flags of the container:

- `--network=host`. Envoy must reach the web, and rootless Podman without `/dev/net/tun` cannot make a separate network. The listener is a Unix socket only, so Envoy opens no TCP port on the host.
- `--user=0:0`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--read-only`. Root in a rootless container is the account of the service, with no capabilities.
- `--memory=256m`, `--pids-limit=64`, and an overload cap of 256 open connections.
- `--http-proxy=false`, so a proxy variable of the host does not reach Envoy.

The two containers meet only at one folder for each run. The proxy container mounts the run folder at `/egress` and makes `/egress/socket/proxy.sock`. The sandbox mounts the socket folder read-only at `/run/egress`. Both paths are short, so the 108-byte limit holds for any host path.

Most tools in the sandbox speak HTTP to a proxy over TCP, not over a Unix socket. So the first command of the sandbox starts `socat` (in the sandbox image) as a relay from `127.0.0.1:3128` to the socket, and the sandbox gets `HTTPS_PROXY` for it. The sandbox keeps `--network none`. Its loopback is its own, so the relay is not open to any other container. A run with an empty list gets no proxy, no mount and no relay.

A finding of the build: Envoy does not turn an IPv4-mapped IPv6 address into IPv4 before the filter. With the mapped range removed from the config, a listed name that resolves to `::ffff:10.0.0.1` passed the filter, and Envoy tried to connect to it. So `::ffff:0:0/96` must stay in the list. The probes of criterion 30 in `platform/sandbox/podman.sandbox.ts` cover this case, and a unit test compares the ranges with `address-guard.ts`.

## The alternative that lost

**A `CONNECT` proxy of our own in the service, which reuses `address-guard.ts`.** It would meet all four needs with no new host binary, one place for the address rule, and the same refusal on a host with mixed addresses. It lost by the rule of the task: a stock proxy that meets all four wins. It also needs code that Envoy already has and tests: the `CONNECT` parser, the tunnel, timeouts and the DNS cache that closes the rebinding gap. If the work-in-progress part of Envoy changes or breaks the address rule, this alternative is the fallback.

Squid came second. It needs a relay from a Unix socket to a TCP port for each run, and the gap in need 3 needs a check of its source.
