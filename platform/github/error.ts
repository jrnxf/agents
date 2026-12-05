// An answer of GitHub with an error status. The status is a field, so the
// failure cause of a run names it without a read of the text
// (docs/specs/run-failure.md).
export class GitHubError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = "GitHubError"
    this.status = status
  }
}
