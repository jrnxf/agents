// The hidden Electron check of the terminal drawer (thread screens 5.16,
// issue 17). Value score: 72. ⌃` and View > Terminal must reach the drawer
// of a thread of this Mac, the keys must reach the shell over the bridge,
// and a hide must keep the shell and its screen: a hide that ends the shell
// loses the owner's work in it. No unit test crosses the menu, the bridge
// and xterm.
//
// The fake runner stands in for the PTY: it echoes the keys and answers
// `echo`, as a shell does.

import { expect, test, type Page } from "@playwright/test"

import {
  FAKE_THREAD,
  fakeSummary,
  sse,
  startFakeRunner,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

import type { ServerResponse } from "node:http"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.describe.configure({ mode: "serial" })

type FakeTerminal = {
  kept: string
  line: string
  readers: Set<ServerResponse>
}

const PROMPT = "$ "
const OTHER = "00000000-0000-4000-8000-000000000002"
const terminals = new Map<string, FakeTerminal>()

function output(terminal: FakeTerminal, data: string) {
  terminal.kept += data
  for (const reader of terminal.readers) {
    reader.write(sse("output", { type: "output", data }))
  }
}

/** The keys of the owner, as a shell with an echo takes them. */
function typeKeys(terminal: FakeTerminal, data: string) {
  for (const key of data) {
    if (key === "\r") {
      const { line } = terminal
      terminal.line = ""
      const said = line.startsWith("echo ") ? `${line.slice(5)}\r\n` : ""
      output(terminal, `\r\n${said}${PROMPT}`)
    } else {
      terminal.line += key
      output(terminal, key)
    }
  }
}

const base = `^/v1/terminals/${FAKE_THREAD}`

test.beforeAll(async () => {
  runner = await startFakeRunner({
    script: true,
    threads: [
      fakeSummary(),
      fakeSummary({ id: OTHER, title: "Add a dark mode" }),
    ],
    routes: [
      {
        method: "GET",
        path: new RegExp(`${base}$`),
        handle: ({ response }) => {
          response.writeHead(200, { "content-type": "application/json" })
          response.end(
            JSON.stringify({
              terminals: [...terminals.keys()].map((id) => ({
                id,
                exit: null,
              })),
            }),
          )
        },
      },
      {
        method: "POST",
        path: new RegExp(`${base}$`),
        handle: ({ response }) => {
          const id = `terminal-${terminals.size + 1}`
          terminals.set(id, { kept: PROMPT, line: "", readers: new Set() })
          response.writeHead(201, { "content-type": "application/json" })
          response.end(JSON.stringify({ id }))
        },
      },
      {
        method: "GET",
        path: new RegExp(`${base}/([^/]+)$`),
        handle: ({ response, match }) => {
          const terminal = terminals.get(match[1] ?? "")
          if (terminal === undefined) {
            response.writeHead(404).end()
            return
          }
          response.writeHead(200, { "content-type": "text/event-stream" })
          response.write(": open\n\n")
          response.write(sse("output", { type: "output", data: terminal.kept }))
          terminal.readers.add(response)
          response.on("close", () => terminal.readers.delete(response))
        },
      },
      {
        method: "POST",
        path: new RegExp(`${base}/([^/]+)$`),
        handle: ({ request, response, match }) => {
          const terminal = terminals.get(match[1] ?? "")
          if (terminal !== undefined) {
            const { data } = JSON.parse(request.body) as { data: string }
            typeKeys(terminal, data)
          }
          response.writeHead(204).end()
        },
      },
      {
        method: "PUT",
        path: new RegExp(`${base}/([^/]+)$`),
        handle: ({ response }) => {
          response.writeHead(204).end()
        },
      },
    ],
  })
  hidden = await startHiddenApp({
    env: { AGENTS_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  page = hidden.page
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

const creates = () =>
  runner.requests.filter(
    ({ method, path }) =>
      method === "POST" && path === `/v1/terminals/${FAKE_THREAD}`,
  ).length

test("⌃` opens a shell, a hide keeps it, and View > Terminal shows it, also after a visit to another thread", async () => {
  await page.goto(`app://app/threads/${FAKE_THREAD}`)
  await expect(page.getByRole("textbox")).toBeVisible()
  const drawer = page.locator('[data-slot="terminal-drawer"]')
  const screen = drawer.locator(".xterm-rows")

  await page.keyboard.press("Control+Backquote")
  await expect(drawer).toBeVisible()
  await expect(screen).toContainText(PROMPT.trim())
  // The shell takes the keys once it is focused.
  await page.keyboard.type("echo hi")
  await page.keyboard.press("Enter")
  await expect.poll(() => screen.innerText()).toMatch(/echo hi\s+hi\s/)

  // ⌃` from the shell hides the drawer: xterm leaves the key to the app.
  await page.keyboard.press("Control+Backquote")
  await expect(drawer).toBeHidden()

  await hidden.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("terminal")?.click()
  })
  await expect(drawer).toBeVisible()
  await expect.poll(() => screen.innerText()).toMatch(/echo hi\s+hi\s/)
  expect(creates()).toBe(1)
  expect(runner.requests.some(({ method }) => method === "DELETE")).toBe(false)

  // Another thread, then back: the drawer of this thread still shows.
  await page
    .getByRole("link", { name: /Add a dark mode/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${OTHER}`)
  await expect(drawer).toHaveCount(0)
  await page
    .getByRole("link", { name: /Fix the login form/ })
    .first()
    .click()
  await page.waitForURL(`app://app/threads/${FAKE_THREAD}`)
  await expect(drawer).toBeVisible()
  await expect.poll(() => screen.innerText()).toMatch(/echo hi\s+hi\s/)
  expect(creates()).toBe(1)
})
