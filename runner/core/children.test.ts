import { expect, test } from "bun:test"

import { makeChildren } from "./children"

import type { Command, Entry, ThreadSummary } from "@jrnxf/agents/chat/protocol"

const parent = "00000000-0000-4000-8000-000000000001"
const child = "00000000-0000-4000-8000-000000000002"

function summary(id: string, extra: Partial<ThreadSummary> = {}) {
  return { id, state: "idle", ...extra } as ThreadSummary
}

/** A stored tool call of the parent whose output quotes a wait result. */
function toolCall(toolName: string, at: number): Entry[] {
  const toolUseId = `toolu_${toolName}`
  const output = JSON.stringify({
    timedOut: false,
    threads: [{ thread: child, title: "Fix", state: "idle", answer: "Done." }],
  })
  return [
    {
      seq: 1,
      at,
      turn: "p1",
      event: { type: "step.start", step: 1, kind: "tool", toolName, toolUseId },
    },
    {
      seq: 2,
      at: at + 1,
      turn: "p1",
      event: {
        type: "tool.result",
        step: 1,
        toolUseId,
        isError: false,
        output,
      },
    },
  ] as Entry[]
}

async function recovered(parentLog: Entry[]): Promise<Command[]> {
  const sent: Command[] = []
  const children = makeChildren({
    threads: () => [summary(parent), summary(child, { parent, title: "Fix" })],
    log: (thread) =>
      thread === child
        ? ([
            {
              seq: 1,
              at: 10,
              turn: "c1",
              event: {
                type: "result",
                status: "success",
                subtype: "success",
                text: "Done.",
              },
            },
          ] as Entry[])
        : parentLog,
    command: (command) => {
      sent.push(command)
      return Promise.resolve({ command: command.id, state: "accepted" })
    },
    hasReceipt: () => false,
    note: () => {},
  })
  await children.recover(100)
  return sent
}

// Bug: the start found a wait of the parent by the text of any tool output,
// so a Bash call that printed a wait result hid the lost notice of a child.
test("a tool output that quotes a wait result swallows a lost notice", async () => {
  expect(await recovered(toolCall("Bash", 20))).toHaveLength(1)
  expect(await recovered(toolCall("mcp__thread__wait", 20))).toHaveLength(0)
})
