import { describe, expect, test } from "bun:test"

import { mayUseSecrets } from "./workflows"

// The bugs: a repository whose pull request runs a deploy secret shows no
// warning (S12), or every repository with a plain CI warns, so the owner
// learns to skip the warning.
describe("the workflow warning", () => {
  test.each([
    {
      why: "a secret in a workflow on push",
      text: `on: push
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - run: npm publish
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
`,
      warns: true,
    },
    {
      why: "a secret by a run-time index, on pull_request_target in block form",
      text: `name: preview
"on":
  pull_request_target:
    types: [opened]
jobs:
  deploy:
    steps:
      - run: ./deploy.sh \${{ secrets[matrix.key] }}
`,
      warns: true,
    },
    {
      why: "GITHUB_TOKEN alone, on pull_request",
      text: `on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  check:
    steps:
      - run: gh pr view
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`,
      warns: false,
    },
    {
      why: "a deploy secret on a push to main only",
      text: `on:
  push:
    branches: [main] # and later release/*
jobs:
  deploy:
    steps:
      - run: wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
`,
      warns: false,
    },
    {
      why: "a deploy secret on a workflow_run after CI",
      text: `on:
  workflow_run:
    workflows: [ci]
    types: [completed]
jobs:
  deploy:
    steps:
      - run: ./deploy.sh
        env:
          KEY: \${{ secrets.DEPLOY_KEY }}
`,
      warns: true,
    },
    {
      why: "a secret in a workflow on workflow_dispatch only, with git push in a step",
      text: `on:
  workflow_dispatch:
jobs:
  release:
    steps:
      - run: git push origin HEAD
        env:
          TOKEN: \${{ secrets.RELEASE_TOKEN }}
`,
      warns: false,
    },
    {
      why: "a deploy secret on a push to a release glob",
      text: `on:
  push:
    branches: [main, "release/**"]
jobs:
  deploy:
    steps:
      - run: ./deploy.sh
        env:
          KEY: \${{ secrets.DEPLOY_KEY }}
`,
      warns: false,
    },
    {
      why: "a secret after a # in a run command, on push",
      text: `on: push
jobs:
  deploy:
    steps:
      - run: echo "## Deploy" >> $GITHUB_STEP_SUMMARY && ./deploy --token \${{ secrets.DEPLOY_TOKEN }}
`,
      warns: true,
    },
  ])("$why: warns $warns", ({ text, warns }) => {
    expect(mayUseSecrets(text)).toBe(warns)
  })
})
