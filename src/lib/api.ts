import { useSyncExternalStore } from 'react'
import type { ApiError } from '../../shared/types.ts'
import { t, type Key } from '../i18n/index.ts'

export class RequestError extends Error {
  readonly code: string
  readonly status: number
  readonly details: any
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
  /** The server was not reached or could not answer: trying again later makes sense. */
  get temporary() { return this.status === 0 || this.status === 429 || this.status >= 500 }
}

/** Whether the server answered last time. A connected network does not mean that it can be reached. */
let reachable = true
const listeners = new Set<() => void>()
function setReachable(value: boolean): void { if (value !== reachable) { reachable = value; listeners.forEach((l) => l()) } }
export const useReachable = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => reachable)
export const isReachable = () => reachable

let getToken: () => Promise<string | null> = async () => null
let onUnauthorized: () => void = () => {}
export function configureApi(options: { token: typeof getToken; unauthorized: () => void }): void {
  getToken = options.token
  onUnauthorized = options.unauthorized
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = await getToken()
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    setReachable(false)
    throw new RequestError(0, 'network', 'network')
  }
  setReachable(true)
  if (response.status === 204) return undefined as T
  const data = (await response.json().catch(() => null)) as (T & Partial<ApiError>) | null
  if (!response.ok || data === null) {
    const e = data?.error
    if (response.status === 401) onUnauthorized()
    throw new RequestError(response.ok ? 502 : response.status, e?.code ?? 'internal', e?.message ?? 'internal', e?.details)
  }
  return data
}

const KNOWN = ['network', 'unauthorized', 'not_owner', 'credentials', 'version_conflict', 'already_reviewed', 'archived', 'past_date', 'name_taken', 'not_found',
  'not_migrated', 'database_unavailable', 'unknown_client', 'bad_redirect', 'internal', 'rate_limited', 'invalid_input', 'google', 'same_password', 'weak_password']

export function errorText(error: unknown): string {
  if (error instanceof RequestError) return KNOWN.includes(error.code) ? t(`e_${error.code}` as Key) : error.message
  return t('e_internal')
}
