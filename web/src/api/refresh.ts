import type { QueryClient, QueryKey } from "@tanstack/react-query"

/**
 * Marks the queries under a key as old and loads them again. A plain
 * invalidate cancels a fetch in flight. For a feed that fetch can be
 * "Load older threads", and the feed then loads only the pages it had, so the
 * older rows never come. Here a fetch in flight ends first. It may have
 * started before the change, so the queries load once more after it.
 */
export async function refresh(
  client: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const busy = client.isFetching({ queryKey }) > 0
  await client.invalidateQueries({ queryKey }, { cancelRefetch: false })
  if (busy) {
    await client.refetchQueries(
      { queryKey, type: "active" },
      { cancelRefetch: false },
    )
  }
}
