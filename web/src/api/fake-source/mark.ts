/**
 * A text that only the fake thread source holds. The package check
 * (`scripts/pack-check.ts`) looks for it in the production bundle, and
 * fails when it is there. This file imports nothing, so the check reads it
 * with no web code.
 */
export const FAKE_SOURCE_MARK = "fake-thread-source:7d1f"
