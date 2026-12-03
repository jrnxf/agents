// Round 2 of the bench: harder tasks from SWE-bench Verified, the ones that
// the benchmark rates "1-4 hours" or ">4 hours" for a person. Each task uses
// the hidden test patch of the benchmark and the environment spec of the
// SWE-bench harness (the Python version and the install command).
//
// Each instance gets its own golden volume, as each has its own base commit.
// uv (in the version 2 image) puts the Python of the task in /work/.tools and
// a virtual env in /work/.venv, so the run needs no network.

import { readFileSync } from "node:fs"
import { join } from "node:path"

import { clone } from "./repos"
import type { Task } from "./tasks"

const DATA = process.env.BENCH_DATA ?? join(import.meta.dir, "data")

type Meta = {
  repo: string
  instance_id: string
  base_commit: string
  version: string
  difficulty: string
  python: string
  install: string
  pip_packages?: string | string[] | null
  pre_install?: string | string[] | null
  test_cmd: string | string[]
  test_files: string[]
  test_labels: string[]
}

/** The instances of round 2. Each one has a proved check (see validate.ts):
 * it fails on the base commit and passes with the gold patch. Of 14 candidates,
 * sympy 14248 and sphinx 8548 had no provable check, and django 15957 and
 * 16560 and pytest 5787 were dropped as the easiest (6 or 7 of 12 sampled
 * submissions solved them). BENCH_ROUND2 (a comma list) overrides the list. */
export const ROUND2_IDS: string[] = process.env.BENCH_ROUND2
  ? process.env.BENCH_ROUND2.split(",").filter(Boolean)
  : [
      "django__django-11885",
      "django__django-13212",
      "django__django-13344",
      "pydata__xarray-6992",
      "pylint-dev__pylint-8898",
      "pytest-dev__pytest-10356",
      "sphinx-doc__sphinx-9461",
      "sympy__sympy-16597",
      "sympy__sympy-17630",
    ]

const read = (id: string, file: string) => readFileSync(join(DATA, "inst", id, file), "utf8")
const metaOf = (id: string) => JSON.parse(read(id, "meta.json")) as Meta
const list = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v : v ? [v] : [])

const VENV = ". /work/.venv/bin/activate"

/** The test command of the SWE-bench harness, as one shell line. The sphinx
 * spec runs pytest through tox and a plugin; the bench calls pytest itself. */
const testCmd = (m: Meta) => {
  const cmd = list(m.test_cmd).join(" && ")
  return cmd.startsWith("tox ") ? "pytest -rA" : cmd
}

/** uv has no Python 3.6 build, so the django 3.x tasks use 3.8, which they support. */
const pythonOf = (m: Meta) => (m.python === "3.6" ? "3.8" : m.python)

/** Some tests need a UTF-8 locale, as the SWE-bench harness sets for django. */
const LOCALE = "export LANG=C.UTF-8 LC_ALL=C.UTF-8"

/** The pip install command for the packages of the spec, through uv. */
function packages(m: Meta) {
  const p = list(m.pip_packages).join(" ").trim()
  return p ? `uv pip install ${p}` : ""
}

/** The install command of the spec, with pip run through uv. */
function install(m: Meta) {
  return m.install.replace(/^(python -m )?pip install/, "uv pip install")
}

function setupOf(m: Meta) {
  return `${clone(`https://github.com/${m.repo}`, m.base_commit)}
uv python install ${pythonOf(m)}
uv venv -q --python ${pythonOf(m)} /work/.venv
${VENV}
${list(m.pre_install).join("\n")}
# The shallow clone has no tags, so setuptools_scm would call it version 0.1,
# and pytest then refuses its own minversion.
export SETUPTOOLS_SCM_PRETEND_VERSION=${m.version}.0
# Sphinx of this age imports pkg_resources, which uv venvs lack.
uv pip install "setuptools<70"
${packages(m)}
${install(m)}
if [ -f requirements_test_min.txt ]; then uv pip install -r requirements_test_min.txt; fi
python -c "import pytest" 2>/dev/null || uv pip install pytest
python --version`
}

export const round2Repos: Record<string, { setup: string }> = Object.fromEntries(
  ROUND2_IDS.map((id) => [id, { setup: setupOf(metaOf(id)) }])
)

export const round2Tasks: Task[] = ROUND2_IDS.map((id) => {
  const m = metaOf(id)
  const run = `${testCmd(m)} ${m.test_labels.join(" ")}`
  return {
    id,
    round: 2,
    kind: "symptom-fix",
    repo: id,
    source: `SWE-bench Verified ${id} (${m.difficulty})`,
    prompt: `${read(id, "problem.md")}

Fix this in the repository at /work/repo. Python and the packages are in a virtual env: run \`${VENV}\` first. The test suite runs with: ${testCmd(m)} <tests>. Before you stop, run the tests that cover your change and make sure they pass.`,
    hidden: { "test.diff": read(id, "test_patch.diff"), "gold.diff": read(id, "patch.diff") },
    check: `cd /work/repo
${VENV}
${LOCALE}
git checkout HEAD -- ${m.test_files.join(" ")} 2>/dev/null || true
# A test file that is new in the test patch must not exist before the apply.
git clean -fdq -- ${m.test_files.join(" ")}
git apply /tmp/hidden/test.diff
${run} > /tmp/check.log 2>&1 || { tail -60 /tmp/check.log; exit 1; }
tail -5 /tmp/check.log`,
    gold: "cd /work/repo && git apply /tmp/hidden/gold.diff",
  }
})
