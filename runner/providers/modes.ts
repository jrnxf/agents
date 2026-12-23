// One scale for both sides of thread.send. Keep Claude's six ranks, including
// the distinction between automatic decisions and automatic edits, and put
// Codex Default (no prompt, but a sandbox with no network) between Accept
// edits and Auto.
export const access = {
  readOnly: 0,
  preapproved: 1,
  ask: 2,
  edits: 3,
  sandboxed: 4,
  auto: 5,
  full: 6,
} as const
