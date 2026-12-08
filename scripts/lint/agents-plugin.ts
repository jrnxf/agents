// The lint rules of this repository, as an oxlint JS plugin (.oxlintrc.json).

import { dirname, relative, resolve, sep } from "node:path"

type Node = {
  type: string
  name?: string
  value?: unknown
  object?: Node
  property?: Node
  callee?: Node
  source?: Node | null
}

type Context = {
  cwd: string
  filename: string
  report(report: { node: Node; message: string }): void
}

type Rule = {
  meta: { type: "problem" }
  create(context: Context): Record<string, (node: Node) => void>
}

// A failed Drizzle query throws an error whose message holds every parameter,
// and a route logs it. `run` throws the driver error. The rule knows a query by
// `db.orm`, or by a Drizzle instance in a variable named `orm` or `tx`, in a
// method call. A plain call such as run() or inTransaction() is not checked.
const drizzleQuery =
  "CallExpression[callee.type='MemberExpression'] :matches(MemberExpression[property.name='orm'], MemberExpression[object.name=/^(orm|tx)$/])"

const drizzleRun: Rule = {
  meta: { type: "problem" },
  create(context) {
    return {
      [`AwaitExpression > ${drizzleQuery}`](node) {
        context.report({
          node,
          message: "Await a Drizzle query with run() from platform/db/pool.",
        })
      },
      [`ReturnStatement > ${drizzleQuery}`](node) {
        context.report({
          node,
          message:
            "Return a Drizzle query through run() from platform/db/pool.",
        })
      },
    }
  },
}

// Service code writes its queries with Drizzle (AGENTS.md). A `.query()` call
// on a pg pool, client or Db sends a SQL string, so the rule reports it. A
// query that Drizzle cannot write well keeps it, with a disable comment that
// says why. The GitHub GraphQL client also has a `query` method.
const noRawSql: Rule = {
  meta: { type: "problem" },
  create(context) {
    return {
      "CallExpression[callee.type='MemberExpression']:matches([callee.property.name='query'], [callee.property.value='query'])"(
        node,
      ) {
        if (node.callee?.object?.name === "graphql") return
        context.report({
          node,
          message:
            "Write this query with Drizzle (db.orm) in platform/db/. If Drizzle cannot write it, disable this rule on the line and say why.",
        })
      },
    }
  },
}

// Only the Podman sandbox starts Podman (M4 6.2), so no other module can start
// a container without the boundary of M4 6.1. The one other container is the
// egress proxy of a run (M4 6.8), with flags of its own. The config turns this
// rule off for those files.
const podmanBoundary: Rule = {
  meta: { type: "problem" },
  create(context) {
    const message = "Start Podman only in platform/sandbox/podman*."
    return {
      "Literal[value=/^podman(\\s|$)/]"(node) {
        context.report({ node, message })
      },
      "TemplateElement[value.raw=/^podman(\\s|$)/]"(node) {
        context.report({ node, message })
      },
    }
  },
}

// The chat code (chat/) ships to other apps through the doors
// `@jrnxf/agents/chat/*`, as TypeScript source. The wall has two sides:
// - A file under chat/ imports only other files under chat/, the chat doors,
//   and npm packages. A path out of chat/, or another door of the package,
//   would pull agents code into each app.
// - A file outside chat/ imports chat code only through the doors, as the
//   other apps do. So agents proves the doors before they ship.

function inside(dir: string, path: string): boolean {
  const rest = relative(dir, path)
  return rest !== ".." && !rest.startsWith(`..${sep}`)
}

// The file that a path or a path alias of the repository points to. Null for
// a package or a node: module.
function importTarget(specifier: string, file: string, cwd: string) {
  if (specifier.startsWith(".")) return resolve(dirname(file), specifier)
  // `@/` is web/src in the web app, and the root of the repository elsewhere.
  if (specifier.startsWith("@/")) {
    const web = resolve(cwd, "web")
    const base = inside(web, file) ? resolve(web, "src") : cwd
    return resolve(base, specifier.slice(2))
  }
  if (specifier.startsWith("@platform/")) {
    return resolve(cwd, "platform", specifier.slice("@platform/".length))
  }
  if (specifier.startsWith("/")) return specifier
  return null
}

function chatWallMessage(specifier: string, file: string, cwd: string) {
  const chat = resolve(cwd, "chat")
  const target = importTarget(specifier, file, cwd)
  if (inside(chat, file)) {
    const out =
      (target !== null && !inside(chat, target)) ||
      specifier.startsWith("#") ||
      ((specifier === "@jrnxf/agents" ||
        specifier.startsWith("@jrnxf/agents/")) &&
        !specifier.startsWith("@jrnxf/agents/chat/"))
    return out
      ? `chat/ imports only chat/ and npm packages, not "${specifier}". Pass what it needs in from the app.`
      : null
  }
  return target !== null && inside(chat, target)
    ? `Import chat code through its door (@jrnxf/agents/chat/...), not "${specifier}".`
    : null
}

const chatWall: Rule = {
  meta: { type: "problem" },
  create(context) {
    const check = (node: Node) => {
      const specifier = node.source?.value
      if (typeof specifier !== "string") return
      const message = chatWallMessage(specifier, context.filename, context.cwd)
      if (message !== null) context.report({ node, message })
    }
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    }
  },
}

export default {
  meta: { name: "agents" },
  rules: {
    "chat-wall": chatWall,
    "drizzle-run": drizzleRun,
    "no-raw-sql": noRawSql,
    "podman-boundary": podmanBoundary,
  },
}
