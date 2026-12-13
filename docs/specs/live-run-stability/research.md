# How live UIs decide what to show, for how long, and where

Research date: 2026-12-13. It is the source of section 2.3 of [the spec](spec.md).

How to read this report:

- Each claim has a source: code at a pinned commit, official docs, a design guideline or a study.
- "Inference" marks a conclusion that I drew. It is not a statement from a source.
- "No data" marks a question for which I found no source.
- Code links pin the commit that I read. Files without a pinned commit were read from the default branch on the research date.

## 1. Short answer to the assumption

The assumption is "you cannot show everything as it comes in". It is right for one class of state and wrong for another.

**Where it is right: discrete state.** A row that appears, a row that disappears, a status that changes, a row that folds. Every mature tool that I read gates these with timers. Examples:

- Codex hides a hook run for its first 300ms and keeps a revealed one for at least 600ms ([hook_cell.rs L31-L40](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/history_cell/hook_cell.rs#L31-L40)).
- cargo draws nothing for the first 500ms, with this comment: "We also want to avoid flickering by not drawing anything that goes away too quickly" ([progress.rs L125-L135](https://github.com/rust-lang/cargo/blob/c1be0eb0fd471d2d96a8fec8afa5c32d85005aff/src/util/progress.rs#L125-L135)).
- Android's `ContentLoadingProgressBar` waits 500ms and then stays for at least 500ms "to avoid 'flashes' in the UI" ([source](https://github.com/androidx/androidx/blob/androidx-main/core/core/src/main/java/androidx/core/widget/ContentLoadingProgressBar.java)).

**Where it is wrong:**

1. **Streaming text.** Text that only grows, in a fixed place, is shown at or near frame rate by all of them. The Vercel AI SDK publishes on every chunk by default ([docs](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot)). Codex draws at up to 120 frames per second ([frame_rate_limiter.rs L1-L13](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/tui/frame_rate_limiter.rs#L1-L13)). Zed and VS Code add smoothing, but they do not drop text. So the streamed command text can be shown as it arrives.
2. **Final states.** No tool drops a final state. The AI SDK throttle says "the latest messages are published before the chat enters a terminal `ready` or `error` status" ([docs](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot)). cargo has `tick_now` to skip the throttle when "accurate information is more important" ([progress.rs](https://github.com/rust-lang/cargo/blob/c1be0eb0fd471d2d96a8fec8afa5c32d85005aff/src/util/progress.rs#L143-L150)). Throttling applies to intermediate states only.
3. **Failures.** Codex removes only "quiet successes". A hook run with output or a non-success status always stays ([hook_cell.rs L1-L12](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/history_cell/hook_cell.rs#L1-L12)).
4. **Three of the six problems are not rate problems (inference).** A finished row that shows a final duration and a live timer together is an inconsistent state. A cost that drops because a reserve was released between two requests is a wrong derived value. A timer that resets to 0.0s is a wrong meaning for the number. A throttle only makes these less frequent. A 100ms throttle can still sample the 42ms cost dip. These need a model fix, not a display delay.

So the better rule is: **show continuous change live, gate discrete change with a reveal delay and a minimum display time, never drop a final state, and never render a state that the model should not be in.**

## 2. Patterns found

### Pattern A: wait before you show (reveal delay)

A new transient item stays hidden for a short time. If the work ends first, the item is never drawn.

| Source | Delay | Evidence |
| --- | --- | --- |
| Gemini CLI, skills reload | 100ms | [skillsCommand.ts L270-L285](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/commands/skillsCommand.ts#L270-L285) |
| Angular `@loading (after 100ms; minimum 1s)` | 100ms in the docs example | [angular.dev defer guide](https://angular.dev/guide/templates/defer): the parameters "help prevent fast flickering of content" |
| Vue `defineAsyncComponent` | 200ms default | [vuejs.org](https://vuejs.org/guide/components/async): "an instant loading state may get replaced too fast and end up looking like a flicker" |
| Codex CLI, hook runs | 300ms | [hook_cell.rs L31-L34](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/history_cell/hook_cell.rs#L31-L34): "Avoids flashing activity for work that was effectively instant" |
| `spin-delay` (React hook) | 500ms default | [index.ts L24-L28](https://github.com/smeijer/spin-delay/blob/f76e32e5f5090111eff4ee7e70b8611b60bf5a1c/src/index.ts#L24-L28) |
| cargo progress bar | 500ms | [progress.rs L425-L457](https://github.com/rust-lang/cargo/blob/c1be0eb0fd471d2d96a8fec8afa5c32d85005aff/src/util/progress.rs#L425-L457) |
| Android `ContentLoadingProgressBar` | 500ms | `MIN_DELAY_MS = 500` ([source](https://github.com/androidx/androidx/blob/androidx-main/core/core/src/main/java/androidx/core/widget/ContentLoadingProgressBar.java)) |
| VS Code chat, terminal output auto-expand | 50ms after first data, 500ms with no data | [terminalToolAutoExpand.ts](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatContentParts/toolInvocationParts/terminalToolAutoExpand.ts): "Fast commands (finishing quickly) should NOT auto-expand to prevent flickering" |
| VS Code chat, "working" indicator | 750ms | `WORKING_CAUGHT_UP_DEBOUNCE_MS = 750` ([chatListRenderer.ts L163](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatListRenderer.ts#L163), [L3243-L3262](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatListRenderer.ts#L3243-L3262)): "the debounce itself avoids flicker during normal token streaming" |
| Zed agent panel, "submission in flight" row | 1s | [thread_view.rs L74-L76](https://github.com/zed-industries/zed/blob/4e097e741f72836636768e2e17d3e634610e5b54/crates/agent_ui/src/conversation_view/thread_view.rs#L74-L76) |
| Nielsen Norman Group, MUI docs | 1s | NN/g: "no special feedback is necessary during delays of more than 0.1 but less than 1.0 second" ([article](https://www.nngroup.com/articles/response-times-3-important-limits/), which cites Miller 1968 and Card et al. 1991). MUI repeats it: "After 1.0 second, you can display a loader" ([docs](https://mui.com/material-ui/react-progress/)) |
| Ant Design `Spin` `delay` | caller sets it | "If `spinning` ends during delay, loading status won't appear" ([docs](https://ant.design/components/spin)) |
| tqdm `delay`, MBProgressHUD `graceTime` | default 0 | Option exists, off by default ([tqdm std.py](https://github.com/tqdm/tqdm/blob/master/tqdm/std.py), [MBProgressHUD.h](https://github.com/jdg/MBProgressHUD/blob/master/MBProgressHUD.h)) |

The range in real code is 50ms to 1s. The values cluster at 100 to 500ms.

### Pattern B: once shown, stay for a minimum time

| Source | Minimum | Evidence |
| --- | --- | --- |
| `spin-delay` | 200ms default | [index.ts L24-L28](https://github.com/smeijer/spin-delay/blob/f76e32e5f5090111eff4ee7e70b8611b60bf5a1c/src/index.ts#L24-L28) |
| Gemini CLI, skills reload | 500ms | "make sure it stays for at least 500ms total to avoid a 'flicker' where it appears and immediately disappears" ([skillsCommand.ts L277-L285](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/commands/skillsCommand.ts#L277-L285)) |
| Android `ContentLoadingProgressBar` | 500ms | `MIN_SHOW_TIME_MS = 500` |
| Angular `@placeholder (minimum 500ms)`, `@loading (minimum 1s)` | 500ms and 1s in the docs examples | [angular.dev](https://angular.dev/guide/templates/defer) |
| Codex CLI, hook runs | 600ms from first draw | `QUIET_HOOK_MIN_VISIBLE` ([hook_cell.rs L36-L40](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/history_cell/hook_cell.rs#L36-L40), state machine at [L454-L507](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/history_cell/hook_cell.rs#L454-L507)) |
| Vercel AI Elements, reasoning block | closes 1000ms after the stream ends | `AUTO_CLOSE_DELAY = 1000` ([reasoning.tsx](https://github.com/vercel/ai-elements/blob/main/packages/elements/src/reasoning.tsx)) |
| IBM Carbon, inline loading | success state shown 1.5s | "The success state is active for 1.5 seconds" ([Carbon](https://carbondesignsystem.com/components/inline-loading/usage/)) |
| Gemini CLI, tips and phrases | 10s and 5s | `MIN_TIP_DISPLAY_TIME_MS = 10000`, `MIN_WIT_DISPLAY_TIME_MS = 5000` ([usePhraseCycler.ts L49-L50](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/usePhraseCycler.ts#L49-L50)) |
| Microsoft Windows guideline | no number | "Make sure the text is displayed long enough for users to be able to read it" ([progress bars](https://learn.microsoft.com/en-us/windows/win32/uxguide/progress-bars)) |

The Codex hook cell is the closest model for a tool row. It is a four-state machine: `PendingReveal` (hidden), `VisibleRunning`, `QuietLinger` (done, held until the minimum is met), and `Completed` (kept because it has output or failed). A run that ends before the reveal is removed with no draw.

Short status signals use 200 to 600ms. Text that a person must read uses 1s to 10s.

### Pattern C: cap the redraw rate, coalesce the states between frames

| Source | Rate | Evidence |
| --- | --- | --- |
| Rich `Live` | 4 per second | [live.py L64](https://github.com/Textualize/rich/blob/3a109ccdffe5b2d0e30684a304fbd388e99ce57b/rich/live.py#L64) |
| Rich `Progress` / `Status` | 10 / 12.5 per second | [progress.py L1075](https://github.com/Textualize/rich/blob/3a109ccdffe5b2d0e30684a304fbd388e99ce57b/rich/progress.py#L1075), [status.py L30](https://github.com/Textualize/rich/blob/3a109ccdffe5b2d0e30684a304fbd388e99ce57b/rich/status.py#L30) |
| cargo | 100ms between draws | [progress.rs L444-L449](https://github.com/rust-lang/cargo/blob/c1be0eb0fd471d2d96a8fec8afa5c32d85005aff/src/util/progress.rs#L444-L449) |
| tqdm | `mininterval=0.1`s | [std.py](https://github.com/tqdm/tqdm/blob/master/tqdm/std.py) |
| Docker BuildKit | display limiter 100ms, ticker 150ms | [display.go L82-L92](https://github.com/moby/buildkit/blob/686edfa5ea7ec2b5d6b16d48f42b657972f0c290/util/progress/progressui/display.go#L82-L92) |
| indicatif | 20 per second | [draw_target.rs L34-L46](https://github.com/console-rs/indicatif/blob/440cddd967957766c72825a7c47460c8b4d8900e/src/draw_target.rs#L34-L46) |
| npm `gauge` | 50ms | `updateInterval` default ([index.js](https://github.com/npm/gauge/blob/main/lib/index.js)) |
| Aider markdown stream | 20 per second, slower if a render is slow | `min_delay = 1.0 / 20` ([mdstream.py](https://github.com/Aider-AI/aider/blob/main/aider/mdstream.py)) |
| Ink (React for terminals) | 30 frames per second default | `maxFps` ([render.ts L68-L74](https://github.com/vadimdemedes/ink/blob/011b1d1eea07ef16cfd0c2c8e1e8ef45ef03f098/src/render.ts#L68-L74)) |
| Turborepo TUI | 16ms | `FRAMERATE` ([app.rs](https://github.com/vercel/turborepo/blob/main/crates/turborepo-ui/src/tui/app.rs)) |
| Codex CLI | 120 frames per second cap | "more frequently than a user can perceive" ([frame_rate_limiter.rs L1-L13](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/tui/frame_rate_limiter.rs#L1-L13)) |
| Vercel AI SDK `useChat` | every chunk by default, docs example `throttle: 50` | [docs](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot) |
| Vercel AI SDK `smoothStream` | 10ms per word | [docs](https://ai-sdk.dev/docs/reference/ai-sdk-core/smooth-stream) |
| Zed agent text | 16ms ticks, pending text revealed over 200ms | [acp_thread.rs L3992-L4005](https://github.com/zed-industries/zed/blob/4e097e741f72836636768e2e17d3e634610e5b54/crates/acp_thread/src/acp_thread.rs#L3992-L4005) |
| VS Code chat text | 40 to 2000 words per second, from the measured stream rate | [chatListRenderer.ts L1328-L1350](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatListRenderer.ts#L1328-L1350) |
| Gemini CLI, shell tool output | 1 update per second | `OUTPUT_UPDATE_INTERVAL_MS = 1000` ([shell.ts L90](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/core/src/tools/shell.ts#L90)) |
| React Suspense | reveals "at most once every 300ms" | [react.dev Suspense caveats](https://react.dev/reference/react/Suspense) |
| MUI `LinearProgress` | disable the 200ms transition at 30 or more updates per second | [docs](https://mui.com/material-ui/react-progress/) |

Two groups appear. Text and animation run at 16 to 50ms. Status and numbers run at 100 to 250ms. Grouped reveals run at 300ms.

A frame cap alone does not fix our problems. A state that lives 25ms can still land on a frame. The cap removes waste, and Patterns A and B remove the flash.

### Pattern D: frozen history above, one live region below

- Ink's `<Static>` "permanently renders its output above everything else" for "things that don't change after they're rendered" ([Static.tsx L28-L34](https://github.com/vadimdemedes/ink/blob/011b1d1eea07ef16cfd0c2c8e1e8ef45ef03f098/src/components/Static.tsx#L28-L34)).
- Gemini CLI puts all finished items in `<Static>` and keeps only pending items live. Its comment: before this "you'd see heavy flickering of the terminal" ([useGeminiStream.ts L1272-L1279](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/useGeminiStream.ts#L1272-L1279), layout in [MainContent.tsx](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/components/MainContent.tsx#L276-L310)).
- Aider prints stable lines above and repaints only the last 6 lines: `live_window = 6` ([mdstream.py](https://github.com/Aider-AI/aider/blob/main/aider/mdstream.py)).
- Codex has "committed transcript cells" plus one "in-flight active cell ... that can mutate in place", and "a single 'task running' indicator" in the bottom pane ([chatwidget.rs L1-L29](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/chatwidget.rs#L1-L29)).

The order is fixed in all four: history first, the live item after it. Nothing live sits above frozen content.

### Pattern E: group fast items into one row that mutates in place

- Codex groups adjacent read, list and search commands into one "Exploring" cell. It becomes "Explored" in place. The group "stays open for adjacent calls, including after a failed read/list/search" ([model.rs L183-L186](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/exec_cell/model.rs#L183-L186)). Reasoning is kept inside the group "so it does not split their compact display" ([model.rs L1-L8](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/exec_cell/model.rs#L1-L8)). The header gets "· N nonzero exits" when calls failed ([render.rs L241-L262](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/exec_cell/render.rs#L241-L262)).
- Claude Code has collapsed tool lines. Its changelog records fixes to them: a collapsed line "now shows '· 1 failed'", and "Fixed the 'Reading 1 file…' line blinking out and the prompt jumping when a tool call finished streaming" ([CHANGELOG.md](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)). Claude Code is closed source, so the changelog is the only primary source.
- VS Code chat has a "Conversation" layout where "Reasoning and tool calls share this collapsed section", and the header names "the latest reasoning or tool call" ([chatThinkingContentPart.ts L222](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatContentParts/chatThinkingContentPart.ts#L222), [L432-L435](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatContentParts/chatThinkingContentPart.ts#L432-L435)).
- Gemini CLI does not show subagent tool calls unless they need approval. This "prevents 'thinking' tools (reads/searches) from flickering in the UI" ([useToolScheduler.ts L145-L157](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/useToolScheduler.ts#L145-L157)).

The key point: the row does not appear and then leave. The group row already exists, and a fast call only changes its text or its count.

### Pattern F: hysteresis on state flips

- Codex text pacing enters "catch-up" at 8 queued lines or 120ms of lag. It leaves only after 250ms below the exit level, and it cannot enter again for 250ms. "This avoids rapid gear-flapping" ([chunking.rs L20-L27, L82-L116](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/streaming/chunking.rs#L82-L116)).
- Gemini CLI waits 300ms before it shows a panel again, "to avoid flickering between model turn segments" ([useExecutionLifecycle.ts L132-L139](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/useExecutionLifecycle.ts#L132-L139)). This is the same gap that causes our cost dip.
- BuildKit's plain log printer has `antiFlicker = 5 * time.Second` before it switches between build steps ([printer.go L17-L20](https://github.com/moby/buildkit/blob/686edfa5ea7ec2b5d6b16d48f42b657972f0c290/util/progress/progressui/printer.go#L17-L20)).
- Codex hides its status row while text streams and shows it again only when "stream queues drain" ([chatwidget.rs L25-L28](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/chatwidget.rs#L25-L28)).

### Pattern G: keep the old content until the new content is ready

- React: "Replacing visible UI with a fallback creates a jarring user experience." A transition "only waits long enough to avoid hiding already revealed content." `useDeferredValue` keeps "showing the previous results until the new results are ready" ([react.dev Suspense](https://react.dev/reference/react/Suspense)).
- VS Code's streaming tool row starts hidden and stays hidden while it has no text: "Don't render anything if there's no meaningful content" ([chatToolStreamingSubPart.ts L18-L24, L67-L73](https://github.com/microsoft/vscode/blob/b282b1ac7d9ade659e4789603d808dba7598f7d8/src/vs/workbench/contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatToolStreamingSubPart.ts#L67-L73)). It shows the streamed message when one exists.
- Codex creates the command cell when execution begins, with the full command and a start time taken at that moment ([model.rs L120-L135](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/exec_cell/model.rs#L120-L135)). It has no row for a command that is still being written (inference from that code path).

### Pattern H: live numbers are smoothed, slowed and kept monotonic

- Rich limits the time-remaining column: "Only refresh twice a second to prevent jitter" (`max_refresh = 0.5`, [progress.py L773-L774](https://github.com/Textualize/rich/blob/3a109ccdffe5b2d0e30684a304fbd388e99ce57b/rich/progress.py#L773-L774)). Speed uses a 30s window ([L1076](https://github.com/Textualize/rich/blob/3a109ccdffe5b2d0e30684a304fbd388e99ce57b/rich/progress.py#L1076)).
- indicatif uses a double exponential average with a 15s weight "to reduce instantaneous fluctuations in the estimate" ([state.rs L408-L423](https://github.com/console-rs/indicatif/blob/440cddd967957766c72825a7c47460c8b4d8900e/src/state.rs#L408-L423)).
- tqdm uses `smoothing=0.3` ([std.py](https://github.com/tqdm/tqdm/blob/master/tqdm/std.py)).
- Microsoft: "Don't back up progress ... Always increase progress monotonically." Estimates that "bounce around significantly aren't helpful." "Don't restart progress." "Update time remaining estimates at least every 5 seconds." Do not show an estimate while it may be inaccurate ([progress bars](https://learn.microsoft.com/en-us/windows/win32/uxguide/progress-bars)).
- Apple: "Be as accurate as possible when reporting advancement"; a misleading pace "can even feel deceptive" ([HIG progress indicators](https://developer.apple.com/design/human-interface-guidelines/progress-indicators)).
- TanStack Query, optimistic updates: "Cancel any outgoing refetches (so they don't overwrite our optimistic update)" ([docs](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates)). An estimate must not be replaced by a stale lower value mid-flight.
- Stripe keeps `pending` and `available` balance as two separate numbers and does not sum them into one headline ([docs](https://docs.stripe.com/payments/balances)).
- Timers tick in whole seconds in the agent tools: Gemini's `useTimer` runs on a 1000ms interval ([useTimer.ts](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/useTimer.ts)); Codex formats `0s, 59s, 1m 00s` ([status_indicator_widget.rs L89-L104](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/status_indicator_widget.rs#L89-L104)).
- Zed hides small timers. A terminal command shows elapsed time only after 10s, and a turn shows it only after 30s ([terminal_tool_header.rs L7, L125-L127](https://github.com/zed-industries/zed/blob/4e097e741f72836636768e2e17d3e634610e5b54/crates/agent_ui/src/ui/terminal_tool_header.rs#L125-L127), [conversation_view.rs L105](https://github.com/zed-industries/zed/blob/4e097e741f72836636768e2e17d3e634610e5b54/crates/agent_ui/src/conversation_view.rs#L105)).
- Claude Code changelog: "Fixed ... the tool timer there counting time at a permission prompt or queued behind another command" ([CHANGELOG.md](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)). The timer means execution time only.

### Pattern I: one status place, one shape

- Apple: "Display a progress indicator in a consistent location." "Don't switch from the circular style to the bar style ... different shapes and sizes, so transitioning between them can disrupt your interface" ([HIG](https://developer.apple.com/design/human-interface-guidelines/progress-indicators)).
- web.dev: "A layout shift is only bad if the user isn't expecting it." Shifts within 500ms of user input are excused. A stream is not user input, so its shifts count. Use `transform` for motion, and "create some space right away" for content that will arrive ([web.dev CLS](https://web.dev/articles/cls)).
- CSS scroll anchoring exists "to prevent page movement due to DOM changes above the visible region" ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll_anchoring)). The `use-stick-to-bottom` library, "designed with AI chat bots in mind", says Safari does not support `overflow-anchor`, and it handles content that shrinks as well as grows ([README](https://github.com/stackblitz-labs/use-stick-to-bottom)).
- Claude Code changelog has many fixes of this class, for example "Fixed the spinner tip flashing back and the screen bouncing as a reply finished" and "Fixed flashes when a mod draws and answers in time (100 ms; 16 ms for prompt text): blank rows, spinner or turn summary, a finished tool row shown as running" ([CHANGELOG.md](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)).

### Perception data

- Eye fixations in reading last about 200 to 250ms, by Rayner's reviews (1998, 2009). I read this in papers that cite Rayner, not in Rayner's text ([PMC3543826](https://pmc.ncbi.nlm.nih.gov/articles/PMC3543826), [PMC2906818](https://pmc.ncbi.nlm.nih.gov/articles/PMC2906818)).
- Silent reading speed is 238 words per minute for non-fiction, from a meta-analysis of 190 studies (Brysbaert 2019, [summary](https://www.bps.org.uk/research-digest/most-comprehensive-review-date-finds-average-persons-reading-speed-slower)). That is about 250ms per word.
- Inference: a state shown for 17 to 42ms is shorter than one fixation. It can be seen as a flash, and it cannot be read. A 6-word command needs about 1.5s to read. So the 200 to 600ms minimums in Pattern B make a state noticeable. They do not make a command readable.
- No data: I found no study that gives a minimum display time for a status row in a live log.

## 3. Apps against patterns

"Yes" means I read it in code or official docs. "Changelog" means only a changelog entry shows it. "No data" means I found no primary source.

| App | A: reveal delay | B: minimum display | C: redraw cap | D: frozen history + live region | E: group in place | F: hysteresis | H: number rules |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Codex CLI | Yes, 300ms (hooks) | Yes, 600ms (hooks) | Yes, 120 per second | Yes, active cell | Yes, "Exploring" | Yes, 250ms holds | Whole seconds |
| Gemini CLI | Yes, 100ms | Yes, 500ms; tips 5s and 10s | Shell output 1 per second | Yes, Ink `<Static>` | Partly, tool groups and subagent filter | Yes, 300ms | 1s timer tick |
| VS Code Copilot chat | Yes, 50, 500, 750ms | No data | Yes, 40 to 2000 words per second | List with one live response | Yes, shared thinking and tool section | Yes, 750ms debounce | No data |
| Zed agent panel | Yes, 1s | No data | Yes, 16ms ticks | No data | No data | No data | Timer hidden under 10s and 30s |
| Claude Code CLI | Changelog | No data | No data (closed source) | No data | Changelog, "· 1 failed" | Changelog, 45s for one hint | Changelog, timer excludes waits |
| Aider | No | No | Yes, 20 per second | Yes, 6-line live window | No | No | No |
| cargo | Yes, 500ms | No | Yes, 100ms | One live line | n/a | No | n/a |
| Docker BuildKit | No | No | Yes, 100ms | Live block | Yes, progress groups | Yes, 5s | n/a |
| Rich / tqdm / indicatif | tqdm option | No | Yes, 4 to 20 per second | Rich `Live` | n/a | n/a | Yes, smoothing and 0.5s cap |
| React, Angular, Vue | Vue 200ms; Angular `after` | Angular `minimum` | React 300ms reveal batch | n/a | n/a | n/a | n/a |
| Vercel AI SDK and AI Elements | No | Yes, 1000ms close delay | Optional, 50ms example | n/a | n/a | n/a | "Thought for N seconds" frozen at the end |
| Claude.ai, ChatGPT, Cursor, Windsurf, v0, Bolt, Copilot coding agent web page | No data | No data | No data | No data | No data | No data | No data |

## 4. Recommendation for each of the six problems

One base recommendation covers problems 1, 2, 3, 5 and 6: give each transient row the Codex hook state machine (hidden, visible, linger, kept), and put it in one live slot. The points below give the detail and the numbers.

### Problem 1: a fast failed Bash row showed its command for 25ms, then folded

Options:

1. Reveal delay only. Hide a tool row for its first 300ms. A call that ends sooner never gets a row. It changes only the summary count.
2. Minimum display only. Always show the row, and hold it at least 600ms before the fold.
3. Both, as Codex does.

Recommendation: option 3, with 300ms and 600ms.

- Evidence for the delay: Codex 300ms, Vue 200ms, cargo and Android 500ms, VS Code "fast commands should NOT auto-expand".
- Evidence for the hold: Codex 600ms, Gemini and Android 500ms.
- Count the failure in the summary at once, as Codex ("· N nonzero exits") and Claude Code ("· 1 failed") do. The count is the final state, so it must not wait.
- Do not expect a person to read the command in the hold time. Reading 6 words takes about 1.5s (Brysbaert). Keep the command reachable in the expanded summary.
- Better still, let the summary row exist from the first call and mutate in place (Pattern E). Then a fast call never creates and removes a row.
- Tune the two numbers on a recording. The sources span 100 to 500ms and 200 to 1000ms, and no study picks one.

### Problem 2: "exit 0 · 2.1s" beside the live timer "0.8s" for one frame

This has two causes. Fix both.

1. The row rendered an impossible state: finished and running together. Model the row as one state value, so the final duration replaces the timer in the same element and the same frame. Codex does this in one mutation: it sets `duration` and clears `start_time` together ([model.rs L158-L181](https://github.com/openai/codex/blob/31cc1e26364623a7c47959bfba8cd4a03337f9f5/codex-rs/tui/src/exec_cell/model.rs#L158-L181)). Claude Code fixed the same class: "a finished tool row shown as running".
2. The finished state then vanished in 17ms. Apply the linger from problem 1. If the row was visible, hold the finished state 600ms (Codex) before the fold. Carbon holds a success state 1.5s, which suits a state the user must confirm. A fold loses nothing, so I recommend 600ms.

Also check why the two values differ (2.1s against 0.8s). The live timer and the final duration measure different spans. See problem 6.

### Problem 3: "Thinking 1s" lost its "1s" one frame before removal

- Freeze the value when thinking ends, and remove the row as one unit. AI Elements computes the duration once at the end and shows "Thought for N seconds" ([reasoning.tsx](https://github.com/vercel/ai-elements/blob/main/packages/elements/src/reasoning.tsx)). Claude Code keeps a "Thought for 4s" row.
- Do not clear the timer value when the timer stops. Gemini's `useTimer` resets on start, not on stop, so the last value stays ([useTimer.ts](https://github.com/google-gemini/gemini-cli/blob/1ae374fd57f77d95d0860c506b7e0c235cc0e085/packages/cli/src/ui/hooks/useTimer.ts)).
- Consider a threshold for the number. Zed shows no elapsed time under 10s for a command and 30s for a turn. A "1s" label on a 1s thought adds little. Recommendation: show the thinking timer only after about 2s to 3s. That number is my inference from NN/g's 1s limit and Zed's thresholds. No source gives it for thinking rows.

### Problem 4: header cost flickered $3.51 → $0.75 → $3.55 in 42ms

A throttle is the wrong fix. The value was wrong for 42ms, and a slow sampler can still catch it.

Options:

1. Show settled spend only. It never goes down.
2. Show spend and reserve as two labelled numbers, as Stripe does with `available` and `pending`.
3. Keep one number, and hold the reserve across the gap between requests. Release it only at run end, or after a hold of about 250 to 300ms with no open request (Codex `EXIT_HOLD` 250ms, Gemini 300ms "between model turn segments").
4. Keep one number, and make the display a high-water mark.

Recommendation: option 1 for the header, with the reserve as a secondary label or tooltip (option 2).

- Evidence: Microsoft says to "always increase progress monotonically" and that estimates that "bounce around significantly aren't helpful". Apple says a misleading value "can even feel deceptive".
- A number built from worst-case reserve drops each time a request settles below its reserve. So the total goes down by design, even with option 3. Options 3 and 4 hide the dip but keep a number that overstates the cost.
- Whatever the choice: use tabular figures so the width does not change, and update the number at most about twice per second (Rich: "Only refresh twice a second to prevent jitter").
- No data: I found no agent app that documents a cost display built on a reserve. The evidence is by analogy from progress, estimate and balance displays.

### Problem 5: Thinking and Bash rows swap in place and move the last line about 12px

Recommendation: one live activity slot with one shape.

- Use one row component for "Thinking" and for a tool call: same height, same indent, same icon column. Only the text changes. Apple: do not switch between indicator styles of "different shapes and sizes", and keep the indicator "in a consistent location". VS Code's Conversation layout uses one shared section whose header names the latest activity. Codex has one status indicator row.
- Fix the order: summary and history above, the live slot last. Thinking must never sit above the summary once and below it later. Ink `<Static>`, Gemini, Aider and Codex all keep that order.
- When thinking occurs between tool calls of one group, keep it inside the group, as Codex does, so it does not split or reorder the group.
- If a height change cannot be avoided, animate with `transform`, not with height (web.dev). Check scroll pinning in Safari, which does not support `overflow-anchor` by the `use-stick-to-bottom` README.

### Problem 6: empty grey bar for about 1s while input streams, then text pops in; the timer counts, then resets to 0.0s

Options for the row:

1. Show nothing new while input streams. Keep the "Thinking" state in the live slot until the command is known. VS Code hides the streaming tool row while it has no text. React says to keep visible content and not replace it with a fallback.
2. Show the command text as it streams. It is append-only text, so live display is safe (section 1). VS Code shows a streaming message when one exists.
3. Keep the grey placeholder.

Recommendation: option 2 when the stream gives partial command text, and option 1 until the first characters arrive. Drop option 3. A placeholder that holds no information for 1s is the fallback that React and VS Code avoid.

For the timer:

- Start the timer when execution starts. Show no timer while the input streams. Codex takes the start time when the command begins. Claude Code fixed a timer that counted waiting time.
- Never reset a visible number. Microsoft: "Don't restart progress. A progress bar loses its value if it restarts".
- This also removes the cause of the 2.1s against 0.8s mismatch in problem 2, if the final duration includes the streaming time and the live timer does not. That link is my inference. Check it in the event data.

### Starting numbers in one place

| Setting | Start value | Source range |
| --- | --- | --- |
| Reveal delay for a tool row | 300ms | 100ms (Gemini) to 500ms (cargo, Android, spin-delay) |
| Minimum display once visible | 600ms | 200ms (spin-delay) to 1s (Angular example, AI Elements) |
| Hold before a state flips back | 250 to 300ms | Codex 250ms, Gemini 300ms, VS Code 750ms |
| Text updates | every frame, or a 50ms throttle | AI SDK 50ms, Zed 16ms, Ink 33ms |
| Status and number updates | 100 to 500ms | cargo 100ms, Rich 500ms for estimates |
| Timer tick | 1s under a minute | Gemini, Codex |
| Final state | at once, never throttled | AI SDK, cargo `tick_now` |

The start values are picks inside the source ranges. No source says which value in a range is best for an agent run page. Test them on a 120 frames per second recording.

## 5. Open questions, with no data

1. Claude.ai, ChatGPT (and Codex web), Cursor, Windsurf, v0, Bolt and the GitHub Copilot coding agent page are closed source. I found no official docs with their timings, and I did not use observation as evidence.
2. Claude Code's renderer is closed source. Its changelog shows which flicker classes were fixed. It gives no reveal or linger numbers for tool rows.
3. No study gives a minimum display time for a status row in a live log. The 200 to 250ms fixation time and the 238 words per minute reading speed are the nearest data.
4. No source covers a live cost number built from spend plus a reserve.
5. No source gives a threshold for when a thinking timer becomes useful. Zed's 10s and 30s are for commands and turns.
6. I could not read the Material Design progress pages (they need JavaScript), so Material is not cited. Apple's page was read from its JSON data.
7. I confirmed only the abstract of Harrison et al. 2007, "Rethinking the Progress Bar" ([author page](https://www.chrisharrison.net/index.php/Research/ProgressBars)). I did not use its results.
8. I did not read GitHub Actions live logs, Vercel build logs, pnpm, Bun or Nx. I found no primary source for them in the time used.
9. The Codex numbers (300ms, 600ms) are for hook runs. Codex gives normal command cells no reveal delay. It groups them and flushes them to history. Applying the hook timings to tool rows is my inference.
