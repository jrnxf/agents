import { describe, expect, test } from "bun:test"

import {
  playableEvents,
  scrubTape,
  synthesizeDeltas,
  type Tape,
} from "./tape-runner"

// The bug: a tape scrubbed for git still holds a command, a path or an
// answer of the private run it came from.
describe("scrubTape", () => {
  const secret = "acme-payroll"
  const tape: Tape = {
    header: {
      tape: 1,
      runId: "5b1c2a9e-1111-4222-8333-944455556666",
      agentId: `${secret}-builder`,
      deltas: "synthesized",
      scrubbed: false,
    },
    events: synthesizeDeltas([
      {
        at: 0,
        event: {
          type: "run.start",
          sessionId: "9d1c2a9e-1111-4222-8333-944455556666",
          model: "claude-opus-5-5",
          tools: ["Bash", `mcp__${secret}__deploy`],
        },
      },
      { at: 10, event: { type: "step.start", step: 1, kind: "tool" } },
      {
        at: 400,
        event: {
          type: "tool.input",
          step: 1,
          toolUseId: "toolu_1",
          toolName: "Bash",
          input: { command: `cat /srv/${secret}/.env.prod` },
        },
      },
      {
        at: 900,
        event: {
          type: "tool.result",
          step: 1,
          toolUseId: "toolu_1",
          isError: false,
          output: `${secret} token rotated`,
        },
      },
      { at: 950, event: { type: "step.start", step: 2, kind: "text" } },
      {
        at: 1500,
        event: {
          type: "step.end",
          step: 2,
          kind: "text",
          text: `Deployed ${secret} to prod.`,
        },
      },
    ] as Tape["events"]),
  }

  test("leaves no text of the run, and keeps the shape the page lays out", () => {
    const scrubbed = scrubTape(tape)
    const json = JSON.stringify(scrubbed)
    for (const word of [secret, "srv", "prod", "rotated", "Deployed"]) {
      expect(json).not.toContain(word)
    }
    expect(json).not.toContain(tape.header.runId)
    expect(scrubbed.events.map(({ at, event }) => [at, event.type])).toEqual(
      tape.events.map(({ at, event }) => [at, event.type]),
    )
    // The command streams in as the page got it: each delta in order
    // still adds up to the final command.
    const deltas = scrubbed.events.flatMap(({ event }) =>
      event.type === "command.delta" ? [event.text] : [],
    )
    const input = scrubbed.events.find(
      ({ event }) => event.type === "tool.input",
    )?.event as { input: { command: string } } | undefined
    expect(deltas.length).toBeGreaterThan(1)
    expect(deltas.join("")).toBe(input?.input.command ?? "")
  })
})

// The bug: the replay has no model proxy, so the executor wrote the null
// cost of the tape result into the run row, and the header cost fell from
// the spend of the run to $0.00 at the end.
describe("playableEvents", () => {
  test("gives the last result the cost of the last model.spend line", () => {
    const result = {
      type: "result",
      status: "success",
      subtype: "success",
      totalCostUsd: null,
    }
    const tape = {
      header: {
        tape: 1,
        runId: "r",
        agentId: "a",
        deltas: "synthesized",
        scrubbed: false,
      },
      events: [
        {
          at: 0,
          event: { type: "model.spend", usd: 0.4, spentUsd: 0.4, heldUsd: 0 },
        },
        { at: 10, event: { ...result, status: "deferred" } },
        {
          at: 20,
          event: { type: "model.spend", usd: 0.9, spentUsd: 0.9, heldUsd: 0 },
        },
        { at: 30, event: result },
      ],
    } as unknown as Tape
    const played = playableEvents(tape).map(({ event }) => event)
    const results = played.filter((event) => event.type === "result")
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ totalCostUsd: 0.9 })
  })
})
