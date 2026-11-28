import {
  QueryClient,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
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
  StartRunRequest,
  SteerRunRequest,
  SteerRunResponse,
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
}

export function useAgents() {
  return useQuery({
    queryKey: keys.agents,
    queryFn: ({ signal }) => api.get<AgentListResponse>("/api/agents", signal),
    select: (data) => data.agents,
  })
}

export function useAgent(id: string) {
  return useQuery({
    queryKey: keys.agent(id),
    queryFn: ({ signal }) =>
      api.get<AgentResponse>(`/api/agents/${encodeURIComponent(id)}`, signal),
  })
}

/** The definition file of one agent, loaded when `enabled` turns true. */
export function useAgentSource(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.source(id),
    queryFn: ({ signal }) =>
      api.get<AgentSourceResponse>(
        `/api/agents/${encodeURIComponent(id)}/source`,
        signal
      ),
    enabled,
    // The service reads the file once at start, so the text stays the same.
    staleTime: Infinity,
  })
}

function runsPath(agentId: string, limit: number, before: number | null) {
  const query = new URLSearchParams({ limit: String(limit) })
  if (before !== null) query.set("before", String(before))
  return `/api/agents/${encodeURIComponent(agentId)}/runs?${query}`
}

/** The run feed of one agent, newest first, with a cursor for older runs. */
export function useAgentRuns(agentId: string) {
  return useInfiniteQuery({
    queryKey: keys.feed(agentId),
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      api.get<RunListResponse>(runsPath(agentId, 50, pageParam), signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  })
}

/** The newest runs of several agents, for the strips and the home list. */
export function useRecentRuns(agentIds: string[]) {
  return useQueries({
    queries: agentIds.map((id) => ({
      queryKey: keys.recent(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.get<RunListResponse>(runsPath(id, RECENT_LIMIT, null), signal),
    })),
  })
}

/** One run with its steps. With no id, as on a page that shows no run, it rests. */
export function useRun(runId: string | undefined) {
  return useQuery({
    queryKey: keys.run(runId ?? ""),
    queryFn: ({ signal }) =>
      api.get<RunDetailResponse>(
        `/api/runs/${encodeURIComponent(runId ?? "")}`,
        signal
      ),
    enabled: runId !== undefined,
  })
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
