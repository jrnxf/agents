// The host field of "Add over SSH" goes to ssh. The bug: a host such as
// `-oProxyCommand=…` becomes an option of ssh and runs a command on the Mac.

import { expect, test } from "bun:test"

import { refuseHost, runSsh, sshArgs } from "./ssh"

test("a host that ssh would read as an option or as two words is refused, and never reaches ssh", async () => {
  for (const host of [
    "-oProxyCommand=touch /tmp/x",
    "-p",
    "a b",
    "a\nb",
    "a\tb",
    "",
  ]) {
    expect(refuseHost(host)).not.toBeNull()
  }
  expect(refuseHost("user@build-1.example.com")).toBeNull()
  // A program that fails the test if it runs.
  const result = await runSsh({
    ssh: "/bin/false-that-must-not-run",
    host: "-oProxyCommand=touch /tmp/x",
    command: ["true"],
  })
  expect(result.fault?.kind).toBe("unreachable")

  const args = sshArgs("host.example.com", ["sh", "-s"], ["-o", "BatchMode=no"])
  // `--` comes just before the host, and an extra option comes before the
  // fixed one, because ssh keeps the first value.
  expect(args.slice(args.indexOf("--"))).toEqual([
    "--",
    "host.example.com",
    "sh",
    "-s",
  ])
  expect(args.indexOf("BatchMode=no")).toBeLessThan(
    args.indexOf("BatchMode=yes"),
  )
})
