import {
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
  AgentSourceResponse,
  AnswerApprovalRequest,
  AnswerApprovalResponse,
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

const RECENT_LIMIT = 20

export const keys = {
  agents: ["agents", "list"] as const,
  agent: (id: string) => ["agents", "detail", id] as const,
  source: (id: string) => ["agents", "source", id] as const,
  // All run lists of one agent share this prefix, so one call refreshes them.
  agentRuns: (id: string) => ["agents", "runs", id] as const,
  feed: (id: string) => ["agents", "runs", id, "feed"] as const,
  recent: (id: string) => ["agents", "runs", id, "recent"] as const,
  run: (id: string) => ["runs", id] as const,
  // The prefixes of all stored run data, for a refresh after a gap.
  allAgentRuns: ["agents", "runs"] as const,
  allRuns: ["runs"] as const,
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

function runsPath(agentId: string, limit: number, before: number | null) {
  const query = new URLSearchParams({ limit: String(limit) })
  if (before !== null) query.set("before", String(before))
  return `/api/agents/${encodeURIComponent(agentId)}/runs?${query}`
}

export const feedQuery = (agentId: string) =>
  infiniteQueryOptions({
    queryKey: keys.feed(agentId),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<RunListResponse>(runsPath(agentId, 50, pageParam), signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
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

/** The run feed of one agent, newest first, with a cursor for older runs. */
export function useSuspenseAgentRuns(agentId: string) {
  return useSuspenseInfiniteQuery(feedQuery(agentId))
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
      void client.invalidateQueries({ queryKey: keys.agentRuns(run.agentId) })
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
      void client.invalidateQueries({ queryKey: keys.run(runId) })
      if (data !== undefined) {
        void client.invalidateQueries({
          queryKey: keys.agentRuns(data.run.agentId),
        })
      } else {
        // A failed cancel (409: the run ended first) still changes the lists.
        void client.invalidateQueries({ queryKey: keys.allAgentRuns })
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
      void client.invalidateQueries({ queryKey: keys.run(runId) })
      if (data !== undefined) {
        void client.invalidateQueries({
          queryKey: keys.agentRuns(data.run.agentId),
        })
      } else {
        // A 409 (an answer came first, or the run ended) still changes them.
        void client.invalidateQueries({ queryKey: keys.allAgentRuns })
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
      void client.invalidateQueries({ queryKey: keys.run(runId) })
      void client.invalidateQueries({ queryKey: keys.agentRuns(run.agentId) })
    },
  })
}
