/** Signing in: Supabase in production, a token from this computer's own server in local mode. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { useSyncExternalStore } from 'react'
import type { PublicConfig } from '../../shared/types.ts'
import { api, configureApi, RequestError } from './api.ts'

export type AuthState =
  | { phase: 'loading' }
  | { phase: 'unreachable' }
  | { phase: 'unconfigured'; problems: string[] }
  | { phase: 'signedOut'; mode: PublicConfig['mode']; notice?: 'ended' | 'link' }
  | { phase: 'recovery' }
  | { phase: 'signedIn'; mode: PublicConfig['mode']; email: string | null }

const LOCAL = 'intervals.local'
const CONFIG = 'intervals.config'
const SIGNED_IN = 'intervals.signedIn' // lets a cached session open while offline

let state: AuthState = { phase: 'loading' }
let supabase: SupabaseClient | null = null
let config: PublicConfig | null = null
const listeners = new Set<() => void>()
function set(next: AuthState): void { state = next; listeners.forEach((l) => l()) }
export const useAuth = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => state)

configureApi({
  token: async () => (config?.mode === 'local' ? localStorage.getItem(LOCAL) : ((await supabase?.auth.getSession())?.data.session?.access_token ?? null)),
  unauthorized: () => {
    if (state.phase !== 'signedIn' || !config) return
    localStorage.removeItem(LOCAL)
    localStorage.removeItem(SIGNED_IN)
    set({ phase: 'signedOut', mode: config.mode, notice: 'ended' })
  },
})

export async function startAuth(): Promise<void> {
  let offline = !navigator.onLine
  try {
    config = await api<PublicConfig>('GET', '/config')
    localStorage.setItem(CONFIG, JSON.stringify(config))
  } catch {
    offline = true
    config = JSON.parse(localStorage.getItem(CONFIG) ?? 'null') as PublicConfig | null
    if (!config) return set({ phase: 'unreachable' })
  }
  set({ phase: 'loading' })
  if (config.problems.length > 0) return set({ phase: 'unconfigured', problems: config.problems })
  if (config.mode === 'local') {
    return set(localStorage.getItem(LOCAL) ? { phase: 'signedIn', mode: 'local', email: null } : { phase: 'signedOut', mode: 'local' })
  }
  const { createClient } = await import('@supabase/supabase-js')
  supabase ??= createClient(config.supabaseUrl!, config.supabaseKey!, { auth: { flowType: 'pkce' } })
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') set({ phase: 'recovery' })
    else if (event === 'SIGNED_OUT' && navigator.onLine) { localStorage.removeItem(SIGNED_IN); set({ phase: 'signedOut', mode: 'supabase' }) }
    else if (session && state.phase === 'loading') set({ phase: 'signedIn', mode: 'supabase', email: session.user.email ?? null })
  })
  const { data } = await supabase.auth.getSession()
  if (state.phase !== 'loading') return
  if (data.session || (offline && localStorage.getItem(SIGNED_IN))) set({ phase: 'signedIn', mode: 'supabase', email: data.session?.user.email ?? null })
  else set({ phase: 'signedOut', mode: 'supabase', notice: openedByBrokenLink() ? 'link' : undefined })
}

/** A password reset link works once, and only in the browser that asked for it. */
function openedByBrokenLink(): boolean {
  const query = new URLSearchParams(location.search)
  const broken = query.has('code') || query.has('error_code') || new URLSearchParams(location.hash.slice(1)).has('error_code')
  if (broken) history.replaceState(null, '', location.pathname)
  return broken
}

export async function signInLocal(): Promise<void> {
  const { token } = await api<{ token: string }>('POST', '/local/session')
  localStorage.setItem(LOCAL, token)
  set({ phase: 'signedIn', mode: 'local', email: null })
}

export async function signIn(email: string, password: string): Promise<void> {
  const { data, error } = await supabase!.auth.signInWithPassword({ email, password })
  if (error) throw new RequestError(error.status ?? 0, error.status === 429 ? 'rate_limited' : error.status ? 'credentials' : 'network', error.message)
  try {
    await api('GET', '/settings') // the server decides whether this is the owner
  } catch (e) {
    if (e instanceof RequestError && e.code === 'not_owner') { await supabase!.auth.signOut(); throw e }
    if (e instanceof RequestError && e.status === 503) { await supabase!.auth.signOut(); throw e }
  }
  localStorage.setItem(SIGNED_IN, '1')
  set({ phase: 'signedIn', mode: 'supabase', email: data.user.email ?? null })
}

export async function sendReset(email: string): Promise<void> {
  const { error } = await supabase!.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/` })
  if (error && error.status === 429) throw new RequestError(429, 'rate_limited', error.message)
}

/** `current` is checked first, except when arriving from a reset link. */
export async function setPassword(next: string, current: string | null): Promise<void> {
  if (current !== null) {
    const email = (await supabase!.auth.getUser()).data.user?.email
    const { error } = await supabase!.auth.signInWithPassword({ email: email ?? '', password: current })
    if (error) throw new RequestError(400, 'wrong_password', error.message)
  }
  const { data, error } = await supabase!.auth.updateUser({ password: next })
  if (error) throw new RequestError(error.status ?? 400, error.code ?? 'password', error.message)
  if (state.phase === 'recovery') { localStorage.setItem(SIGNED_IN, '1'); set({ phase: 'signedIn', mode: 'supabase', email: data.user.email ?? null }) }
}

export async function signOut(): Promise<void> {
  localStorage.removeItem(LOCAL)
  localStorage.removeItem(SIGNED_IN)
  await supabase?.auth.signOut({ scope: 'local' }).catch(() => undefined)
  if (config) set({ phase: 'signedOut', mode: config.mode })
}
