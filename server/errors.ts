// An error that is answered to the caller as { error, field? }.
export class HttpError extends Error {
  statusCode: number
  field: string | undefined

  // error: a plain sentence for a person. field: the input field it belongs to.
  constructor(statusCode: number, error: string, field?: string) {
    super(error)
    this.statusCode = statusCode
    this.field = field
  }
}
