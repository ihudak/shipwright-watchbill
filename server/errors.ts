// An error that is answered to the caller as { error, field?, versions? }.
export class HttpError extends Error {
  statusCode: number
  field: string | undefined
  versions: number[] | undefined

  // error: a plain sentence for a person. field: the input field it belongs to. versions: those of the
  // contract that the server knows, for a caller who sent another.
  constructor(statusCode: number, error: string, field?: string, versions?: number[]) {
    super(error)
    this.statusCode = statusCode
    this.field = field
    this.versions = versions
  }
}
