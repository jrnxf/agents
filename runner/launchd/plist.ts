// The plist of the runner's launch agent (runner issue 07, item 3), as a
// pure function. The shell writes it to `~/Library/LaunchAgents` and loads
// it with `launchctl bootstrap` (the owner's answer of 2026-12-20). This
// file and the rest of `runner/launchd/` run in the main process of
// Electron (see the door, index.ts).
import { join } from "node:path"

/**
 * The label of the agent (issue 07, pick 1). "agents" stays until the final
 * name (decision 0014, decision 7).
 */
export const LABEL = "com.github.jrnxf.agents.runner"

/**
 * The labels of earlier names. `install` boots out each one, so a rename is
 * one more entry here.
 */
export const OLD_LABELS: readonly string[] = []

/**
 * The bundle id of the desktop app, for `AssociatedBundleIdentifiers`: the
 * Login Items of System Settings then show the app's name. The desktop
 * shell spec owns the final id.
 */
export const APP_BUNDLE_ID = "com.github.jrnxf.agents"

/**
 * The seconds between `SIGTERM` and `SIGKILL`. A stop waits for each driver
 * in parallel, up to about 20s (spec 5.4).
 */
export const EXIT_TIMEOUT_S = 30

/** The default `ThrottleInterval` of launchd: one spawn each 10 seconds. */
export const THROTTLE_S = 10

/** The name of the stderr file in the log folder. */
export const STDERR_FILE = "runner.stderr.log"

export type PlistOptions = {
  label: string
  /** The absolute path of the installed binary. */
  program: string
  /** The absolute log folder: launchd does not expand `~`. */
  logFolder: string
  bundleId?: string
  /** For a test: the data folder, the fake driver. The shell passes none. */
  env?: Readonly<Record<string, string>>
}

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function string(text: string): string {
  return `<string>${escape(text)}</string>`
}

/** The XML text of the plist. */
export function makePlist(options: PlistOptions): string {
  for (const path of [options.program, options.logFolder]) {
    // A `~` or a relative path stops the job from starting, and `bootstrap`
    // still exits 0 (issue 07, facts).
    if (!path.startsWith("/")) {
      throw new Error(`The plist needs an absolute path, not ${path}.`)
    }
  }
  const lines = [
    `<key>Label</key>${string(options.label)}`,
    `<key>ProgramArguments</key><array>${string(options.program)}</array>`,
    // Starts at login and after a crash, but not after a clean stop. launchd
    // sets no limit on the restarts, so the runner stops a loop of failed
    // starts itself, with a clean exit (`starts.ts`, runner issue 27).
    "<key>RunAtLoad</key><true/>",
    "<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
    `<key>ExitTimeOut</key><integer>${EXIT_TIMEOUT_S}</integer>`,
    // A turn runs the owner's builds and tests. With no `ProcessType`,
    // launchd may throttle the CPU and the I/O of the job
    // (`launchd.plist(5)`). Measured on 2026-12-20 with `bun test runner
    // chat` of this repo, 3 rounds on an idle Mac: none 57.51s, Interactive
    // 57.30s. No cost on an idle Mac, and the throttle matters under load,
    // so the job runs as an app does.
    `<key>ProcessType</key>${string("Interactive")}`,
    `<key>StandardErrorPath</key>${string(join(options.logFolder, STDERR_FILE))}`,
    `<key>AssociatedBundleIdentifiers</key><array>${string(options.bundleId ?? APP_BUNDLE_ID)}</array>`,
  ]
  const env = Object.entries(options.env ?? {})
  if (env.length > 0) {
    const pairs = env.map(
      ([key, value]) => `<key>${escape(key)}</key>${string(value)}`,
    )
    lines.push(`<key>EnvironmentVariables</key><dict>${pairs.join("")}</dict>`)
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    ...lines.map((line) => `  ${line}`),
    "</dict>",
    "</plist>",
    "",
  ].join("\n")
}
