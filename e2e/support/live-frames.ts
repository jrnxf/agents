// The frame watcher of the browser guards. It runs in the page and logs each
// painted frame of the live part of the run page, so a guard can find a state
// that showed for a frame or two. A screenshot almost never catches one.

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
}

// Runs in the page before its own scripts. A MutationObserver marks the page
// as changed, and the next animation frame reads the live part, so each entry
// is a frame that the browser painted. A state that React drew and took back
// before a paint is not in the log, as a person cannot see it either.
export function watchLiveStates(): void {
  const frames: Frame[] = []
  Reflect.set(window, "liveFrames", frames)
  let changed = true
  let last = ""
  // The page gets only the source of this function, so its helpers live
  // inside it.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()
  // What a person can see: not hidden, and not in a panel that closes, which
  // counts as gone from the frame its close starts. The text that holds the
  // width of a number is in the page with visibility: hidden.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.closest("[data-slot=collapsible-content][data-closed]") === null
  const read = (at: number): Frame => {
    const view = document.querySelector<HTMLElement>("[data-slot=run-view]")
    const facts = document.querySelector("[data-slot=run-facts]")
    const transcript = document.querySelector('[aria-label="Run transcript"]')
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
      rows.push([key, words(row.textContent ?? "")])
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
    const scroller = document.querySelector(
      "[data-slot=message-scroller-viewport]",
    )
    return {
      at,
      state: view?.dataset.runState ?? null,
      cost: facts?.textContent?.match(/\$\d+(?:\.\d+)?/)?.[0] ?? null,
      rows,
      cards,
      scrollTop: scroller?.scrollTop ?? null,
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
  requestAnimationFrame(tick)
}
