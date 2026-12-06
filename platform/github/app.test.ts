import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync, verify } from "node:crypto"

import { createGitHubClient } from "./app"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"

const repo = "example-owner/example-repo"
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const app = { appId: 123456, privateKey: keys.privateKey }

let github: FakeGitHub

beforeEach(() => {
  github = startFakeGitHub({ installed: [repo] })
})

afterEach(() => github.stop())

// The error of work that must fail.
const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error("Expected a failure.")
    },
    (error: unknown) => error,
  )

describe("the GitHub App client", () => {
  // Contents: read lets a GitHub App create a commit comment (the
  // commit comment permission fact of the spec, and the GitHub
  // credential check got a 201). No App setting can close that write,
  // and the agent needs Contents: read for diffs. So the client is the
  // guard: it sends GET only. This test sends a POST and expects a
  // throw, and the fake GitHub server must record no request.
  test("throws for every method but GET, before a request leaves", async () => {
    const client = createGitHubClient(app, { apiUrl: github.url })

    for (const method of ["POST", "PATCH", "PUT", "DELETE", "post"]) {
      await expect(
        client.request(repo, "commits/abc123/comments", { method }),
      ).rejects.toThrow("GET only")
    }

    expect(github.requests).toEqual([])
  })

  // The bug: a bug of the service moves the default branch, or forces a
  // branch back over the commits of the owner (interactive session 4.2).
  test("moves only a branch under agent/, from one full commit id, with no force", async () => {
    const client = createGitHubClient(app, { apiUrl: github.url })
    const before = "1".repeat(40)
    const after = "2".repeat(40)
    for (const move of [
      { branch: "main", before, after },
      { branch: "agent/../main", before, after },
      { branch: "agent/coder/1", before: "", after },
      { branch: "agent/coder/1", before: "1234567", after },
      { branch: "agent/coder/1", before, after: "HEAD" },
    ]) {
      await expect(client.moveBranch(repo, move)).rejects.toThrow()
    }
    expect(github.requests).toEqual([])

    github.route("", () => Response.json({ node_id: "R_1" }))
    const sent: unknown[] = []
    github.graphql(({ body }) => {
      sent.push(body)
      return Response.json({ data: { updateRefs: { clientMutationId: null } } })
    })
    const move = { branch: "agent/coder/1", before, after }
    expect(await client.moveBranch(repo, move)).toEqual({ moved: true })
    expect(sent).toEqual([
      {
        query: expect.stringContaining("updateRefs") as unknown,
        variables: {
          input: {
            repositoryId: "R_1",
            refUpdates: [
              {
                name: "refs/heads/agent/coder/1",
                beforeOid: before,
                afterOid: after,
                force: false,
              },
            ],
          },
        },
      },
    ])
  })

  // The bug: GitHub refuses every call of a run, because the app token has a
  // bad signature or bad claims.
  test("asks GitHub with an app token that the App key signed", async () => {
    const now = new Date("2026-11-30T12:00:00Z")
    const client = createGitHubClient(app, {
      apiUrl: github.url,
      now: () => now,
    })

    await client.request(repo, "commits/abc123")

    const appCalls = github.requests.slice(0, 2)
    expect(appCalls.map((call) => `${call.method} ${call.path}`)).toEqual([
      `GET /repos/${repo}/installation`,
      "POST /app/installations/1/access_tokens",
    ])
    for (const call of appCalls) {
      const jwt = call.headers.get("authorization")!.replace(/^Bearer /, "")
      const [header, claims, signature] = jwt.split(".") as [
        string,
        string,
        string,
      ]
      const decode = (part: string) =>
        JSON.parse(Buffer.from(part, "base64url").toString()) as unknown
      expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" })
      // GitHub wants iat a minute in the past, and exp 10 minutes from now
      // at most.
      const seconds = now.getTime() / 1000
      expect(decode(claims)).toEqual({
        iss: "123456",
        iat: seconds - 60,
        exp: seconds + 540,
      })
      expect(
        verify(
          "sha256",
          Buffer.from(`${header}.${claims}`),
          keys.publicKey,
          Buffer.from(signature, "base64url"),
        ),
      ).toBe(true)
    }
  })

  // The bug: a read goes out with a token that reaches every repository of the
  // owner, that can write, or that is the app token (M4 spec 6.7).
  test("reads with a read token for that one repository", async () => {
    github.route("commits/:ref", ({ params }) =>
      Response.json({ sha: params.ref }),
    )
    const client = createGitHubClient(app, { apiUrl: github.url })

    const response = await client.request(repo, "commits/abc123")

    expect(await response.json()).toEqual({ sha: "abc123" })
    const [, create, read] = github.requests
    expect(JSON.parse(create!.body)).toEqual({
      repositories: ["example-repo"],
      permissions: { contents: "read" },
    })
    expect(read!.headers.get("authorization")).toBe(
      "Bearer fake-installation-token-1",
    )
  })

  // The bug: each tool call asks GitHub for a new token, or a call fails
  // because the service holds a token past its life of one hour.
  test("keeps the token of a repository for 50 minutes", async () => {
    const other = "example-owner/other-repo"
    await github.stop()
    github = startFakeGitHub({ installed: [repo, other] })
    github.route("commits", () => Response.json([]))
    const start = Date.parse("2026-11-30T12:00:00Z")
    let minutes = 0
    const client = createGitHubClient(app, {
      apiUrl: github.url,
      now: () => new Date(start + minutes * 60_000),
    })
    // The token of the read that goes out now.
    const read = async (name: string) => {
      const response = await client.request(name, "commits")
      expect(response.status).toBe(200)
      return github.requests.at(-1)!.headers.get("authorization")
    }

    const first = await read(repo)
    minutes = 49.9
    expect(await read(repo)).toBe(first)
    // Another repository gets its own token.
    const second = await read(other)
    expect(second).not.toBe(first)
    minutes = 50
    expect(await read(repo)).not.toBe(first)
    expect(await read(other)).toBe(second)

    const created = github.requests.filter((call) => call.method === "POST")
    expect(created).toHaveLength(3)
  })

  // The bug: GitHub ends a token early, and every read of the repository fails
  // until the 50 minutes are over.
  test("replaces a kept token that GitHub refuses", async () => {
    github.route("commits", () => Response.json([]))
    const client = createGitHubClient(app, { apiUrl: github.url })
    await client.request(repo, "commits")
    github.revoke()

    expect((await client.request(repo, "commits")).status).toBe(200)
    expect((await client.request(repo, "commits")).status).toBe(200)

    // The new token is kept too.
    const created = github.requests.filter((call) => call.method === "POST")
    expect(created).toHaveLength(2)
  })

  // A refused token must leave the cache even when no retry is left.
  test("retries a kept token once and forgets every token GitHub refuses", async () => {
    let status = 200
    github.route("commits", () => new Response(null, { status }))
    const client = createGitHubClient(app, { apiUrl: github.url })
    const credentials = async () => {
      const before = github.requests.length
      expect((await client.request(repo, "commits")).status).toBe(status)
      return github.requests
        .slice(before)
        .filter((call) => call.path.endsWith("/commits"))
        .map((call) => call.headers.get("authorization"))
    }

    expect(await credentials()).toEqual(["Bearer fake-installation-token-1"])
    status = 401
    expect(await credentials()).toEqual([
      "Bearer fake-installation-token-1",
      "Bearer fake-installation-token-2",
    ])
    expect(await credentials()).toEqual(["Bearer fake-installation-token-3"])
    status = 403
    expect(await credentials()).toEqual(["Bearer fake-installation-token-4"])
    expect(await credentials()).toEqual(["Bearer fake-installation-token-4"])
  })

  // The bug: a run reads a repository that the owner did not pick, or the
  // model gets an error that does not say why.
  test("names a repository where the App is not installed", async () => {
    const client = createGitHubClient(app, { apiUrl: github.url })

    await expect(
      client.request("example-owner/not-installed", "commits"),
    ).rejects.toThrow(
      "The GitHub App has no installation on example-owner/not-installed.",
    )

    expect(github.requests.map((call) => call.method)).toEqual(["GET"])
  })

  // The bug: a tool puts text of the model into a name or a path, and the
  // request leaves the repository of the call.
  test("sends nothing for a name or a path outside the repository", async () => {
    const client = createGitHubClient(app, { apiUrl: github.url })
    const outside: [string, string][] = [
      ["example-owner", "commits"],
      ["example-owner/..", "commits"],
      ["../example-repo", "commits"],
      [`${repo}/more`, "commits"],
      ["example-owner/example-repo?q=1", "commits"],
      [repo, "../other-repo/commits"],
      [repo, "commits/%2E%2e/%2e%2e/%2e%2e/other-repo"],
      [repo, "..\\other-repo"],
      [repo, "/commits"],
    ]

    for (const [name, path] of outside) {
      await expect(client.request(name, path)).rejects.toThrow()
    }

    expect(github.requests).toEqual([])
  })

  // The bug: the token goes to the log storage, or the signed URL of a log
  // reaches a tool result (criterion 63).
  test("follows a redirect with no token, and hides its URL", async () => {
    github.route("actions/jobs/:id/logs", () =>
      Response.redirect(
        github.download(() => new Response("line one\nline two\n")),
        302,
      ),
    )
    const client = createGitHubClient(app, { apiUrl: github.url })

    const response = await client.request(repo, "actions/jobs/7/logs")

    expect(response.status).toBe(200)
    expect(await response.text()).toBe("line one\nline two\n")
    expect(response.url).toBe("")
    const download = github.requests.at(-1)!
    expect(download.server).toBe("download")
    expect(download.headers.has("authorization")).toBe(false)
  })

  // The bug: the log storage refuses a link, and its answer repeats the
  // signature, which then reaches a tool result (criterion 63).
  test("gives only the status of a refused download", async () => {
    github.route("actions/jobs/:id/logs", () =>
      Response.redirect(
        github.download(
          () => new Response("Bad sig=fake-signature", { status: 403 }),
        ),
        302,
      ),
    )
    const client = createGitHubClient(app, { apiUrl: github.url })

    const response = await client.request(repo, "actions/jobs/7/logs")

    expect(response.status).toBe(403)
    expect(await response.text()).toBe("")
  })

  // The bug: the error of a failed download names the signed URL, and the run
  // records it (criterion 63).
  test("keeps the URL out of the error of a failed download", async () => {
    // It ends the connection before the whole body is out.
    const broken = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket) {
          socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc")
          socket.end()
        },
      },
    })
    // Nothing listens on port 1.
    for (const port of [1, broken.port]) {
      github.route("actions/jobs/:id/logs", () =>
        Response.redirect(
          `http://127.0.0.1:${port}/log?sig=fake-signature`,
          302,
        ),
      )
      const client = createGitHubClient(app, { apiUrl: github.url })

      const error = await failure(
        client
          .request(repo, "actions/jobs/7/logs")
          .then((response) => response.text()),
      )

      expect(String(error)).toContain("download")
      // The whole error, with its properties and its cause.
      expect(Bun.inspect(error)).not.toContain("fake-signature")
    }
    broken.stop(true)
  })

  // The bug: a refused token call puts the app token or an installation token
  // into the error that the model and the log get.
  test("keeps the credentials out of a refused token call", async () => {
    for (const refused of ["installation", "access_tokens"]) {
      let credential = ""
      // Each refusal repeats the credential and a token in its body.
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          credential = request.headers.get("authorization")!.slice(7)
          if (!request.url.endsWith(refused)) return Response.json({ id: 1 })
          return Response.json(
            { message: `Bad ${credential} fake-installation-token` },
            { status: 422 },
          )
        },
      })
      const client = createGitHubClient(app, {
        apiUrl: server.url.origin,
      })

      const error = await failure(client.request(repo, "commits"))
      await server.stop(true)

      expect(String(error)).toContain("422")
      expect(Bun.inspect(error)).not.toContain(credential)
      expect(Bun.inspect(error)).not.toContain("fake-installation-token")
    }
  })

  // The start form lists these names to the owner (M4 6.15). The risk: the
  // token of the list reaches the content of each repository.
  test("lists the repositories with a token that reads only metadata, newest push first, with no archived one", async () => {
    await github.stop()
    github = startFakeGitHub({
      installed: ["one/old", "two/new", "three/archived"],
      facts: {
        "one/old": { pushedAt: "2026-01-01T00:00:00Z" },
        "two/new": { pushedAt: "2026-06-01T00:00:00Z", private: true },
        "three/archived": { archived: true, pushedAt: "2026-12-01T00:00:00Z" },
      },
    })
    const client = createGitHubClient(app, { apiUrl: github.url })

    const found = await client.repositories()

    expect(found.map((repository) => repository.fullName)).toEqual([
      "two/new",
      "one/old",
    ])
    expect(found[0]?.private).toBe(true)
    const tokenBodies = github.requests
      .filter((request) => request.path.endsWith("/access_tokens"))
      .map((request) => JSON.parse(request.body) as unknown)
    expect(tokenBodies).toEqual([
      { permissions: { metadata: "read" } },
      { permissions: { metadata: "read" } },
      { permissions: { metadata: "read" } },
    ])
  })
})
