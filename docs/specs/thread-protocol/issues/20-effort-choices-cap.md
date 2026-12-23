# Clean the effort choices

Status: not built.

Follow-up of the model and mode caps (`runner/thread/choices.ts`).

The effort option skips `cleanChoices`. The levels come from Codex `model/list` `supportedReasoningEfforts` (`runner/providers/codex.ts:126`). They go through `effortFor` (`runner/thread/host.ts:867`) and `effortOption` (`chat/protocol/session.ts:79`) into each state, with no row, label or byte cap. The only source is the Codex binary, not a repository file, so the risk is lower than the risk of the model list.

Fix: run the levels through `cleanChoices` with a list name of `effort`. A test: a long effort list keeps the caps.
