// All data is invented. Nothing here comes from a real system.

export type RunStatus =
  "running" | "waiting" | "failed" | "succeeded" | "cancelled" | "scheduled"

export type Pool = "plan" | "api"

export type Agent = {
  id: string
  blurb: string
  file: string
  setup: boolean
  trigger: {
    kind: "schedule" | "event" | "manual"
    label: string
    detail: string
  }
  next: string
  nextSub: string
  pool: Pool
  model: string
  avgCost: string
  avgDur: string
  budget: string
  used: string
  usedPct: number
  atLimit: string
  policy: { tool: string; rule: "auto" | "ask"; note: string }[]
  mcp: { name: string; tools: number; note: string }[]
  kv: { key: string; value: string; updated: string }[]
  stripNote: string
  input: {
    label: string
    placeholder: string
    example: string
    required: boolean
  }
}

export type StripState = "ok" | "fail" | "cancel" | "run" | "wait"

export const NOW = "Fri 27 Nov, 14:22"

export const agents: Agent[] = [
  {
    id: "deep-research",
    blurb: "Long research task with sources",
    file: "agents/deep-research.ts",
    setup: true,
    trigger: {
      kind: "manual",
      label: "Manual start",
      detail: "You start it with a question.",
    },
    next: "Running now",
    nextSub: "run #37",
    pool: "plan",
    model: "Opus",
    avgCost: "14%",
    avgDur: "30 to 60 min",
    budget: "40% of each plan window",
    used: "18% of this window",
    usedPct: 45,
    atLimit: "The run stops at its next step and asks you.",
    policy: [
      { tool: "web_search", rule: "auto", note: "Read only" },
      { tool: "fetch", rule: "auto", note: "Read only" },
      { tool: "memory.get", rule: "auto", note: "Key-value store" },
      { tool: "memory.set", rule: "auto", note: "Key-value store" },
      {
        tool: "github.create_issue",
        rule: "ask",
        note: "Writes to acme/platform",
      },
    ],
    mcp: [
      { name: "search", tools: 2, note: "web_search, fetch" },
      { name: "github", tools: 1, note: "create_issue only" },
    ],
    kv: [
      {
        key: "research/webhooks/notes",
        value: "3 notes, 1.4 kB",
        updated: "Fri 14:21",
      },
      {
        key: "research/webhooks/sources",
        value: "11 URLs",
        updated: "Fri 14:21",
      },
      {
        key: "research/queues/notes",
        value: "5 notes, 2.2 kB",
        updated: "Tue 16:40",
      },
      {
        key: "prefs/source_rank",
        value: '"primary docs first"',
        updated: "12 Nov",
      },
    ],
    stripNote: "5 passed, 1 cancelled",
    input: {
      label: "Question",
      placeholder: "What should the agent research?",
      example:
        "Idempotency keys: how long do the major payment APIs keep them, and what happens on reuse?",
      required: true,
    },
  },
  {
    id: "ci-watcher",
    blurb: "Reads a failed CI run and files an issue",
    file: "agents/ci-watcher.ts",
    setup: true,
    trigger: {
      kind: "event",
      label: "CI run failed",
      detail:
        "Webhook check_run.completed with conclusion failure, from acme/web-app.",
    },
    next: "On the next event",
    nextSub: "last event 14:19",
    pool: "api",
    model: "Haiku",
    avgCost: "$0.06",
    avgDur: "about 2 min",
    budget: "$15.00 per month",
    used: "$1.56 in November",
    usedPct: 10,
    atLimit: "New runs wait in the queue. You get a notification.",
    policy: [
      { tool: "ci.get_run", rule: "auto", note: "Read only" },
      { tool: "ci.get_logs", rule: "auto", note: "Read only" },
      { tool: "github.search_issues", rule: "auto", note: "Read only" },
      {
        tool: "github.create_issue",
        rule: "ask",
        note: "Writes to acme/web-app",
      },
      { tool: "github.comment", rule: "ask", note: "Writes to acme/web-app" },
    ],
    mcp: [
      {
        name: "github",
        tools: 3,
        note: "search_issues, create_issue, comment",
      },
      { name: "ci", tools: 2, note: "get_run, get_logs" },
    ],
    kv: [
      { key: "last_event_id", value: '"evt_9f31c2"', updated: "Fri 14:19" },
      {
        key: "flaky/e2e-checkout",
        value: "3 of last 5 runs",
        updated: "Fri 14:20",
      },
      {
        key: "flaky/unit-cart-totals",
        value: "1 of last 5 runs",
        updated: "Wed 09:12",
      },
      { key: "issue_for/e2e-login", value: "#455", updated: "19 Nov" },
    ],
    stripNote: "8 passed, 1 failed",
    input: {
      label: "CI run",
      placeholder: "A CI run number or URL in acme/web-app",
      example: "4812",
      required: true,
    },
  },
  {
    id: "daily-digest",
    blurb: "Morning summary of feeds and mail",
    file: "agents/daily-digest.ts",
    setup: true,
    trigger: {
      kind: "schedule",
      label: "Daily at 07:00",
      detail: "Cron 0 7 * * * in Europe/Berlin.",
    },
    next: "Tomorrow 07:00",
    nextSub: "in 16h 38m",
    pool: "api",
    model: "Haiku",
    avgCost: "$0.18",
    avgDur: "about 4 min",
    budget: "$10.00 per month",
    used: "$4.86 in November",
    usedPct: 49,
    atLimit: "New runs wait in the queue. You get a notification.",
    policy: [
      { tool: "rss.fetch", rule: "auto", note: "Read only" },
      { tool: "fetch", rule: "auto", note: "Read only" },
      { tool: "kv.get", rule: "auto", note: "Key-value store" },
      { tool: "kv.set", rule: "auto", note: "Key-value store" },
      { tool: "mail.send", rule: "auto", note: "Only to you@example.com" },
    ],
    mcp: [{ name: "mail", tools: 1, note: "send" }],
    kv: [
      {
        key: "last_sent_at",
        value: '"2026-11-27T07:04:12+01:00"',
        updated: "Fri 07:04",
      },
      { key: "seen_ids", value: "1,284 ids, 31 kB", updated: "Fri 07:03" },
      { key: "feeds", value: "9 URLs", updated: "3 Nov" },
      { key: "recipient", value: '"you@example.com"', updated: "1 Oct" },
    ],
    stripNote: "9 passed, 1 failed",
    input: {
      label: "Note for this run",
      placeholder: "Optional. For example: only the last 12 hours.",
      example: "",
      required: false,
    },
  },
  {
    id: "pr-agent",
    blurb: "Coding agent that opens a pull request",
    file: "agents/pr-agent.ts",
    setup: false,
    trigger: { kind: "manual", label: "Not set up yet", detail: "" },
    next: "None",
    nextSub: "",
    pool: "plan",
    model: "Opus",
    avgCost: "",
    avgDur: "",
    budget: "Not set",
    used: "No runs",
    usedPct: 0,
    atLimit: "",
    policy: [],
    mcp: [],
    kv: [],
    stripNote: "No runs",
    input: { label: "Task", placeholder: "", example: "", required: true },
  },
]

export const agentById = (id: string) => agents.find((a) => a.id === id)!

export type Run = {
  id: string
  agent: string
  n: number
  status: RunStatus
  title: string
  trigger: "Manual" | "Schedule" | "Webhook" | "Retry"
  started: string
  dur: string
  cost: string
  tokens: string
  /** The result sentence. */
  summary: string
  /** Calendar day, YYYY-MM-DD, and start time, HH:MM. */
  day: string
  time: string
  /** Duration in seconds. Drives the bar height. */
  secs: number
  /** Runs with the same fold label fold into one line in the feed. */
  fold?: string
  /** The failing step, for a failed run. */
  fail?: { step: number; tool: string; message: string }
  /** Seconds elapsed at page load, for live runs. */
  elapsed?: number
  transcript: string
  phase?: string
}

export const TODAY = "2026-11-27"
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MO = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const utc = (day: string) => new Date(`${day}T00:00:00Z`)
export const addDays = (day: string, n: number) =>
  new Date(utc(day).getTime() + n * 86_400_000).toISOString().slice(0, 10)
export const weekday = (day: string) => WD[utc(day).getUTCDay()]
/** "27 Nov" */
export const dayMonth = (day: string) =>
  `${utc(day).getUTCDate()} ${MO[utc(day).getUTCMonth()]}`
/** "Fri 27 Nov" */
export const dayLabel = (day: string) => `${weekday(day)} ${dayMonth(day)}`
/** "Fri 14:17" in this week, "12 Nov 16:20" before it. */
export const startedLabel = (day: string, time: string) =>
  day >= "2026-11-21" ? `${weekday(day)} ${time}` : `${dayMonth(day)} ${time}`
export const fmtDur = (secs: number) =>
  `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`

type Row = {
  n: number
  day: string
  time: string
  status: RunStatus
  secs: number
  cost: string
  summary: string
  title: string
  fold?: string
  fail?: Run["fail"]
}

const rows = (agent: string, trigger: Run["trigger"], list: Row[]): Run[] =>
  list.map((r) => ({
    id: `${agent}-${r.n}`,
    agent,
    trigger,
    tokens: "",
    transcript: "generic",
    started: startedLabel(r.day, r.time),
    dur: fmtDur(r.secs),
    ...r,
  }))

const NO_ACTION = "No action. The failure was a cancelled job"

const ciRows: Row[] = [
  {
    n: 210,
    day: "2026-11-26",
    time: "17:31",
    status: "succeeded",
    secs: 104,
    cost: "$0.06",
    summary: "Commented on issue #455",
    title: "CI run 4801 failed: e2e-login",
  },
  {
    n: 209,
    day: "2026-11-26",
    time: "12:08",
    status: "succeeded",
    secs: 122,
    cost: "$0.06",
    summary: "Created issue #479",
    title: "CI run 4796 failed: lint",
  },
  {
    n: 208,
    day: "2026-11-25",
    time: "16:50",
    status: "succeeded",
    secs: 41,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4788 failed: build",
  },
  {
    n: 207,
    day: "2026-11-25",
    time: "09:12",
    status: "succeeded",
    secs: 130,
    cost: "$0.07",
    summary: "Created issue #476",
    title: "CI run 4779 failed: unit-cart-totals",
  },
  {
    n: 206,
    day: "2026-11-24",
    time: "15:27",
    status: "succeeded",
    secs: 99,
    cost: "$0.06",
    summary: "Commented on issue #455",
    title: "CI run 4770 failed: e2e-login",
  },
  {
    n: 205,
    day: "2026-11-24",
    time: "11:03",
    status: "cancelled",
    secs: 72,
    cost: "$0.04",
    summary: "You denied github.create_issue",
    title: "CI run 4764 failed: e2e-search",
  },
  {
    n: 204,
    day: "2026-11-19",
    time: "10:52",
    status: "succeeded",
    secs: 38,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4741 failed: build",
    fold: "no action",
  },
  {
    n: 203,
    day: "2026-11-19",
    time: "10:47",
    status: "succeeded",
    secs: 36,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4740 failed: build",
    fold: "no action",
  },
  {
    n: 202,
    day: "2026-11-19",
    time: "10:41",
    status: "succeeded",
    secs: 40,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4739 failed: build",
    fold: "no action",
  },
  {
    n: 201,
    day: "2026-11-12",
    time: "16:20",
    status: "succeeded",
    secs: 118,
    cost: "$0.06",
    summary: "Created issue #455",
    title: "CI run 4702 failed: e2e-login",
  },
  {
    n: 200,
    day: "2026-11-12",
    time: "09:05",
    status: "succeeded",
    secs: 96,
    cost: "$0.05",
    summary: "Commented on issue #441",
    title: "CI run 4695 failed: unit-search-rank",
  },
  {
    n: 199,
    day: "2026-11-05",
    time: "14:33",
    status: "succeeded",
    secs: 35,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4660 failed: deploy-preview",
    fold: "no action",
  },
  {
    n: 198,
    day: "2026-11-05",
    time: "14:31",
    status: "succeeded",
    secs: 37,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4659 failed: deploy-preview",
    fold: "no action",
  },
  {
    n: 197,
    day: "2026-11-05",
    time: "14:28",
    status: "succeeded",
    secs: 39,
    cost: "$0.03",
    summary: NO_ACTION,
    title: "CI run 4658 failed: deploy-preview",
    fold: "no action",
  },
  {
    n: 196,
    day: "2026-11-05",
    time: "14:02",
    status: "succeeded",
    secs: 125,
    cost: "$0.07",
    summary: "Created issue #441",
    title: "CI run 4655 failed: unit-search-rank",
  },
  {
    n: 195,
    day: "2026-10-29",
    time: "11:15",
    status: "succeeded",
    secs: 101,
    cost: "$0.06",
    summary: "Commented on issue #430",
    title: "CI run 4611 failed: e2e-signup",
  },
  {
    n: 194,
    day: "2026-10-29",
    time: "08:40",
    status: "failed",
    secs: 93,
    cost: "$0.05",
    summary: "github.search_issues hit the rate limit at step 6",
    title: "CI run 4608 failed: e2e-signup",
    fail: {
      step: 6,
      tool: "github.search_issues",
      message: "returned 403. The rate limit was reached. 3 attempts failed.",
    },
  },
]

const drRows: Row[] = [
  {
    n: 35,
    day: "2026-11-26",
    time: "15:10",
    status: "succeeded",
    secs: 2480,
    cost: "13%",
    summary: "Report saved, 9 sources",
    title: "Rate limits: token bucket against sliding window",
  },
  {
    n: 34,
    day: "2026-11-25",
    time: "13:30",
    status: "succeeded",
    secs: 3125,
    cost: "16%",
    summary: "Report saved, 14 sources",
    title: "Postgres advisory locks for job queues",
  },
  {
    n: 33,
    day: "2026-11-24",
    time: "16:02",
    status: "succeeded",
    secs: 2028,
    cost: "11%",
    summary: "Report saved, 7 sources",
    title: "SSE against WebSocket for token streams",
  },
  {
    n: 32,
    day: "2026-11-23",
    time: "10:15",
    status: "succeeded",
    secs: 2851,
    cost: "15%",
    summary: "Report saved, 12 sources",
    title: "Durable timers: how workflow engines sleep for days",
  },
  {
    n: 31,
    day: "2026-11-18",
    time: "11:40",
    status: "succeeded",
    secs: 2210,
    cost: "12%",
    summary: "Report saved, 8 sources",
    title: "Outbox pattern: polling against log tailing",
  },
  {
    n: 30,
    day: "2026-11-12",
    time: "14:05",
    status: "failed",
    secs: 3310,
    cost: "40%",
    summary: "Stopped at the 40% plan budget at step 44",
    title: "Vector indexes: HNSW against IVF at 10 million rows",
    fail: {
      step: 44,
      tool: "budget",
      message: "The run used 40% of the plan window. The platform stopped it.",
    },
  },
  {
    n: 29,
    day: "2026-11-10",
    time: "09:30",
    status: "succeeded",
    secs: 1930,
    cost: "10%",
    summary: "Report saved, 6 sources",
    title: "Cron in containers: missed fires and catch-up",
  },
  {
    n: 28,
    day: "2026-11-04",
    time: "15:45",
    status: "succeeded",
    secs: 2640,
    cost: "14%",
    summary: "Report saved, 11 sources",
    title: "Webhooks: signature schemes of five vendors",
  },
  {
    n: 27,
    day: "2026-10-28",
    time: "10:20",
    status: "succeeded",
    secs: 3480,
    cost: "18%",
    summary: "Report saved, 15 sources",
    title: "SQLite in production: write contention limits",
  },
]

/** One digest each day for five weeks. One failed. One day has no run. */
export const missed = [
  {
    agent: "daily-digest",
    day: "2026-11-14",
    time: "07:00",
    why: "The schedule did not fire. The machine was off from Fri 23:10 to Sat 09:40.",
  },
]

const ddRows: Row[] = (() => {
  const out: Row[] = []
  let n = 187
  for (let i = 1; i <= 32; i++) {
    const day = addDays(TODAY, -i)
    if (day === "2026-11-14") continue
    const items = 6 + ((i * 7) % 13)
    if (day === "2026-11-23") {
      out.push({
        n: n--,
        day,
        time: "07:00",
        status: "failed",
        secs: 302,
        cost: "$0.19",
        summary: "mail.send timed out at step 9",
        title: `Digest for ${dayLabel(day)}`,
        fail: {
          step: 9,
          tool: "mail.send",
          message: "timed out after 30 s. 3 attempts failed.",
        },
      })
      continue
    }
    out.push({
      n: n--,
      day,
      time: "07:00",
      status: "succeeded",
      secs: 190 + ((i * 53) % 95),
      cost: `$0.${14 + ((i * 5) % 9)}`,
      summary: `Digest sent, ${items} items`,
      title: `Digest for ${dayLabel(day)}`,
      fold: "digest sent",
    })
  }
  return out
})()

export const initialRuns: Run[] = [
  {
    id: "ci-watcher-212",
    agent: "ci-watcher",
    n: 212,
    status: "waiting",
    title: "CI run 4812 failed: e2e-checkout",
    trigger: "Webhook",
    started: "Fri 14:17",
    day: TODAY,
    time: "14:17",
    secs: 112,
    dur: "1:52 active",
    cost: "$0.07",
    tokens: "18,420",
    summary: "Wants to create an issue in acme/web-app",
    transcript: "ci212",
    phase: "waiting",
  },
  {
    id: "deep-research-37",
    agent: "deep-research",
    n: 37,
    status: "running",
    title: "Webhook retries: backoff, jitter and dead-letter policy",
    trigger: "Manual",
    started: "Fri 14:00",
    day: TODAY,
    time: "14:00",
    secs: 1334,
    dur: "22:14",
    cost: "18%",
    tokens: "412,380",
    summary: "Step 31. Compares the retry windows of two sources",
    elapsed: 22 * 60 + 14,
    transcript: "dr37",
  },
  {
    id: "ci-watcher-211",
    agent: "ci-watcher",
    n: 211,
    status: "failed",
    title: "CI run 4809 failed: unit-cart-totals",
    trigger: "Webhook",
    started: "Fri 11:42",
    day: TODAY,
    time: "11:42",
    secs: 68,
    dur: "1m 08s",
    cost: "$0.04",
    tokens: "9,860",
    summary: "ci.get_logs returned 502 at step 3",
    fail: {
      step: 3,
      tool: "ci.get_logs",
      message: "returned 502 Bad Gateway. 3 attempts failed.",
    },
    transcript: "ci211",
  },
  {
    id: "deep-research-36",
    agent: "deep-research",
    n: 36,
    status: "cancelled",
    title: "Queue consumers: at-least-once delivery and dedupe windows",
    trigger: "Manual",
    started: "Fri 10:05",
    day: TODAY,
    time: "10:05",
    secs: 760,
    dur: "12m 40s",
    cost: "6%",
    tokens: "148,210",
    summary: "You cancelled it at step 12",
    transcript: "dr36",
  },
  {
    id: "daily-digest-188",
    agent: "daily-digest",
    n: 188,
    status: "succeeded",
    title: "Digest for Fri 27 Nov",
    trigger: "Schedule",
    started: "Fri 07:00",
    day: TODAY,
    time: "07:00",
    secs: 252,
    dur: "4m 12s",
    cost: "$0.18",
    tokens: "61,340",
    summary: "Digest sent, 14 items",
    fold: "digest sent",
    transcript: "dd188",
  },
  ...rows("ci-watcher", "Webhook", ciRows),
  ...rows("deep-research", "Manual", drRows),
  ...rows("daily-digest", "Schedule", ddRows),
]

const toStrip: Record<RunStatus, StripState> = {
  succeeded: "ok",
  failed: "fail",
  cancelled: "cancel",
  running: "run",
  waiting: "wait",
  scheduled: "ok",
}
/** The last runs of an agent as pass or fail, oldest first. */
export const stripOf = (agent: string, runs: Run[], count = 11): StripState[] =>
  runs
    .filter((r) => r.agent === agent)
    .sort((a, b) => b.n - a.n)
    .slice(0, count)
    .reverse()
    .map((r) => toStrip[r.status])

export const scheduled = {
  agent: "daily-digest",
  when: "Sat 07:00",
  inWords: "in 16h 38m",
  est: "4m est.",
}

/* ------------------------------------------------------------------
   Transcript steps
------------------------------------------------------------------ */

export type Source = { n: number; host: string; title: string; url: string }

export type Step = {
  id: string
  n?: number
  kind: "marker" | "user" | "text" | "reasoning" | "tool" | "plan" | "group"
  /** Shown without a click. */
  dur?: string
  cost?: string
  tokens?: string
  /** text, reasoning, user, marker */
  text?: string
  cites?: Source[]
  /** tool */
  tool?: string
  arg?: string
  result?: string
  input?: string
  output?: string
  state?: "done" | "error" | "approval" | "denied"
  approval?: {
    question: string
    effect: string
    fields: { label: string; value: string; mono?: boolean }[]
    body: string
    why: string
  }
  error?: { message: string; frames: string[] }
  reused?: boolean
  /** plan */
  plan?: {
    title: string
    done: number
    items: { label: string; state: "done" | "running" | "pending" }[]
  }
  /** group */
  group?: {
    label: string
    items: {
      icon: "search" | "fetch" | "memory" | "text"
      label: string
      dur: string
    }[]
  }
  /** Playback only: how long a tool call takes in the demo. */
  playMs?: number
}

export const sources: Source[] = [
  {
    n: 1,
    host: "docs.example.com",
    title: "Webhook retries and the dead-letter queue",
    url: "https://docs.example.com/webhooks/retries",
  },
  {
    n: 2,
    host: "blog.example.net",
    title: "Retry patterns we learned the hard way",
    url: "https://blog.example.net/retry-patterns",
  },
  {
    n: 3,
    host: "eng.example.org",
    title: "Exponential backoff and jitter, measured",
    url: "https://eng.example.org/backoff-jitter",
  },
]

const fetchInput = `{
  "url": "https://docs.example.com/webhooks/retries",
  "max_tokens": 8000
}`

const fetchOutput = `200 OK  text/html  48 kB  6,120 tokens

A failed delivery is retried 16 times over 72 hours.
The delay starts at 5 s, doubles each time, and uses full jitter.
After the last attempt the event moves to the dead-letter queue.
Events stay in the dead-letter queue for 30 days.`

export const dr37Task =
  "Webhook retries: backoff, jitter and dead-letter policy. Compare what the primary docs say with what our platform does. File an issue if we should change something."

export const dr37Base: Step[] = [
  {
    id: "m0",
    kind: "marker",
    text: "Started by hand · Fri 14:00 · Opus on plan limits",
  },
  { id: "u0", kind: "user", text: dr37Task },
  {
    id: "p1",
    n: 1,
    kind: "plan",
    dur: "9.2s",
    cost: "0.6%",
    tokens: "4,210 in · 318 out",
    plan: {
      title: "Plan: webhook retry policy",
      done: 3,
      items: [
        {
          label: "Collect the retry schedules that vendors document",
          state: "done",
        },
        { label: "Read our own retry code path and notes", state: "done" },
        { label: "Find where the sources disagree", state: "done" },
        { label: "Compare full jitter with equal jitter", state: "running" },
        {
          label: "Write the report and file an issue if needed",
          state: "pending",
        },
      ],
    },
  },
  {
    id: "g2",
    kind: "group",
    dur: "21m 29s",
    cost: "15.6%",
    tokens: "324,358 tokens",
    group: {
      label: "Steps 2 to 26",
      items: [
        { icon: "search", label: "Searched the web 6 times", dur: "11.4s" },
        { icon: "fetch", label: "Read 11 pages", dur: "24.9s" },
        { icon: "memory", label: "Read and wrote 4 notes", dur: "0.9s" },
        { icon: "text", label: "Wrote 4 model turns", dur: "20m 52s" },
      ],
    },
  },
  {
    id: "s27",
    n: 27,
    kind: "reasoning",
    dur: "5.8s",
    cost: "0.8%",
    tokens: "38,420 in · 164 out",
    text: "Two sources disagree on the retry window. One says 24 hours and one says 72. The blog post is from 2023 and may describe an older schedule. I will check my notes from the last run, then read the primary doc.",
  },
  {
    id: "s28",
    n: 28,
    kind: "tool",
    tool: "memory.get",
    arg: "research/webhooks/notes",
    result: "3 notes, 1.4 kB",
    dur: "0.2s",
    cost: "no cost",
    state: "done",
    input: `{
  "key": "research/webhooks/notes"
}`,
    output: `[
  "Our retry window is 24 h with equal jitter (retry.ts, line 41).",
  "Dead-letter events are kept for 7 days.",
  "Open question: which window do the vendors use?"
]`,
  },
  {
    id: "s29",
    n: 29,
    kind: "tool",
    tool: "web_search",
    arg: '"webhook retry schedule exponential backoff jitter max window"',
    result: "8 results",
    dur: "1.8s",
    cost: "no cost",
    state: "done",
    input: `{
  "query": "webhook retry schedule exponential backoff jitter max window",
  "max_results": 8
}`,
    output: `1. docs.example.com/webhooks/retries     Webhook retries and the dead-letter queue
2. eng.example.org/backoff-jitter         Exponential backoff and jitter, measured
3. blog.example.net/retry-patterns        Retry patterns we learned the hard way
... 5 more results`,
  },
  {
    id: "s30",
    n: 30,
    kind: "tool",
    tool: "fetch",
    arg: "docs.example.com/webhooks/retries",
    result: "200 OK, 6,120 tokens",
    dur: "2.4s",
    cost: "no cost",
    state: "done",
    input: fetchInput,
    output: fetchOutput,
  },
]

export const dr37Script: Step[] = [
  {
    id: "s31",
    n: 31,
    kind: "text",
    dur: "31.0s",
    cost: "1.1%",
    tokens: "44,910 in · 402 out",
    text: "The primary doc sets a 72-hour window with 16 attempts.{1} The 24-hour figure comes from a blog post about the older v1 schedule.{2} I will treat 72 hours as current. Next I will compare full jitter against equal jitter for the first five attempts, because that is where our platform differs.",
    cites: [sources[0]!, sources[1]!],
  },
  {
    id: "s32",
    n: 32,
    kind: "tool",
    tool: "fetch",
    arg: "eng.example.org/backoff-jitter",
    result: "200 OK, 4,870 tokens",
    dur: "2.1s",
    cost: "no cost",
    state: "done",
    playMs: 1800,
    input: `{
  "url": "https://eng.example.org/backoff-jitter",
  "max_tokens": 8000
}`,
    output: `200 OK  text/html  36 kB  4,870 tokens

Full jitter picks a delay between 0 and the cap.
Equal jitter keeps half of the cap and randomises the rest.
In the test with 100 clients, full jitter finished with 38% fewer calls.`,
  },
  {
    id: "s33",
    n: 33,
    kind: "text",
    dur: "18.4s",
    cost: "0.7%",
    tokens: "49,790 in · 233 out",
    text: "The measurement favours full jitter: 38% fewer calls with 100 clients.{3} Our platform uses equal jitter and a 24-hour window. Both differ from the primary doc. I will write the comparison table next.",
    cites: [sources[2]!],
  },
]

/* ---- ci-watcher #212: waits for approval ---- */

const issueBody = `The job e2e-checkout failed on main at 14:17 (run #4812).
The same test failed in 3 of the last 5 runs.

Assertion: expected total 42.00, got 0.00
File: e2e/checkout.spec.ts, line 88

First bad run: #4803 (Thu 26 Nov, 16:02)
Suspect: the cart total is read before the price request ends.

Logs: https://ci.example.com/acme/web-app/runs/4812`

export const ci212Approval: NonNullable<Step["approval"]> = {
  question: "Create an issue in acme/web-app?",
  effect: "Creates 1 issue and notifies 2 watchers. Nothing else changes.",
  fields: [
    {
      label: "Title",
      value: "CI: checkout e2e test fails on main (3 of last 5 runs)",
    },
    { label: "Labels", value: "ci, flaky-test", mono: true },
  ],
  body: issueBody,
  why: "The failure repeats and no open issue covers it.",
}

export const ci212Base: Step[] = [
  {
    id: "m0",
    kind: "marker",
    text: "Started by webhook · check_run.completed · Fri 14:17 · Haiku on API credits",
  },
  {
    id: "s1",
    n: 1,
    kind: "tool",
    tool: "ci.get_run",
    arg: "4812",
    result: "failed, 1 of 14 jobs",
    dur: "0.6s",
    cost: "no cost",
    state: "done",
    input: `{ "repo": "acme/web-app", "run": 4812 }`,
    output: `run 4812  branch main  commit 8c1f2ab  conclusion failure
jobs: 13 passed, 1 failed (e2e-checkout)`,
  },
  {
    id: "s2",
    n: 2,
    kind: "text",
    dur: "3.2s",
    cost: "$0.01",
    tokens: "2,140 in · 71 out",
    text: "One job failed: e2e-checkout. I will read its log and check how often it failed before.",
  },
  {
    id: "s3",
    n: 3,
    kind: "tool",
    tool: "ci.get_logs",
    arg: "run 4812, e2e-checkout",
    result: "412 lines, 1 failed test",
    dur: "1.4s",
    cost: "no cost",
    state: "done",
    input: `{ "repo": "acme/web-app", "run": 4812, "job": "e2e-checkout", "tail": 400 }`,
    output: `  checkout
    ✓ adds an item to the cart (1.2s)
    ✗ shows the order total (4.8s)
      expected total 42.00, got 0.00
      at e2e/checkout.spec.ts:88:27

1 failed, 11 passed`,
  },
  {
    id: "s4",
    n: 4,
    kind: "tool",
    tool: "memory.get",
    arg: "flaky/e2e-checkout",
    result: "2 of last 4 runs",
    dur: "0.1s",
    cost: "no cost",
    state: "done",
    input: `{ "key": "flaky/e2e-checkout" }`,
    output: `{ "failed": 2, "of": 4, "first_bad_run": 4803 }`,
  },
  {
    id: "s5",
    n: 5,
    kind: "reasoning",
    dur: "4.4s",
    cost: "$0.02",
    tokens: "5,980 in · 120 out",
    text: "With this run the test failed in 3 of the last 5 runs. That is above the threshold of 2. The assertion is the same each time, so this is one problem, not three.",
  },
  {
    id: "s6",
    n: 6,
    kind: "tool",
    tool: "github.search_issues",
    arg: '"e2e-checkout" label:ci',
    result: "0 matches in 12 open issues",
    dur: "0.9s",
    cost: "no cost",
    state: "done",
    input: `{ "repo": "acme/web-app", "query": "e2e-checkout label:ci state:open" }`,
    output: `0 matches. 12 open issues have the label ci.`,
  },
  {
    id: "s7",
    n: 7,
    kind: "text",
    dur: "4.1s",
    cost: "$0.02",
    tokens: "6,204 in · 96 out",
    text: "The test failed in 3 of the last 5 runs on main, and no open issue covers it. I will open one with the logs.",
  },
]

export const ci212Ask: Step = {
  id: "s8",
  n: 8,
  kind: "tool",
  tool: "github.create_issue",
  arg: "acme/web-app",
  dur: "waiting 3m",
  state: "approval",
  approval: ci212Approval,
  input: `{
  "repo": "acme/web-app",
  "title": "CI: checkout e2e test fails on main (3 of last 5 runs)",
  "labels": ["ci", "flaky-test"],
  "body": "The job e2e-checkout failed on main at 14:17 (run #4812). ..."
}`,
}

export const ci212Approved: Step[] = [
  {
    id: "s8",
    n: 8,
    kind: "tool",
    tool: "github.create_issue",
    arg: "acme/web-app",
    result: "created #482",
    dur: "1.1s",
    cost: "no cost",
    state: "done",
    playMs: 1600,
    input: ci212Ask.input,
    output: `{ "number": 482, "url": "https://github.example.com/acme/web-app/issues/482" }`,
  },
  {
    id: "s9",
    n: 9,
    kind: "tool",
    tool: "memory.set",
    arg: "issue_for/e2e-checkout",
    result: "saved",
    dur: "0.1s",
    cost: "no cost",
    state: "done",
    playMs: 500,
    input: `{ "key": "issue_for/e2e-checkout", "value": "#482" }`,
    output: `ok`,
  },
  {
    id: "s10",
    n: 10,
    kind: "text",
    dur: "2.6s",
    cost: "$0.01",
    tokens: "6,910 in · 54 out",
    text: "I created issue #482 with the logs and stored its number. The next failure of this test gets a comment on #482, not a new issue.",
  },
]

export const ci212Denied: Step[] = [
  {
    id: "s8",
    n: 8,
    kind: "tool",
    tool: "github.create_issue",
    arg: "acme/web-app",
    result: "you denied this call",
    dur: "waited 3m",
    cost: "no cost",
    state: "denied",
    input: ci212Ask.input,
    output: `Denied by you. No issue was created.`,
  },
  {
    id: "s9",
    n: 9,
    kind: "text",
    dur: "2.2s",
    cost: "$0.01",
    tokens: "6,880 in · 41 out",
    text: "You denied the call, so I did not create an issue. I stored the failure count. I will ask again if the test fails in the next run.",
  },
]

/* ---- ci-watcher #211: failed ---- */

export const ci211Base: Step[] = [
  {
    id: "m0",
    kind: "marker",
    text: "Started by webhook · check_run.completed · Fri 11:42 · Haiku on API credits",
  },
  {
    id: "s1",
    n: 1,
    kind: "tool",
    tool: "ci.get_run",
    arg: "4809",
    result: "failed, 1 of 14 jobs",
    dur: "0.5s",
    cost: "no cost",
    state: "done",
    input: `{ "repo": "acme/web-app", "run": 4809 }`,
    output: `run 4809  branch main  commit 51d0e7c  conclusion failure
jobs: 13 passed, 1 failed (unit-cart-totals)`,
  },
  {
    id: "s2",
    n: 2,
    kind: "text",
    dur: "3.0s",
    cost: "$0.01",
    tokens: "2,090 in · 66 out",
    text: "One job failed: unit-cart-totals. I will read its log.",
  },
]

export const ci211Fail: Step = {
  id: "s3",
  n: 3,
  kind: "tool",
  tool: "ci.get_logs",
  arg: "run 4809, unit-cart-totals",
  dur: "32.4s",
  cost: "$0.03",
  state: "error",
  input: `{ "repo": "acme/web-app", "run": 4809, "job": "unit-cart-totals", "tail": 400 }`,
  error: {
    message: "ci.get_logs returned 502 Bad Gateway. 3 attempts failed.",
    frames: [
      "at ciGetLogs (agents/tools/ci.ts:64:11)",
      "at retry (node_modules/p-retry/index.js:52:18)",
      "at step (agents/ci-watcher.ts:38:24)",
      "at runAgent (platform/runtime/run.ts:211:9)",
    ],
  },
}

export const retryScript: Step[] = [
  {
    id: "s3",
    n: 3,
    kind: "tool",
    tool: "ci.get_logs",
    arg: "run 4809, unit-cart-totals",
    result: "268 lines, 1 failed test",
    dur: "1.2s",
    cost: "no cost",
    state: "done",
    playMs: 1500,
    input: ci211Fail.input,
    output: `  cart totals
    ✗ rounds the tax to two digits (0.1s)
      expected 8.40, got 8.4000000001

1 failed, 63 passed`,
  },
  {
    id: "s4",
    n: 4,
    kind: "tool",
    tool: "github.search_issues",
    arg: '"unit-cart-totals" label:ci',
    result: "1 match: #476",
    dur: "0.8s",
    cost: "no cost",
    state: "done",
    playMs: 1100,
    input: `{ "repo": "acme/web-app", "query": "unit-cart-totals label:ci state:open" }`,
    output: `#476  CI: cart totals test fails on a rounding error  (open, 2 days old)`,
  },
  {
    id: "s5",
    n: 5,
    kind: "text",
    dur: "3.4s",
    cost: "$0.02",
    tokens: "5,120 in · 58 out",
    text: "Issue #476 already covers this failure. I will not open a new issue. The run ends here.",
  },
]

/* ---- short transcripts for finished runs ---- */

export const dr36Base: Step[] = [
  {
    id: "m0",
    kind: "marker",
    text: "Started by hand · Fri 10:05 · Opus on plan limits",
  },
  {
    id: "u0",
    kind: "user",
    text: "Queue consumers: at-least-once delivery and dedupe windows. Which window do the major queues document?",
  },
  {
    id: "g1",
    kind: "group",
    dur: "12m 02s",
    cost: "5.7%",
    tokens: "141,900 tokens",
    group: {
      label: "Steps 1 to 11",
      items: [
        { icon: "search", label: "Searched the web 3 times", dur: "5.2s" },
        { icon: "fetch", label: "Read 5 pages", dur: "10.8s" },
        { icon: "text", label: "Wrote 3 model turns", dur: "11m 46s" },
      ],
    },
  },
  {
    id: "s12",
    n: 12,
    kind: "text",
    dur: "38.0s",
    cost: "0.3%",
    tokens: "6,310 in · 204 out",
    text: "Two of the five docs give a dedupe window of 5 minutes. The other three give none. I will look for",
  },
  {
    id: "m1",
    kind: "marker",
    text: "You cancelled the run at step 12 · Fri 10:17",
  },
]

export const dd188Base: Step[] = [
  {
    id: "m0",
    kind: "marker",
    text: "Started by schedule · daily at 07:00 · Haiku on API credits",
  },
  {
    id: "s1",
    n: 1,
    kind: "tool",
    tool: "kv.get",
    arg: "feeds",
    result: "9 URLs",
    dur: "0.1s",
    cost: "no cost",
    state: "done",
    input: `{ "key": "feeds" }`,
    output: `9 URLs. First: https://news.example.com/feed.xml`,
  },
  {
    id: "g2",
    kind: "group",
    dur: "1m 41s",
    cost: "$0.06",
    tokens: "22,480 tokens",
    group: {
      label: "Steps 2 to 11",
      items: [
        { icon: "fetch", label: "Read 9 feeds", dur: "14.2s" },
        { icon: "memory", label: "Checked 1,284 seen ids", dur: "0.2s" },
      ],
    },
  },
  {
    id: "s12",
    n: 12,
    kind: "text",
    dur: "2m 12s",
    cost: "$0.11",
    tokens: "36,900 in · 1,960 out",
    text: "14 new items since yesterday. Three matter most: the Postgres 19 release notes, a postmortem about a queue outage, and a change to the CI pricing. I wrote a two-line summary for each item.",
  },
  {
    id: "s13",
    n: 13,
    kind: "tool",
    tool: "mail.send",
    arg: "you@example.com",
    result: "sent, 14 items",
    dur: "1.9s",
    cost: "no cost",
    state: "done",
    input: `{ "to": "you@example.com", "subject": "Digest for Fri 27 Nov (14 items)" }`,
    output: `250 OK  message id d-20261127-0704`,
  },
  { id: "m1", kind: "marker", text: "Run finished · 4m 12s · $0.18" },
]

export const genericBase = (run: Run): Step[] => [
  {
    id: "m0",
    kind: "marker",
    text: `Started by ${run.trigger.toLowerCase()} · ${run.started}`,
  },
  {
    id: "g1",
    kind: "group",
    dur: run.dur,
    cost: run.cost,
    group: {
      label: "All steps",
      items: [
        { icon: "fetch", label: "Tool calls", dur: "" },
        { icon: "text", label: "Model turns", dur: "" },
      ],
    },
  },
  {
    id: "s99",
    kind: "text",
    text: `${run.summary}.`,
    dur: "2.0s",
    cost: run.cost.startsWith("$") ? "$0.01" : "0.2%",
  },
  {
    id: "m1",
    kind: "marker",
    text: `Run ended: ${run.status} · ${run.dur} · ${run.cost}`,
  },
]

export const manualScript = (agentId: string): Step[] =>
  agentId === "deep-research"
    ? [
        {
          id: "n1",
          n: 1,
          kind: "reasoning",
          dur: "6.1s",
          cost: "0.4%",
          tokens: "3,980 in · 140 out",
          text: "I need the primary docs first. I will search for them, then read my notes on this subject.",
        },
        {
          id: "n2",
          n: 2,
          kind: "tool",
          tool: "web_search",
          arg: "primary documentation for the question",
          result: "8 results",
          dur: "1.6s",
          cost: "no cost",
          state: "done",
          playMs: 1600,
          input: `{ "max_results": 8 }`,
          output: `8 results. 3 are primary docs.`,
        },
        {
          id: "n3",
          n: 3,
          kind: "text",
          dur: "12.0s",
          cost: "0.5%",
          tokens: "9,410 in · 188 out",
          text: "Three of the eight results are primary docs. I will read those three first and keep the vendor blogs for later.",
        },
      ]
    : agentId === "ci-watcher"
      ? retryScript
      : [
          {
            id: "n1",
            n: 1,
            kind: "tool",
            tool: "kv.get",
            arg: "feeds",
            result: "9 URLs",
            dur: "0.1s",
            cost: "no cost",
            state: "done",
            playMs: 700,
            input: `{ "key": "feeds" }`,
            output: `9 URLs`,
          },
          {
            id: "n2",
            n: 2,
            kind: "text",
            dur: "4.0s",
            cost: "$0.01",
            tokens: "1,820 in · 60 out",
            text: "I have the nine feeds. I will read each one and keep the items that are new since 07:04.",
          },
        ]
