// The deny that the runner gives an ExitPlanMode call in a thread that the
// owner set to plan mode (more drivers spec 5.9). The runner sends the text,
// and an app reads the same text: the deny kept the mode that the owner
// set, so an app shows it as an answer, not as a failure.
export const EXIT_PLAN_TOOL = "ExitPlanMode"

// Stored events and runners of other versions hold this exact text, and an
// app matches it whole, so do not change it.
export const OWNER_PLAN_DENY =
  "The owner set this thread to plan mode, so stay in plan mode. Give your plan as text and end your turn. Do not call ExitPlanMode again: the owner changes the mode to leave plan."
