// The lint rules of this repository, as an oxlint JS plugin (.oxlintrc.json).

type Node = {
  type: string
  name?: string
  value?: unknown
  object?: Node
  property?: Node
  callee?: Node
}

type Context = {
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

export default {
  meta: { name: "agents" },
  rules: {
    "drizzle-run": drizzleRun,
    "no-raw-sql": noRawSql,
    "podman-boundary": podmanBoundary,
  },
}
