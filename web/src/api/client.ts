import type { ApiError, ApiErrorCode } from "@platform/http/api-types"

// The service codes, plus two that only the browser can see: the request did
// not reach the service, or the answer was not the shape of the API.
export type ApiRequestErrorCode = ApiErrorCode | "network"

export class ApiRequestError extends Error {
  readonly code: ApiRequestErrorCode
  /** The HTTP status. 0 when the request never got an answer. */
  readonly status: number

  constructor(code: ApiRequestErrorCode, message: string, status: number) {
    super(message)
    this.name = "ApiRequestError"
    this.code = code
    this.status = status
  }
}

function isApiError(body: unknown): body is ApiError {
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return false
  }
  const { error } = body
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  )
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

export async function toError(response: Response): Promise<ApiRequestError> {
  const body = await readJson(response)
  if (isApiError(body)) {
    return new ApiRequestError(
      body.error.code,
      body.error.message,
      response.status,
    )
  }
  return new ApiRequestError(
    "internal",
    `The service answered ${response.status} with an unexpected body.`,
    response.status,
  )
}

export type ApiClient = {
  get<T>(path: string, signal?: AbortSignal): Promise<T>
  post<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  put<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  patch<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
  delete<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>
}

type Fetcher = (path: string, init: RequestInit) => Promise<Response>

export function createClient(fetcher: Fetcher = fetch): ApiClient {
  async function request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const init: RequestInit = {
      method,
      credentials: "same-origin",
      signal,
    }
    // A state change always says it carries JSON. The service rejects any
    // other type (spec 5.13), and the check also holds for a call with no body.
    if (method !== "GET") {
      init.headers = { "Content-Type": "application/json" }
      if (body !== undefined) init.body = JSON.stringify(body)
    }

    let response: Response
    try {
      response = await fetcher(path, init)
    } catch (error) {
      if (signal?.aborted) throw error
      throw new ApiRequestError(
        "network",
        "The service did not answer. Check the connection.",
        0,
      )
    }
    if (!response.ok) throw await toError(response)
    const parsed = await readJson(response)
    if (parsed === undefined) {
      throw new ApiRequestError(
        "internal",
        "The service answered with a body that is not JSON.",
        response.status,
      )
    }
    // The route types in api-types.ts say what each path returns. The caller
    // names it, as a fetch wrapper cannot know it.
    return parsed as T
  }

  return {
    get: (path, signal) => request("GET", path, undefined, signal),
    post: (path, body, signal) => request("POST", path, body, signal),
    put: (path, body, signal) => request("PUT", path, body, signal),
    patch: (path, body, signal) => request("PATCH", path, body, signal),
    delete: (path, body, signal) => request("DELETE", path, body, signal),
  }
}

// The global fetch is read at each call, not at import, so a test that fakes
// it does not depend on which file imported this module first.
export const api = createClient((input, init) => fetch(input, init))
