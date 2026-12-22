// One scale for both sides of thread.send. Keep Claude's six ranks, including
// the distinction between automatic decisions and automatic edits.
export const access = {
  readOnly: 0,
  preapproved: 1,
  ask: 2,
  edits: 3,
  auto: 4,
  full: 5,
} as const
