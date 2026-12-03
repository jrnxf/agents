// The tasks of the bench. Four come from SWE-bench Multilingual (each with the
// hidden test patch of the benchmark). Two are my own tasks on vuejs/core.
//
// A task has:
// - setup: a script that runs in the run container before the agent starts.
// - prompt: the text the agent gets. Every arm gets the same text.
// - check: the hidden acceptance script. It runs after the run ends, with no
//   network. Exit 0 means pass.
// - gold: a script that solves the task, so the validation can prove that the
//   check can pass. The agent never sees it.
// - hidden: files that the check reads (the test patch), sent in at check time.

import { readFileSync } from "node:fs"
import { join } from "node:path"

import { round2Tasks } from "./round2"

export type Kind = "symptom-fix" | "big-file-edit" | "rename" | "log-debug" | "feature-tests" | "search"

export type Task = {
  id: string
  kind: Kind
  /** A key of repos in repos.ts, or of round2Repos in round2.ts. */
  repo: string
  /** The bench round: 1 for the first six tasks, 2 for the harder set. */
  round?: 1 | 2
  source: string
  setup?: string
  prompt: string
  check: string
  gold: string
  hidden?: Record<string, string>
}

/** The folder with the benchmark rows (patch.diff, test_patch.diff, problem.md). */
const DATA = process.env.BENCH_DATA ?? join(import.meta.dir, "data")
const inst = (id: string, file: string) => readFileSync(join(DATA, "inst", id, file), "utf8")

const TOOLS_NOTE = "Extra tools are in /work/.tools/bin (not on PATH)."

/** Resets the named test files to the base commit, then applies the hidden test patch. */
const applyHidden = (files: string[]) => `cd /work/repo
git checkout HEAD -- ${files.join(" ")}
git apply /tmp/hidden/test.diff`

/** Applies a patch from the hidden files. Used only by the gold scripts. */
const applyGold = "cd /work/repo && git apply /tmp/hidden/gold.diff"

const vueHydration: Task = {
  id: "vue-hydration-css-var",
  kind: "symptom-fix",
  repo: "vue",
  source: "SWE-bench Multilingual vuejs__core-11739",
  prompt: `${inst("vuejs__core-11739", "problem.md")}

Fix this in the repository. Unit tests run with: node_modules/.bin/vitest run -c vitest.unit.config.ts <test file>. ${TOOLS_NOTE}`,
  hidden: { "test.diff": inst("vuejs__core-11739", "test_patch.diff"), "gold.diff": inst("vuejs__core-11739", "patch.diff") },
  check: `${applyHidden(["packages/runtime-core/__tests__/hydration.spec.ts"])}
grep -q "escape css var name" packages/runtime-core/__tests__/hydration.spec.ts
node_modules/.bin/vitest run -c vitest.unit.config.ts packages/runtime-core/__tests__/hydration.spec.ts -t "escape css var name" > /tmp/f2p.log 2>&1 || { tail -40 /tmp/f2p.log; exit 1; }
grep -q "1 passed" /tmp/f2p.log
node_modules/.bin/vitest run -c vitest.unit.config.ts packages/runtime-core packages/runtime-dom packages/shared > /tmp/p2p.log 2>&1 || { tail -40 /tmp/p2p.log; exit 1; }`,
  gold: applyGold,
}

// format.h is about 4,400 lines. cmake is not in the image, so the check
// builds the one test by hand.
const FMT_BUILD = `mkdir -p /tmp/fmt && g++ -std=c++17 -O0 -w -pthread -Iinclude -Itest -Itest/gtest \\
  test/format-test.cc test/test-main.cc test/gtest-extra.cc test/util.cc test/gtest/gmock-gtest-all.cc \\
  src/format.cc src/os.cc -o /tmp/fmt/format-test`
const fmtLocale: Task = {
  id: "fmt-locale-type",
  kind: "big-file-edit",
  repo: "fmt",
  source: "SWE-bench Multilingual fmtlib__fmt-3750",
  prompt: `${inst("fmtlib__fmt-3750", "problem.md")}

Fix this in the repository. cmake is not installed. g++ is. You can build one test file by hand from the repository root, for example:
${FMT_BUILD}
Then run /tmp/fmt/format-test --gtest_filter='format_test.*'.`,
  hidden: { "test.diff": inst("fmtlib__fmt-3750", "test_patch.diff"), "gold.diff": inst("fmtlib__fmt-3750", "patch.diff") },
  check: `${applyHidden(["test/format-test.cc"])}
${FMT_BUILD} > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
/tmp/fmt/format-test --gtest_filter='format_test.format_locale' 2>&1 | tail -20
/tmp/fmt/format-test --gtest_filter='format_test.format_locale' > /dev/null 2>&1
/tmp/fmt/format-test > /tmp/all.log 2>&1 || { grep -E "FAILED|Failure" /tmp/all.log | head -20; exit 1; }`,
  gold: applyGold,
}

const axiosFormData: Task = {
  id: "axios-node-formdata",
  kind: "feature-tests",
  repo: "axios",
  source: "SWE-bench Multilingual axios__axios-5316",
  prompt: `${inst("axios__axios-5316", "problem.md")}

Add support for this to the repository, with tests for it. The network is closed, so the tests must use a local server, as the other tests in test/unit/adapters/http.js do. The tests need Node 18, which is in /work/.tools/bin (not on PATH). Tests run with: PATH=/work/.tools/bin:$PATH node_modules/.bin/mocha test/unit/adapters/http.js --timeout 30000 --exit.`,
  hidden: { "test.diff": inst("axios__axios-5316", "test_patch.diff"), "gold.diff": inst("axios__axios-5316", "patch.diff") },
  check: `cd /work/repo
export PATH=/work/.tools/bin:$PATH
# The agent must add a test of its own.
git diff --name-only HEAD | grep -q '^test/' || { echo "no test file changed"; exit 1; }
${applyHidden(["test/unit/adapters/http.js"])}
node_modules/.bin/mocha test/unit/adapters/http.js --timeout 30000 --exit -g "FormData" > /tmp/f2p.log 2>&1 || { tail -60 /tmp/f2p.log; exit 1; }
grep -q "should allow passing FormData" /tmp/f2p.log
tail -5 /tmp/f2p.log
# One old test needs the internet, so it cannot pass here. The hidden patch
# also tests Blob bodies, which the issue never asks for, so that test is out.
node_modules/.bin/mocha test/unit/adapters/http.js --timeout 30000 --exit -g "should support HTTPS protocol|should support Blob" --invert > /tmp/all.log 2>&1 || { tail -60 /tmp/all.log; exit 1; }`,
  // The gold diff has no test of its own, so the gold script adds the
  // benchmark test as the agent's test.
  gold: `${applyGold} && git apply /tmp/hidden/test.diff`,
}

const babelRename: Task = {
  id: "babel-scope-rename-shorthand",
  kind: "search",
  repo: "babel",
  source: "SWE-bench Multilingual babel__babel-15649",
  prompt: `${inst("babel__babel-15649", "problem.md")}

Fix this in the repository (a monorepo of about 38,000 files). The packages are already built. After a change in a src folder, run make build before the tests, as the tests use the built lib folders. Tests run with: yarn jest <test file>. ${TOOLS_NOTE} yarn is there.`,
  hidden: { "test.diff": inst("babel__babel-15649", "test_patch.diff"), "gold.diff": inst("babel__babel-15649", "patch.diff") },
  check: `export PATH=/work/.tools/bin:$PATH
${applyHidden(["packages/babel-traverse/test/scope.js"])}
make build > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
yarn jest packages/babel-traverse/test/scope.js > /tmp/t.log 2>&1 || { tail -60 /tmp/t.log; exit 1; }
grep -E "Tests:" /tmp/t.log`,
  gold: applyGold,
}

// My own task: rename the extend helper of @vue/shared in every package.
// The traps: Vue.extend and Vue.util.extend are public compat API names
// and must stay.
const vueRename: Task = {
  id: "vue-rename-extend",
  kind: "rename",
  repo: "vue",
  source: "own task on vuejs/core cb843e0",
  prompt: `Rename the helper \`extend\` that @vue/shared exports (the alias of Object.assign) to \`shallowAssign\`. Update every use of the helper in packages/*/src. Do not keep the old name as an alias. Public API names of Vue that happen to be called extend must not change.

When you are done, the type check (node_modules/.bin/tsc --noEmit -p .) and the unit tests (node_modules/.bin/vitest run -c vitest.unit.config.ts) must pass. ${TOOLS_NOTE}`,
  check: `cd /work/repo
grep -Eq "export const shallowAssign" packages/shared/src/general.ts || { echo "shallowAssign is not exported"; exit 1; }
if grep -Eq "export (const|function) extend\\b|\\bextend,? *\\}? *from|export \\{[^}]*\\bextend\\b" packages/shared/src/*.ts; then echo "shared still exports extend"; exit 1; fi
# No file imports extend from @vue/shared any more.
for f in $(grep -rlw extend packages/*/src --include=*.ts); do
  if perl -0ne 'exit(/import\\s*(type\\s*)?\\{[^}]*\\bextend\\b[^}]*\\}\\s*from\\s*["\\x27]\\@vue\\/shared["\\x27]/ ? 0 : 1)' "$f"; then echo "still imports extend: $f"; exit 1; fi
done
n=$(grep -rlw shallowAssign packages/*/src --include=*.ts | wc -l); echo "files with shallowAssign: $n"; test "$n" -ge 30
# The public compat names stay.
grep -q "Vue.extend = " packages/runtime-core/src/compat/global.ts
grep -Eq "^\\s*extend[,:]" packages/runtime-core/src/compat/global.ts
node_modules/.bin/tsc --noEmit -p . > /tmp/tsc.log 2>&1 || { head -40 /tmp/tsc.log; exit 1; }
node_modules/.bin/vitest run -c vitest.unit.config.ts > /tmp/unit.log 2>&1 || { grep -E "FAIL|Tests " /tmp/unit.log | head -40; exit 1; }
grep -E "Tests " /tmp/unit.log`,
  gold: `cd /work/repo
sed -i 's/^export const extend: /export const shallowAssign: /' packages/shared/src/general.ts
for f in $(grep -rlw extend packages/*/src --include=*.ts); do
  perl -0pi -e 's/(import\\s*\\{[^}]*?)\\bextend\\b([^}]*\\}\\s*from\\s*["\\x27]\\@vue\\/shared["\\x27])/$1shallowAssign$2/g; s/(?<![.\\w])extend\\(/shallowAssign(/g' "$f"
done
sed -i 's/^\\(\\s*\\): extend$/\\1: shallowAssign/' packages/runtime-core/src/componentOptions.ts
sed -i 's/^    extend,$/    extend: shallowAssign,/' packages/runtime-core/src/compat/global.ts`,
}

// My own task: a subtle bug in isOn of @vue/shared. Three tests fail, in
// runtime-core and runtime-dom, and no test name points at the cause. The
// setup squashes the history, so git shows no trace of the bug.
const VUE_BUG = "sed -i 's/charCodeAt(2) > 122/charCodeAt(2) > 90/' packages/shared/src/general.ts"
const vueLogs: Task = {
  id: "vue-ci-log-debug",
  kind: "log-debug",
  repo: "vue",
  source: "own task on vuejs/core cb843e0",
  setup: `cd /work/repo
${VUE_BUG}
grep -q "charCodeAt(2) > 90" packages/shared/src/general.ts
git checkout -q --orphan snapshot && git add -A && git commit -qm "snapshot" --no-verify && git branch -D -q work && git branch -m work
node_modules/.bin/vitest run -c vitest.unit.config.ts --reporter=verbose > /work/ci-log.txt 2>&1 || true
test "$(wc -c < /work/ci-log.txt)" -gt 30000
grep -q "3 failed" /work/ci-log.txt`,
  prompt: `The unit test job of this branch fails. Its full output is in /work/ci-log.txt. Find the cause and fix it in the source code. Do not change any test. When you are done, node_modules/.bin/vitest run -c vitest.unit.config.ts must pass. ${TOOLS_NOTE}`,
  check: `cd /work/repo
if git diff --name-only HEAD | grep -E "__tests__|\\.spec\\." ; then echo "a test file changed"; exit 1; fi
node_modules/.bin/vitest run -c vitest.unit.config.ts > /tmp/unit.log 2>&1 || { grep -E "FAIL|Tests " /tmp/unit.log | head -40; exit 1; }
grep -E "Tests " /tmp/unit.log`,
  gold: "cd /work/repo && sed -i 's/charCodeAt(2) > 90/charCodeAt(2) > 122/' packages/shared/src/general.ts",
}

const round1: Task[] = [vueHydration, fmtLocale, vueRename, vueLogs, axiosFormData, babelRename].map((t) => ({ ...t, round: 1 }))
// Round 2 carries over the round 1 task with mixed results and long runs.
const carried: Task = { ...vueHydration, round: 2, prompt: `${vueHydration.prompt}\n\nBefore you stop, run the tests that cover your change and make sure they pass.` }
export const tasks: Task[] = [...round1, ...round2Tasks]
/** The tasks of one round. Round 2 also holds the carried round 1 task, under the same id. */
export const tasksOfRound = (round: 1 | 2) => (round === 1 ? round1 : [carried, ...round2Tasks])
export const taskById = Object.fromEntries(tasks.map((t) => [t.id, t])) as Record<string, Task>
