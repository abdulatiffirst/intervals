import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { createStore, del, get, set } from 'idb-keyval'
import { useEffect, useMemo, useState } from 'react'
import type { Category, GoogleStatus, McpStatus, ReviewLog, Settings, Stats, SyncLog, Tag, Topic } from '../../shared/types.ts'
import type { SettingsUpdate, StatsRange } from '../../shared/schemas.ts'
import { byNextReview, topicStatus } from '../../shared/status.ts'
import { setLanguage } from '../i18n/index.ts'
import { api, isReachable, RequestError, useReachable } from './api.ts'
import { flush, useOutbox } from './outbox.ts'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Never dropped while the app runs. A long time would not do: browser timers end after 24.8 days and then fire at once.
      staleTime: 30_000, gcTime: Infinity, networkMode: 'offlineFirst',
      retry: (count, error) => count < 2 && error instanceof RequestError && error.temporary && navigator.onLine,
    },
    mutations: { networkMode: 'always' },
  },
})
/** Keeps the last loaded data on this device, so the app opens and reviews work without a connection. */
const cache = createStore('intervals-cache', 'queries')
export const persister = createAsyncStoragePersister({
  storage: { getItem: (k) => get<string>(k, cache).then((v) => v ?? null), setItem: (k, v) => set(k, v, cache), removeItem: (k) => del(k, cache) },
  key: 'v1', throttleTime: 1000,
})
export async function forgetData(): Promise<void> {
  queryClient.clear()
  await persister.removeClient()
}

export const useTopics = () => useQuery({ queryKey: ['topics'], queryFn: () => api<Topic[]>('GET', '/topics'), refetchInterval: 5 * 60_000 })
export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: () => api<Category[]>('GET', '/categories') })
export const useTags = () => useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('GET', '/tags') })
export const useReviews = () => useQuery({ queryKey: ['reviews'], queryFn: () => api<ReviewLog[]>('GET', '/reviews?limit=1000') })
export const useStats = (range: StatsRange) => useQuery({ queryKey: ['stats', range], queryFn: () => api<Stats>('GET', `/stats?range=${range}`) })
export const useGoogle = () => useQuery({ queryKey: ['google'], queryFn: () => api<GoogleStatus>('GET', '/google') })
export const useGoogleLogs = (enabled: boolean) => useQuery({ queryKey: ['google', 'logs'], queryFn: () => api<SyncLog[]>('GET', '/google/logs'), enabled })
export const useMcp = () => useQuery({ queryKey: ['mcp'], queryFn: () => api<McpStatus>('GET', '/mcp') })
export const useSettingsQuery = () => useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('GET', '/settings') })

export const DEFAULTS: Settings = {
  defaultReviewDuration: 20, maxReviewsPerDay: 10, desiredRetention: 0.9, maximumIntervalDays: 36_500, defaultReviewTime: '09:00', reviewWindowStart: '09:00', reviewWindowEnd: '21:00',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', timezoneConfirmed: false, autoReschedule: true, theme: 'dark', language: 'en',
}
export const useSettings = (): Settings => useSettingsQuery().data ?? DEFAULTS

/** Everything that can change when a topic, review or date changes. */
export function useRefresh(): () => void {
  const client = useQueryClient()
  return useMemo(() => () => {
    for (const key of ['topics', 'reviews', 'stats', 'categories', 'tags', 'google']) void client.invalidateQueries({ queryKey: [key] })
    // The calendar is updated in the background after the answer: look again shortly after.
    setTimeout(() => { void client.invalidateQueries({ queryKey: ['topics'] }) }, 4_000)
  }, [client])
}
export function replaceTopic(topic: Topic): void {
  queryClient.setQueryData<Topic[]>(['topics'], (old) => old && [...old.filter((x) => x.id !== topic.id), topic].sort(byNextReview))
}

export function useUpdateSettings() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (patch: SettingsUpdate) => api<Settings>('PATCH', '/settings', patch),
    onSuccess: (s, patch) => {
      queryClient.setQueryData(['settings'], s)
      if (patch.language) setLanguage(s.language)
      refresh()
    },
  })
}

/** The current time, refreshed every minute, so "today" is right after midnight. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(id) }, [])
  return now
}

/** Topics to review now: overdue first, then today's by time. Those already reviewed on this device are left out. */
export function useQueue(): Topic[] {
  const { data } = useTopics()
  const { timezone } = useSettings()
  const now = useNow()
  const ops = useOutbox()
  return useMemo(() => {
    const queued = new Set(ops.flatMap((o) => (o.kind === 'review' ? [o.body.topicId] : [])))
    return (data ?? []).filter((x) => ['overdue', 'today'].includes(topicStatus(x, now, timezone)) && !queued.has(x.id))
      .sort(byNextReview)
  }, [data, timezone, now, ops])
}

/** Connected, and the server answers. */
export function useOnline(): boolean {
  const reachable = useReachable()
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    addEventListener('online', update); addEventListener('offline', update)
    return () => { removeEventListener('online', update); removeEventListener('offline', update) }
  }, [])
  return online && reachable
}

/** Background work while the app is open: send waiting changes, and check Google every five minutes. */
export function useBackgroundSync(): void {
  const refresh = useRefresh()
  const connected = useGoogle().data?.status === 'connected'
  useEffect(() => {
    const send = () => {
      if (!navigator.onLine) return
      void flush().then((n) => { if (n > 0 || !isReachable()) refresh() })
    }
    const visible = () => { if (document.visibilityState === 'visible') send() }
    send()
    const id = setInterval(send, 60_000)
    addEventListener('online', send); document.addEventListener('visibilitychange', visible)
    return () => { clearInterval(id); removeEventListener('online', send); document.removeEventListener('visibilitychange', visible) }
  }, [refresh])
  useEffect(() => {
    if (!connected) return
    const check = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return
      void api<{ pulled: number; pushed: number }>('POST', '/google/sync').then((r) => { if (r.pulled + r.pushed > 0) refresh() }).catch(() => undefined)
    }
    check()
    const id = setInterval(check, 5 * 60_000)
    return () => clearInterval(id)
  }, [connected, refresh])
}
