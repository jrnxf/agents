// The notification channel interface (spec 5.12). A caller (an approval, a
// budget stop, a failed run) sends one notification through a channel and
// knows nothing else. Web Push is the first channel. Pushover or APNs join
// by implementing this type, with no change to a caller.

export type Notification = {
  title: string
  body: string
  /** The page that opens on a tap. It can be a path of the UI. */
  url: string
}

export type NotificationChannel = {
  /** A short name for the log. */
  readonly name: string
  /**
   * Sends the notification. It resolves when the channel has handed it on.
   * It rejects only when the channel could not send at all.
   */
  send(notification: Notification): Promise<void>
}

/**
 * One channel that sends to each channel of the list. A failure of one
 * channel does not stop the others, and each failure goes to the log.
 */
export function combineChannels(
  channels: readonly NotificationChannel[],
  log: (line: string) => void = (line) => console.warn(line)
): NotificationChannel {
  return {
    name: channels.map((channel) => channel.name).join("+") || "none",
    async send(notification) {
      const results = await Promise.allSettled(
        channels.map((channel) => channel.send(notification))
      )
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          const reason: unknown = result.reason
          log(
            `The ${channels[index]?.name ?? "?"} channel failed: ${
              reason instanceof Error ? reason.message : String(reason)
            }`
          )
        }
      }
    },
  }
}
