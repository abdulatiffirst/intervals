export class AppError extends Error {
  readonly code: string
  readonly status: number
  readonly details: unknown
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found.`)
