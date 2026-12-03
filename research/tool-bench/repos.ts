// The repositories of the bench, each at a pinned commit, and the script that
// clones and installs it into a golden volume. A run starts from a copy of
// its golden volume, so each arm gets the same bytes.

export const clone = (url: string, sha: string) => `mkdir repo && cd repo
git init -q
git remote add origin ${url}
git fetch -q --depth 1 origin ${sha}
git checkout -q FETCH_HEAD
git checkout -q -b work
git remote remove origin
git config user.email bench@example.com
git config user.name bench`

/** Commits what the install changed, so the diff of a run is only the work of the agent. */
export const commitSetup = "cd /work/repo && git add -A && git commit -qm 'bench: setup' --allow-empty --no-verify"

export const repos = {
  vue: {
    sha: "cb843e0be31f9e563ccfc30eca0c06f2a224b505",
    setup: `${clone("https://github.com/vuejs/core", "cb843e0be31f9e563ccfc30eca0c06f2a224b505")}
npm i -g -s --prefix /work/.tools pnpm@9.7.0
/work/.tools/bin/pnpm config set store-dir /work/.pnpm-store
/work/.tools/bin/pnpm install --frozen-lockfile --reporter=silent
git status --short | head`,
  },
  fmt: {
    sha: "5471a2426c432503bdadeab0c03df387bea97463",
    setup: `${clone("https://github.com/fmtlib/fmt", "5471a2426c432503bdadeab0c03df387bea97463")}
ls test | head -50`,
  },
  axios: {
    sha: "65e8d1e28ce829f47a837e45129730e541950d3c",
    setup: `${clone("https://github.com/axios/axios", "65e8d1e28ce829f47a837e45129730e541950d3c")}
PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1 npm install --no-audit --no-fund --loglevel=error
# The mocha of this commit breaks on the Node of the image, so the tests use Node 18.
npm i -g -s --prefix /work/.tools node@18
# The hidden test of the task imports formdata-node, and the run has no network.
npm i --no-save --no-audit --no-fund --loglevel=error formdata-node@5.0.0
/work/.tools/bin/node --version
git status --short | head`,
  },
  three: {
    sha: "8d9f8d50b923d5f8a673590ae138bc5d86a3a256",
    setup: `${clone("https://github.com/mrdoob/three.js", "8d9f8d50b923d5f8a673590ae138bc5d86a3a256")}
PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=1 npm install --no-audit --no-fund --loglevel=error --ignore-scripts
git status --short | head
find . -path ./node_modules -prune -o -path ./.git -prune -o -type f -print | wc -l`,
  },
  babel: {
    sha: "35116224d21e16fb863293f9011d1d6c97ed0bf4",
    setup: `${clone("https://github.com/babel/babel", "35116224d21e16fb863293f9011d1d6c97ed0bf4")}
mkdir -p /work/.tools/bin
printf '#!/bin/sh\\nexec node /work/repo/.yarn/releases/%s "$@"\\n' "$(ls .yarn/releases | head -1)" > /work/.tools/bin/yarn
chmod +x /work/.tools/bin/yarn
export PATH=/work/.tools/bin:$PATH
yarn --version
YARN_ENABLE_GLOBAL_CACHE=0 yarn install --immutable > /tmp/install.log 2>&1 || { tail -50 /tmp/install.log; exit 1; }
make build > /tmp/build.log 2>&1 || { tail -80 /tmp/build.log; exit 1; }
find . -path ./node_modules -prune -o -path ./.git -prune -o -path ./.yarn -prune -o -type f -print | wc -l`,
  },
} as const

export type RepoId = keyof typeof repos

export function goldenRunId(repo: string) {
  return `bench-golden-${repo}`
}
