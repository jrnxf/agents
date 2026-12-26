# Replay a real run on a laptop

The live run page has flaws that only a real run shows: a row that flashes, a label that swaps words, a timer that jumps back. A tape holds the events of one real run with their times. The replay plays the tape through the fake service, records the run page, and checks each painted frame. One loop takes about 1.5m, with no release and no deploy.

## Take a tape

`scripts/tape.ts` only reads from the service: `GET /api/runs` and the run streams. It needs `TILLER_URL`, and the runs token: the file of `TILLER_RUNS_TOKEN_FILE`, else `RUNS_API_TOKEN`. With neither, it stops and prints `Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in.` Set `RUNS_API_TOKEN` in the environment of `tiller dev` too, when the tape plays against it (see `docs/host.md`).

```sh
bun run tape record <runId>       # one run, to tapes/<agent>-<id>.tape
bun run tape watch --agent builder # each new run, until Ctrl-C
```

- The log does not keep the deltas (the text, the command and the output as they stream). A run that has ended gets its deltas rebuilt from its steps, spread over the time of each step. `watch` joins a run at its start and keeps the real deltas.
- A tape holds the real text of the run: its commands, its files and its answers. `tapes/` is in `.gitignore`. Never commit a tape as it is.
- `bun run tape scrub <in> <out>` writes a copy whose texts are filler of the same shape. Only a scrubbed tape may go into git.

## Play it

```sh
bun run replay tapes/builder-1a2b3c4d.tape
```

The command builds the web app, starts the fake service, plays the tape at its pace, and opens the run page in Chromium. It writes to `replays/<tape>-<time>/`:

- `video.webm`: the run page, the whole replay.
- `sheet-NN.png`: frames of the transcript, 0.5s apart, each with its video time.
- `report.md` and `index.html`: the findings, each with its video time.
- `frames.json`: each painted frame, for a check that the report does not make. It also holds `zero` and `timeOrigin`, the page clock of the first video frame and of the page start.

The command exits 1 when it finds a flaw, so an agent can loop on it: fix, replay, read the report and the frame at each time.

The findings come from `e2e/support/live-checks.ts`, the checks of the flicker guard (`e2e/live-states.spec.ts`): a state that shows for less than one eye fixation, a live number that goes down, and a layout shift with no input.

| Option | What it does |
| --- | --- |
| `--cap-gap <s>` | Cuts each quiet gap to this many seconds. The default is 2, so a 5m run plays in about 1.5m. |
| `--from <s>`, `--to <s>` | Plays only this part of the tape, in seconds before the gap cap. The events outside it play at once at its edges, so its edges show a burst. |
| `--fps <n>` | Frames per second on the sheets. The default is 2. |
| `--compare <ref>` | Plays the web app of a git ref first, then this checkout, and writes a page with the two videos side by side. The service is this checkout for both. |
| `--no-build` | Uses the web build that is there. |
| `--cast` | Also records each painted frame. See below. Off by default. |
| `--out <dir>` | Writes to this folder. |

## Check each painted frame

The video has 25 frames a second, so it misses a state that shows for 17ms. `--cast` adds a CDP screencast of the page, about 60 frames a second, which is each frame that Chromium paints. Use it with `--cap-gap 0`, so the replay keeps the real pace.

```sh
bun run replay tapes/builder-1a2b3c4d.tape --cap-gap 0 --cast
```

It writes two more things to the output folder:

- `cast/c-NNNNNN.jpg`: one jpg for each painted frame.
- `cast.tsv`: one line for each jpg, with its file name, a tab and the frame time `ts` in seconds since the epoch.

To read the frames at a time `t` seconds of the video, work out the cast time of each line of `cast.tsv` and take the lines where it is close to `t * 1000`. Read `zero` and `timeOrigin` from `frames.json`:

```
cast time (ms) = ts * 1000 - timeOrigin - zero
```

The time of a frame in `frames.json` is `(at - zero) / 1000` seconds. The two clocks can differ by 1 or 2 frames.

The cast costs about 1.4GB of disk for a 327s run, about 19,600 jpgs. It slows the page a little, and a replay that shares the CPU with another one drops frames, so run one at a time. Delete `cast/` when you have read the frames. `frames.json` and `report.md` are small.

## Check the shape of a skeleton

A skeleton must take the shape of the page that loads after it, so nothing moves at the swap. `e2e/shape.ts` checks two pages, with the fake service. It holds the data of the page for 3s, so the skeleton shows. It opens each page twice: a first visit with an empty browser store, and a repeat visit that reads what the first one saved.

- `--page new-thread` (the default): the protocol new thread page, on a phone. It builds a dev web app to `build/web-dev`, which reads the fake thread source in the page, and holds that source. `--trusted` makes the browser trust every folder, so the page shows no trust row. `--long` gives the fake repositories long names.
- `--page run`: the run page, at any width. It builds a production web app to `build/web-shape`. A dev build runs each effect twice, which cancels a run read that takes over 1s. The check holds the run row, and checks three kinds of run: one with a workspace (a composer with the Skills button), one with no workspace (a composer with no Skills button) and one whose workspace went (no composer). It opens them through `/runs/<id>` and through `/threads/<id>`, each route in a new browser store. It visits each kind once, then each kind again.

```sh
bun run shape                          # the new thread page, 195x700
bun run shape --width 390
bun run shape --trusted                # no trust row
bun run shape --long                   # long repository names
bun run shape --page run --width 270
```

It writes to `replays/shape-<page>-<width>-<time>/`:

- `report.md`: the top and the height of each part, in the skeleton and after load, for each visit. On the new thread page the parts are the header, the repository label, the chips, the trust row and the composer. On the run page they are the header, the chat, the composer and the Skills button, and the report has a column for each skeleton that showed (the route skeleton, then the page skeleton).
- `<visit>-skeleton.png` and `<visit>-loaded.png` for each visit.
- `shape.json`: each frame where a part moved.

The check samples the parts after each paint (in a user-blocking task that a `requestAnimationFrame` callback posts, so it runs before a render of React that was not painted), from the first frame where the screen (`[data-screen]`) exists to 1.5s after load. After the first sample, a frame with no screen is a frame with no parts, so a blank flash counts as a move on every visit, also in the skeleton. A screen that goes and does not come back for 2s exits 1, also in the skeleton, and the report marks the visit "screen went at <t>ms". The command exits 1 when a part has another height or top after load, or when a part moves between any two frames: in the skeleton, at the swap, or after load. A move that ends in the shape of the skeleton counts too, such as a part that moves for 150ms after load and comes back, fast or slow. The report lists each move between two frames with the page time of the later frame, and the command prints the counted ones. A part that shows or goes between two frames counts as a move. Each part in each frame pair counts once, so a move of three parts counts three times, and one move of 150ms counts several times. The check snaps each top and height to device pixels and compares them exactly, so a change that stays inside one device pixel is not a move, and a slow move counts each time it crosses one (a 0.1px-a-frame creep counts about every fifth frame). A part that takes its shape from the browser store (marked `(saved)` in the report) may move from the skeleton to the page on a first visit, because a first visit cannot know it. That move counts only on the repeat visit. A move of a saved part between two loaded frames counts on every visit. Those parts are the chips, the trust row and the composer of the new thread page, and every part of the run page. A move of another part, such as the header or the label of the new thread page, counts on both visits.

The command exits 2 when it cannot measure. For example, a width of 768px or more on the new thread page, a failed build, a timeout, a missing part or an error in the page gives 2. A missing part gives 2 also when another part moved. Some parts are optional: the trust row, and the composer and the Skills button of the run page. An optional part may be missing on both sides, but a part on one side only counts as a move. Every other part must be on both sides, so a broken selector gives 2. A page error stops the check at once, also while the page is still in its skeleton, and prints its stack.

`--hold <ms>` changes the hold, `--height <px>` the height of the page, and `--out <dir>` the output folder. `--no-build` uses the build that is there.

## What a replay does not do

- An approval of the tape is not asked again: the replay runs on as if each call was allowed.
- A steer gets no answer.
- The output of a running command is not in the log, so a rebuilt tape shows none until the call ends.
- A thinking step of a real run has no text in the log, so its thoughts stay empty.
