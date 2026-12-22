import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeFakeAcp } from "../drivers/acp/fake-agent"
import { openStore, type Store } from "../store/store"
import { makeAcpAgents, type AcpCheck } from "./acp"

import type { RunnerCommand } from "@jrnxf/agents/chat/protocol"

const folders: string[] = []
const open: Store[] = []

afterEach(() => {
  for (const made of open.splice(0)) made.close()
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

function folder() {
  const path = mkdtempSync(join(tmpdir(), "acp-agents-"))
  folders.push(path)
  return path
}

function store(at: string) {
  const made = openStore({ folder: at })
  open.push(made)
  return made
}

const quiet = () => undefined

function add(
  name: string,
  command: string,
  env: Record<string, string> = {},
): RunnerCommand {
  return {
    id: crypto.randomUUID(),
    type: "acp_agent.add",
    name,
    command,
    args: ["--acp"],
    env,
  }
}

test("an added agent with a wrong command shows as ready", async () => {
  const key = "sk-test-0123456789abcdef"
  const good = makeFakeAcp(folder(), [
    {
      method: "initialize",
      result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
    },
  ])
  const crashes = makeFakeAcp(folder(), [
    { method: "initialize", stderr: `bad key ${key}`, exit: true },
  ])
  const agents = makeAcpAgents({ rows: store(folder()).acpAgents, log: quiet })

  for (const command of [
    add("Good", good),
    add("Missing", "no-such-agent-for-the-runner", { API_KEY: key }),
    add("Crashes", crashes, { API_KEY: key }),
  ]) {
    expect(await agents.command(command)).toMatchObject({ state: "accepted" })
  }

  const listed = await agents.providers()
  expect(listed.map(({ label, ready }) => ({ label, ready }))).toEqual([
    { label: "Good", ready: true },
    { label: "Missing", ready: false },
    { label: "Crashes", ready: false },
  ])
  expect(listed[1]?.reason).toContain("`no-such-agent-for-the-runner`")
  expect(listed[2]?.reason).toContain("bad key")
  // The key of an agent never leaves the runner: only its name does.
  expect(JSON.stringify(listed)).not.toContain(key)
  expect(listed[2]?.agent?.env).toEqual(["API_KEY"])
})

test("an agent added twice by a retry shows two times", async () => {
  const at = folder()
  let release = () => undefined as void
  const checking = new Promise<void>((resolve) => {
    release = resolve
  })
  const check = async (): Promise<AcpCheck> => {
    await checking
    return { ready: true }
  }
  const command = add("Gemini", "gemini", { API_KEY: "value" })

  // The retry comes while the check of the first send runs.
  const first = makeAcpAgents({ rows: store(at).acpAgents, check, log: quiet })
  const sent = first.command(command)
  const retried = first.command(command)
  release()
  const receipts = await Promise.all([sent, retried])
  expect(receipts[1]).toEqual(receipts[0])
  expect(await first.providers()).toHaveLength(1)

  // A retry after a restart gets the same receipt, and adds nothing.
  for (const made of open.splice(0)) made.close()
  const rows = store(at).acpAgents
  const second = makeAcpAgents({ rows, check, log: quiet })
  expect(await second.command(command)).toEqual(receipts[0])
  expect(await second.providers()).toHaveLength(1)

  // A retry after a remove does not bring the agent back.
  const remove: RunnerCommand = {
    id: crypto.randomUUID(),
    type: "acp_agent.remove",
    agent: command.id,
  }
  expect(await second.command(remove)).toMatchObject({ state: "accepted" })
  expect(await second.command(command)).toEqual(receipts[0])
  expect(await second.providers()).toEqual([])
  // The remove left no copy of the environment in the store.
  expect(JSON.stringify(rows.receipt(command.id))).not.toContain("value")
})
