// The status that the model API gives each error type (its errors page). An
// error event inside a stream comes after the status 200 of the reply, so the
// class and the words take the status of its type. Pure: the service and the
// web app both read it.

const statusOfErrorType: Record<string, number> = {
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
}

type Status = number | "refused" | null

/** The status of a failure: the status of the error type, for a 200. */
export function statusOf(cause: {
  layer: string
  status: Status
  errorType: string | null
}): Status {
  const { status, errorType } = cause
  if (cause.layer !== "model_api" || typeof status !== "number") return status
  if (status >= 400 || errorType === null) return status
  return statusOfErrorType[errorType] ?? status
}
