import { expect, test } from "bun:test"

import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "@jrnxf/agents/testing"

import hello, { greet } from "./hello"

// The tool runs as the platform runs it: through the ledger, with the store
// of one agent. The store of the test lives in memory.
function caller() {
  const call = createToolCaller({
    ledger: memoryLedger(),
    run: { id: "run-1" },
    agent: { id: hello.id },
  })
  let next = 0
  return async (input: unknown) => {
    next += 1
    const prepared = prepareCall(hello, greet, `call-${next}`, input)
    if ("error" in prepared) return prepared.error
    return (await call(prepared.call)).text
  }
}

// Bug: the agent greets a person as new each time, because the count is
// lost or kept under a key that changes with the case of the name.
test("a person greeted before gets a count, in any case of the name", async () => {
  const greetVia = caller()
  expect(await greetVia({ name: "Ada" })).toBe("Hello, Ada!")
  expect(await greetVia({ name: "ada" })).toBe(
    "Hello again, ada. This is greeting 2."
  )
  expect(await greetVia({ name: "Grace" })).toBe("Hello, Grace!")
})
