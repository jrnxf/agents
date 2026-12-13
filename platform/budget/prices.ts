// The one table of model ids, their aliases and their prices (M4 6.11). The
// budget estimate of an open query (rules.ts) and the model proxy of a
// sandbox (platform/model-proxy) both read it, so a model has one price.

import type { WeightedTokens } from "@jrnxf/agents/chat/server"

export type Price = {
  /** USD for each million input tokens. */
  input: number
  /** A higher input price for a long prompt. */
  longPrompt?: { aboveTokens: number; input: number }
}

/**
 * The input prices of the Anthropic price list, cached by the claude-api
 * skill on 2026-11-03. The other token kinds follow from the ratios of
 * costWeight.
 */
const inputPrices: Record<string, Price> = {
  "claude-fable-5-2": { input: 8 },
  "claude-fable-5-1": { input: 10 },
  "claude-fable-5": { input: 10 },
  "claude-mythos-5-2": { input: 8 },
  "claude-mythos-5-1": { input: 10 },
  "claude-opus-5-5": { input: 4 },
  "claude-opus-5": { input: 5 },
  "claude-opus-4-8": { input: 5 },
  "claude-opus-4-7": { input: 5 },
  "claude-opus-4-6": { input: 5 },
  "claude-sonnet-5-5": { input: 2 },
  "claude-sonnet-5": { input: 2 },
  "claude-sonnet-4-6": { input: 3 },
  "claude-haiku-5-5": {
    input: 0.1,
    longPrompt: { aboveTokens: 100_000, input: 0.5 },
  },
  "claude-haiku-4-5": { input: 1 },
}

/**
 * The model id of each alias that an agent definition can name, as the
 * models list of the claude-api skill gave it on 2026-12-04. Each id must
 * have a price above.
 */
const aliases: Record<string, string> = {
  fable: "claude-fable-5-2",
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
}

/** The model with the lowest input price, for a check that makes no output. */
export const cheapestModel = Object.entries(inputPrices).reduce((low, entry) =>
  entry[1].input < low[1].input ? entry : low,
)[0]

export const highestInputPrice = Math.max(
  ...Object.values(inputPrices).map((price) => price.input),
)

// A dated id, such as claude-haiku-4-5-20251001, has the price of its family.
const dated = /^-\d{8}$/

/**
 * The price of a model id, of a dated id of it, or of an alias of it. Null
 * when it has none:
 * another suffix, such as claude-sonnet-5-1, is not taken as a model of
 * the table, so it gets no price that may be too low.
 */
export function priceOf(model: string): Price | null {
  const name = resolveModel(model)
  for (const [id, price] of Object.entries(inputPrices)) {
    if (isModelOf(name, id)) return price
  }
  return null
}

/** The model id of an alias, or the name itself when it is no alias. */
export function resolveModel(name: string): string {
  return aliases[name] ?? name
}

/**
 * True when `model` is `id` itself, or a dated id of it. A longer id of
 * another family (claude-opus-5 and claude-opus-5-5) does not match.
 */
export function isModelOf(model: string, id: string): boolean {
  return (
    model === id || (model.startsWith(id) && dated.test(model.slice(id.length)))
  )
}

export type { WeightedTokens }

/**
 * The relative price of a set of tokens, in units of one input token. The
 * ratios are those of the Anthropic list prices: output 5, cache read 0.1,
 * 5-minute cache write 1.25, 1-hour cache write 2. The tests check them
 * against the costUSD of every recording. The 5-minute rate is not in the
 * recordings, because the SDK wrote only 1-hour caches.
 */
export function costWeight(tokens: WeightedTokens): number {
  return (
    tokens.inputTokens +
    5 * tokens.outputTokens +
    0.1 * tokens.cacheReadTokens +
    1.25 * tokens.cacheWrite5mTokens +
    2 * tokens.cacheWrite1hTokens
  )
}

/**
 * The fee of one search of the web search server tool: 10 USD for each
 * 1,000 searches, on the web search page of the vendor docs (2026-12-06).
 * It comes on top of the tokens, and a failed search is free.
 */
export const WEB_SEARCH_USD = 10 / 1000

/** The token counts of one reply of the model API. */
export type ReplyTokens = WeightedTokens

/**
 * The cost of one reply at API prices. A model with no price takes the
 * highest price of the table, so the cost errs high. The proxy refuses
 * such a model before it gets here.
 */
export function replyCostUsd(model: string, tokens: ReplyTokens): number {
  const price = priceOf(model)
  const prompt =
    tokens.inputTokens +
    tokens.cacheReadTokens +
    tokens.cacheWrite5mTokens +
    tokens.cacheWrite1hTokens
  const input =
    price === null
      ? highestInputPrice
      : price.longPrompt !== undefined && prompt > price.longPrompt.aboveTokens
        ? price.longPrompt.input
        : price.input
  return (costWeight(tokens) * input) / 1_000_000
}
