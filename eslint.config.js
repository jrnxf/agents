import js from "@eslint/js"
import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import reactRefresh from "eslint-plugin-react-refresh"
import tseslint from "typescript-eslint"

// A failed Drizzle query throws an error whose message holds every parameter,
// and a route logs it. `run` throws the driver error. The rules know a query by
// `db.orm`, or by a Drizzle instance in a variable named `orm` or `tx`, in a
// method call. A plain call such as run() or inTransaction() is not checked.
const drizzleQuery =
  "CallExpression[callee.type='MemberExpression'] :matches(MemberExpression[property.name='orm'], MemberExpression[object.name=/^(orm|tx)$/])"
const drizzleRules = [
  {
    selector: `AwaitExpression > ${drizzleQuery}`,
    message: "Await a Drizzle query with run() from platform/db/pool.",
  },
  {
    selector: `ReturnStatement > ${drizzleQuery}`,
    message: "Return a Drizzle query through run() from platform/db/pool.",
  },
]

export default tseslint.config(
  {
    ignores: [
      "node_modules/",
      "dist/",
      "build/",
      "coverage/",
      "web/dist/",
      "playwright-report/",
      "test-results/",
      // Agent worktrees: each one is a full copy of the repository.
      ".claude/",
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // One root, so a copy of the repository below this folder cannot add a second.
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": "error",
    },
  },
  {
    // The Drizzle rules, for the files that the Podman block below leaves out.
    // A later block replaces this rule for the files it matches, so that block
    // repeats them.
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    rules: { "no-restricted-syntax": ["error", ...drizzleRules] },
  },
  {
    // Only the Podman sandbox starts Podman (M4 6.2), so no other module can
    // start a container without the boundary of M4 6.1. The one other
    // container is the egress proxy of a run (M4 6.8), with flags of its own.
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    ignores: ["platform/sandbox/podman*", "platform/sandbox/egress.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/^podman(\\s|$)/]",
          message: "Start Podman only in platform/sandbox/podman*.",
        },
        {
          selector: "TemplateElement[value.raw=/^podman(\\s|$)/]",
          message: "Start Podman only in platform/sandbox/podman*.",
        },
        ...drizzleRules,
      ],
    },
  },
  {
    files: ["web/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
    rules: { "react-refresh/only-export-components": "off" },
  }
)
