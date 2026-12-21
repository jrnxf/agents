// The prompt of a query in streaming input mode: a queue of user messages
// that stays open until the driver closes it. The SDK reads it as an async
// iterable, and the Claude Code process exits when it ends.

import type {
  SDKMessage,
  SDKUserMessageReplay,
} from "@anthropic-ai/claude-agent-sdk"

/** Claude Code took this user message into a turn. */
export function isReadBack(
  message: SDKMessage,
): message is SDKUserMessageReplay {
  return (
    message.type === "user" &&
    "isReplay" in message &&
    message.isReplay === true
  )
}

export type Input<T> = {
  push(item: T): boolean
  close(): void
  readonly open: boolean
  readonly iterable: AsyncIterable<T>
}

export function makeInput<T>(): Input<T> {
  const items: T[] = []
  let open = true
  let wake: (() => void) | null = null

  async function* read(): AsyncGenerator<T> {
    while (true) {
      const item = items.shift()
      if (item !== undefined) {
        yield item
        continue
      }
      if (!open) return
      await new Promise<void>((resolve) => (wake = resolve))
    }
  }

  const notify = () => {
    const resolve = wake
    wake = null
    resolve?.()
  }

  return {
    push(item) {
      if (!open) return false
      items.push(item)
      notify()
      return true
    },
    close() {
      open = false
      notify()
    },
    get open() {
      return open
    },
    iterable: { [Symbol.asyncIterator]: read },
  }
}
