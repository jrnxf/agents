// The frame watcher of the live run guards. It runs in the page and logs each
// painted frame of the live part of the run page in window.liveFrames, and
// each layout shift in window.liveShifts.

/** One painted frame of the live part of the page. */
export type Frame = {
  /** The time of the frame, from requestAnimationFrame. */
  at: number
  /** data-run-state of the run view. */
  state: string | null
  /** The first amount in the facts line of the header: "$0.75". */
  cost: string | null
  /**
   * Each visible part of the live page with its text: a call row ("step 3"),
   * the thinking row ("thinking"), the other text of the transcript
   * ("transcript") and the facts line of the header ("header").
   */
  rows: [key: string, text: string][]
  /** Each visible approval card: its title, state and whether Deny works. */
  cards: { title: string; state: string | null; denyDisabled: boolean | null }[]
  /** scrollTop of the transcript scroller. */
  scrollTop: number | null
  /** The work line of each reply on screen, in page order: state and text. */
  folds: [state: string, text: string][]
  /** The top of the pull request card in the scrolled content, or null. */
  pr: number | null
  /** The top of each answer text in the scrolled content, in page order. */
  texts: number[]
  /**
   * Each two visible call rows with no line of the model and no thought
   * with text between them, in page order: "step 3, step 5".
   */
  pairs: string[]
}

/** One layout shift entry of the page. */
export type Shift = { at: number; value: number }

// Runs in the page before its own scripts. A MutationObserver marks the page
// as changed, and the next animation frame reads the live part, so each entry
// is a frame that the browser painted. A state that React drew and took back
// before a paint is not in the log, as a person cannot see it either.
export function watchLiveStates(): void {
  const frames: Frame[] = []
  const shifts: Shift[] = []
  Reflect.set(window, "liveFrames", frames)
  Reflect.set(window, "liveShifts", shifts)
  let changed = true
  let last = ""
  // The page gets only the source of this function, so its helpers live
  // inside it.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()
  // The text of an element, with a space between the texts of two elements,
  // so a command that ends in a number and the timer after it stay two
  // words ("tail -40" "1s", not "-401s"). The text nodes of one element
  // join as they are ("17" "s").
  const text = (root: Element) => {
    const parts: string[] = []
    let parent: Element | null = null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      if (parent !== null && node.parentElement !== parent) parts.push(" ")
      parts.push(node.textContent ?? "")
      parent = node.parentElement
    }
    return words(parts.join(""))
  }
  // What a person can see: not hidden, and not in a panel that closes, which
  // counts as gone from the frame its close starts. The text that holds the
  // width of a number is in the page with visibility: hidden.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.closest("[data-slot=collapsible-content][data-closed]") === null
  const read = (at: number): Frame => {
    // A follow-up loads the new run behind the shown one, hidden.
    const view = [
      ...document.querySelectorAll<HTMLElement>("[data-slot=run-view]"),
    ].find((element) => element.checkVisibility())
    const facts = view?.querySelector("[data-slot=run-facts]") ?? null
    const transcript =
      view?.querySelector('[aria-label="Run transcript"]') ?? null
    const rows: [string, string][] = []
    const seen = new Set<string>()
    const rowSelector = "[data-slot=step], [data-slot=thinking]"
    for (const row of transcript?.querySelectorAll<HTMLElement>(rowSelector) ??
      []) {
      // A closed fold keeps its rows in the page, hidden.
      if (!visible(row)) continue
      const key =
        row.dataset.slot === "step" ? `step ${row.dataset.step}` : "thinking"
      if (seen.has(key)) continue
      seen.add(key)
      rows.push([key, text(row)])
    }
    // Every other visible text node of the transcript, in page order.
    const other: string[] = []
    if (transcript !== null) {
      const walker = document.createTreeWalker(transcript, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null;) {
        const parent = node.parentElement
        if (
          parent !== null &&
          parent.closest(rowSelector) === null &&
          visible(parent)
        ) {
          other.push(node.textContent ?? "")
        }
        node = walker.nextNode()
      }
    }
    rows.push(["transcript", words(other.join(" "))])
    const pairs: string[] = []
    let previous: string | null = null
    // A thought shows as [data-slot=thinking] with its step. The live
    // "Thinking" label has no step, and is not a line between two calls.
    for (const element of transcript?.querySelectorAll<HTMLElement>(
      "[data-slot=step], [data-slot=turn-text], [data-slot=thinking][data-step]",
    ) ?? []) {
      if (!visible(element)) continue
      if (element.dataset.slot !== "step") {
        if (text(element) !== "") previous = null
        continue
      }
      const key = `step ${element.dataset.step}`
      if (previous !== null && previous !== key) {
        pairs.push(`${previous}, ${key}`)
      }
      previous = key
    }
    if (facts !== null) rows.push(["header", words(facts.textContent ?? "")])
    const cards = [
      ...document.querySelectorAll<HTMLElement>("[data-slot=approval-card]"),
    ]
      .filter((card) => visible(card))
      .map((card) => {
        const deny = [...card.querySelectorAll("button")].find(
          (button) => words(button.textContent ?? "") === "Deny",
        )
        return {
          title: words(
            card.querySelector("[data-slot=item-title]")?.textContent ?? "",
          ),
          state: card.dataset.approvalState ?? null,
          denyDisabled: deny === undefined ? null : deny.disabled,
        }
      })
    // Positions count from the top of the scrolled content, so a scroll does
    // not read as a move.
    const scroller =
      view?.querySelector("[data-slot=message-scroller-viewport]") ?? null
    const top =
      (scroller?.getBoundingClientRect().top ?? 0) - (scroller?.scrollTop ?? 0)
    const folds: [string, string][] = []
    for (const header of transcript?.querySelectorAll<HTMLElement>(
      "[data-slot=chain-of-thought-header]",
    ) ?? []) {
      if (!visible(header)) continue
      folds.push([header.dataset.state ?? "", words(header.textContent ?? "")])
    }
    const card = transcript?.querySelector("[data-slot=pr-card]")
    const texts: number[] = []
    for (const text of transcript?.querySelectorAll("[data-slot=turn-text]") ??
      []) {
      if (visible(text)) {
        texts.push(Math.round(text.getBoundingClientRect().top - top))
      }
    }
    return {
      at,
      state: view?.dataset.runState ?? null,
      cost: facts?.textContent?.match(/\$\d+(?:\.\d+)?/)?.[0] ?? null,
      rows,
      cards,
      scrollTop: scroller?.scrollTop ?? null,
      folds,
      pr:
        card === null || card === undefined || !visible(card)
          ? null
          : Math.round(card.getBoundingClientRect().top - top),
      texts,
      pairs,
    }
  }
  const tick = (at: number) => {
    if (changed) {
      changed = false
      const frame = read(at)
      const key = JSON.stringify([
        frame.state,
        frame.cost,
        frame.rows,
        frame.cards,
        frame.scrollTop,
        frame.folds,
        frame.pr,
        frame.texts,
        frame.pairs,
      ])
      if (key !== last) {
        last = key
        frames.push(frame)
      }
    }
    requestAnimationFrame(tick)
  }
  new MutationObserver(() => {
    changed = true
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  // A scroll changes no node, and the scroller does not bubble its event.
  document.addEventListener(
    "scroll",
    () => {
      changed = true
    },
    { capture: true },
  )
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      // The threads of other tests join the sidebar list and move its rows.
      // Those moves are not the run on this page.
      const sources: { node?: Node | null }[] =
        Reflect.get(entry, "sources") ?? []
      if (
        sources.length > 0 &&
        sources.every(
          (source) =>
            source.node instanceof Element &&
            source.node.closest("[data-slot=thread-panel]") !== null,
        )
      )
        continue
      shifts.push({
        at: entry.startTime,
        value: Number(Reflect.get(entry, "value")),
      })
    }
  }).observe({ type: "layout-shift", buffered: true })
  requestAnimationFrame(tick)
}
