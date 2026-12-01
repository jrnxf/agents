import {
  type QueryKey,
  QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
  useSuspenseQueries,
  useSuspenseQuery,
} from "@tanstack/react-query"
import type {
  AgentListResponse,
  AllRunsResponse,
  AgentSourceResponse,
  AnswerApprovalRequest,
  ApiFeedFilter,
  AnswerApprovalResponse,
  MachineResponse,
  ScheduleControlResponse,
  UnskipRequest,
  ScheduleRunResponse,
  CancelRunResponse,
  AgentResponse,
  RemoveSteerResponse,
  RetryRunRequest,
  RetryRunResponse,
  RunDetailResponse,
  RunListResponse,
  RunResponse,
  ScheduleResponse,
  StartRunRequest,
  StoreDeleteRequest,
  StoreDeleteResponse,
  StoreResponse,
  StoreSetRequest,
  StoreSetResponse,
  SteerRunRequest,
  SteerRunResponse,
  UsageResponse,
} from "@platform/http/api-types"

import { ApiRequestError, api } from "./client"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // A 4xx answer will not change on a second try.
      retry: (count, error) =>
        !(
          error instanceof ApiRequestError &&
          error.status >= 400 &&
          error.status < 500
        ) && count < 2,
    },
  },
})

/**
 * Marks the queries under a key as old and loads them again. A plain
 * invalidate cancels a fetch in flight. For a feed that fetch can be
 * "Load older runs", and the feed then loads only the pages it had, so the
 * older rows never come. Here a fetch in flight ends first. It may have
 * started before the change, so the queries load once more after it.
 */
export async function refresh(
  client: QueryClient,
  queryKey: QueryKey
): Promise<void> {
  const busy = client.isFetching({ queryKey }) > 0
  await client.invalidateQueries({ queryKey }, { cancelRefetch: false })
  if (busy) {
    await client.refetchQueries(
      { queryKey, type: "active" },
      { cancelRefetch: false }
    )
  }
}

const RECENT_LIMIT = 20

export const keys = {
  agents: ["agents", "list"] as const,
  agent: (id: string) => ["agents", "detail", id] as const,
  source: (id: string) => ["agents", "source", id] as const,
  store: (id: string) => ["agents", "store", id] as const,
  // All run lists of one agent share this prefix, so one call refreshes them.
  agentRuns: (id: string) => ["agents", "runs", id] as const,
  // One feed for each filter. The service cuts the feed to the filter.
  feed: (id: string, filter: ApiFeedFilter) =>
    ["agents", "runs", id, "feed", filter] as const,
  recent: (id: string) => ["agents", "runs", id, "recent"] as const,
  run: (id: string) => ["runs", id] as const,
  // The prefixes of all stored run data, for a refresh after a gap.
  allAgentRuns: ["agents", "runs"] as const,
  allStores: ["agents", "store"] as const,
  allRuns: ["runs"] as const,
  // One feed of all agents for each filter, agent and trigger.
  allFeeds: ["runs", "feed"] as const,
  allFeed: (filter: ApiFeedFilter, agent: string, trigger: string) =>
    ["runs", "feed", filter, agent, trigger] as const,
  machine: ["machine"] as const,
  usage: ["usage"] as const,
  schedule: ["schedule"] as const,
}

// The query options are shared by the route loaders, which fetch before a
// screen renders, and by the hooks of the screens.
export const agentsQuery = queryOptions({
  queryKey: keys.agents,
  queryFn: ({ signal }) => api.get<AgentListResponse>("/api/agents", signal),
  select: (data) => data.agents,
})

export const usageQuery = queryOptions({
  queryKey: keys.usage,
  queryFn: ({ signal }) => api.get<UsageResponse>("/api/usage", signal),
})

export const scheduleQuery = queryOptions({
  queryKey: keys.schedule,
  queryFn: ({ signal }) => api.get<ScheduleResponse>("/api/schedule", signal),
})

export const agentQuery = (id: string) =>
  queryOptions({
    queryKey: keys.agent(id),
    queryFn: ({ signal }) =>
      api.get<AgentResponse>(`/api/agents/${encodeURIComponent(id)}`, signal),
  })

export const sourceQuery = (id: string) =>
  queryOptions({
    queryKey: keys.source(id),
    queryFn: ({ signal }) =>
      api.get<AgentSourceResponse>(
        `/api/agents/${encodeURIComponent(id)}/source`,
        signal
      ),
    // The service reads the file once at start, so the text stays the same.
    staleTime: Infinity,
  })

export const storeQuery = (id: string) =>
  queryOptions({
    queryKey: keys.store(id),
    queryFn: ({ signal }) =>
      api.get<StoreResponse>(
        `/api/agents/${encodeURIComponent(id)}/store`,
        signal
      ),
  })

/** The runs of one page of the feed. */
export const FEED_PAGE = 50

function runsPath(
  agentId: string,
  limit: number,
  before: number | null,
  filter: ApiFeedFilter = "all"
) {
  const query = new URLSearchParams({ limit: String(limit) })
  if (before !== null) query.set("before", String(before))
  if (filter !== "all") query.set("filter", filter)
  return `/api/agents/${encodeURIComponent(agentId)}/runs?${query}`
}

/**
 * The feed of one agent, newest first. The service folds the runs, adds the
 * missed slots and cuts the entries to the filter. Its counts cover all runs
 * of the agent with every filter.
 */
export const feedQuery = (agentId: string, filter: ApiFeedFilter = "all") =>
  infiniteQueryOptions({
    queryKey: keys.feed(agentId, filter),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<RunListResponse>(
        runsPath(agentId, FEED_PAGE, pageParam, filter),
        signal
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

/** The agent and the trigger that cut the feed of all agents. "" is no cut. */
export type AllFeedCut = { agent: string; trigger: string }

/**
 * The feed of all agents, newest first. The service folds the runs of one
 * agent, adds the missed slots and cuts the entries to the filter. Its counts
 * cover all runs of the agent and the trigger, with every filter.
 */
export const allFeedQuery = (
  filter: ApiFeedFilter = "all",
  cut: AllFeedCut = { agent: "", trigger: "" }
) =>
  infiniteQueryOptions({
    queryKey: keys.allFeed(filter, cut.agent, cut.trigger),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: String(FEED_PAGE) })
      if (pageParam !== null) query.set("before", pageParam)
      if (filter !== "all") query.set("filter", filter)
      if (cut.agent !== "") query.set("agent", cut.agent)
      if (cut.trigger !== "") query.set("trigger", cut.trigger)
      return api.get<AllRunsResponse>(`/api/runs?${query}`, signal)
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

export const machineQuery = queryOptions({
  queryKey: keys.machine,
  queryFn: ({ signal }) => api.get<MachineResponse>("/api/machine", signal),
})

export const recentQuery = (agentId: string) =>
  queryOptions({
    queryKey: keys.recent(agentId),
    queryFn: ({ signal }) =>
      api.get<RunListResponse>(runsPath(agentId, RECENT_LIMIT, null), signal),
  })

export const runQuery = (runId: string) =>
  queryOptions({
    queryKey: keys.run(runId),
    queryFn: ({ signal }) =>
      api.get<RunDetailResponse>(
        `/api/runs/${encodeURIComponent(runId)}`,
        signal
      ),
  })

export function useAgents() {
  return useQuery(agentsQuery)
}

/** The agent list for a screen under a route loader that fetched it. */
export function useSuspenseAgents() {
  return useSuspenseQuery(agentsQuery)
}

/** The usage for the sidebar ring. It loads again each half minute. */
export function useUsage() {
  return useQuery({ ...usageQuery, refetchInterval: 30_000 })
}

export function useSuspenseUsage() {
  return useSuspenseQuery(usageQuery)
}

export function useSuspenseAgent(id: string) {
  return useSuspenseQuery(agentQuery(id))
}

/** The definition file of one agent. A Suspense boundary shows its skeleton. */
export function useSuspenseAgentSource(id: string) {
  return useSuspenseQuery(sourceQuery(id))
}

/** The keys of the store of one agent. */
export function useSuspenseAgentStore(id: string) {
  return useSuspenseQuery(storeQuery(id))
}

/**
 * Adds or replaces one key of the store. The service refuses a save when the
 * key changed after the editor opened it, so the list loads again after any
 * answer, and the editor then holds the new value as its base.
 */
export function useSetStoreValue(agentId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StoreSetRequest) =>
      api.post<StoreSetResponse>(
        `/api/agents/${encodeURIComponent(agentId)}/store`,
        request
      ),
    onSettled: () => refresh(client, keys.store(agentId)),
  })
}

/** Deletes one key of the store, unless it changed after the editor opened it. */
export function useDeleteStoreValue(agentId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StoreDeleteRequest) =>
      api.delete<StoreDeleteResponse>(
        `/api/agents/${encodeURIComponent(agentId)}/store`,
        request
      ),
    onSettled: () => refresh(client, keys.store(agentId)),
  })
}

/** The feed of one agent under one filter, with a cursor for older runs. */
export function useSuspenseAgentFeed(agentId: string, filter: ApiFeedFilter) {
  return useSuspenseInfiniteQuery(feedQuery(agentId, filter))
}

/** The feed of all agents under one filter, agent and trigger. */
export function useSuspenseAllFeed(filter: ApiFeedFilter, cut: AllFeedCut) {
  return useSuspenseInfiniteQuery(allFeedQuery(filter, cut))
}

/** The host and its samples. The cards show now, so they load each 15 s. */
export function useSuspenseMachine() {
  return useSuspenseQuery({ ...machineQuery, refetchInterval: 15_000 })
}

/**
 * One control of a schedule: pause, resume or skip. The answer is the schedule
 * as it is now, so the list loads again.
 */
export function useScheduleControl(scheduleId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (action: "pause" | "resume" | "skip") =>
      api.post<ScheduleControlResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/${action}`
      ),
    onSettled: () => {
      void refresh(client, keys.schedule)
    },
  })
}

/**
 * Takes back the skip of one slot. The answer is the schedule as it is now,
 * so the list loads again. `onTakenBack` runs also when the screen that
 * asked is gone.
 */
export function useScheduleUnskip(scheduleId: string, onTakenBack: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (slot: string) =>
      api.delete<ScheduleControlResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/skip`,
        { slot } satisfies UnskipRequest
      ),
    onSuccess: onTakenBack,
    onSettled: () => {
      void refresh(client, keys.schedule)
    },
  })
}

/**
 * Starts the run of a schedule at once. The run is in the feeds, and the
 * schedule has the same next slot.
 */
export function useScheduleRunNow(scheduleId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<ScheduleRunResponse>(
        `/api/schedule/${encodeURIComponent(scheduleId)}/run`
      ),
    onSettled: (data) => {
      void refresh(client, keys.schedule)
      void refresh(client, keys.allFeeds)
      if (data !== undefined) {
        void refresh(client, keys.agentRuns(data.run.agentId))
      }
    },
  })
}

/** The newest runs of several agents, for the strips and the home list. */
export function useSuspenseRecentRuns(agentIds: string[]) {
  return useSuspenseQueries({ queries: agentIds.map(recentQuery) })
}

/**
 * The newest runs of several agents in one list, with no Suspense, for the
 * command menu. `pending` is true until every list is here.
 */
export function useRecentRuns(agentIds: string[]) {
  return useQueries({
    queries: agentIds.map(recentQuery),
    combine: (results) => ({
      pending: results.some((result) => result.isPending),
      runs: results.flatMap((result) => result.data?.runs ?? []),
    }),
  })
}

/**
 * The schedules with their next slots. A slot passes with the clock and not
 * with an event, so the list loads again each minute.
 */
export function useSuspenseSchedule() {
  return useSuspenseQuery({ ...scheduleQuery, refetchInterval: 60_000 })
}

/** One run with its steps. With no id, as on a page that shows no run, it rests. */
export function useRun(runId: string | undefined) {
  return useQuery({
    ...runQuery(runId ?? ""),
    enabled: runId !== undefined,
  })
}

export function useSuspenseRun(runId: string) {
  return useSuspenseQuery(runQuery(runId))
}

export function useStartRun() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: StartRunRequest) =>
      api.post<RunResponse>("/api/runs", request),
    onSuccess: ({ run }) => {
      void refresh(client, keys.agentRuns(run.agentId))
      void refresh(client, keys.allFeeds)
    },
  })
}

/** Cancels a run. The run row, and the feeds that show it, load again. */
export function useCancelRun(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      api.post<CancelRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/cancel`
      ),
    onSettled: (data) => {
      void refresh(client, keys.run(runId))
      void refresh(client, keys.allFeeds)
      if (data !== undefined) {
        void refresh(client, keys.agentRuns(data.run.agentId))
      } else {
        // A failed cancel (409: the run ended first) still changes the lists.
        void refresh(client, keys.allAgentRuns)
      }
    },
  })
}

/**
 * Sends a message into a run: a steer for a running run, a note for a
 * waiting run. The run stream brings the stored event, so no query loads
 * again.
 */
export function useSteerRun(runId: string) {
  return useMutation({
    mutationFn: (request: SteerRunRequest) =>
      api.post<SteerRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/steer`,
        request
      ),
  })
}

/**
 * Takes a queued steer back before the model reads it. The run stream brings
 * the removal. A 409 says that the model read the message first, or that the
 * run gave its last answer.
 */
export function useRemoveSteer(runId: string) {
  return useMutation({
    mutationFn: (steerId: string) =>
      api.delete<RemoveSteerResponse>(
        `/api/runs/${encodeURIComponent(runId)}/steer/${encodeURIComponent(steerId)}`
      ),
  })
}

/**
 * Approves or denies one approval of a run, with an optional note for the
 * model. The run stream brings the answer and the resume. The run row and
 * the feeds load again for the new state.
 */
export function useAnswerApproval(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      approvalId,
      ...request
    }: AnswerApprovalRequest & { approvalId: string }) =>
      api.post<AnswerApprovalResponse>(
        `/api/approvals/${encodeURIComponent(approvalId)}`,
        request
      ),
    onSettled: (data) => {
      void refresh(client, keys.run(runId))
      void refresh(client, keys.allFeeds)
      if (data !== undefined) {
        void refresh(client, keys.agentRuns(data.run.agentId))
      } else {
        // A 409 (an answer came first, or the run ended) still changes them.
        void refresh(client, keys.allAgentRuns)
      }
    },
  })
}

/**
 * Retries a failed run, from the failed step or from the start. The answer
 * is the new run, queued. The failed run loads again for the link to its
 * retry, and the feeds load again for the new run.
 */
export function useRetryRun(runId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: RetryRunRequest) =>
      api.post<RetryRunResponse>(
        `/api/runs/${encodeURIComponent(runId)}/retry`,
        request
      ),
    onSuccess: ({ run }) => {
      void refresh(client, keys.run(runId))
      void refresh(client, keys.agentRuns(run.agentId))
      void refresh(client, keys.allFeeds)
    },
  })
}
