import { BarChart3, CalendarDays, CircleCheckBig, Ellipsis, LayoutDashboard, Library, PanelLeftClose, PanelLeftOpen, Plug, Settings as Cog, Tags, type LucideIcon } from 'lucide-react'
import { Suspense, useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, ScrollRestoration, useLocation } from 'react-router'
import { getLanguage, setLanguage, useT, type Key } from '../i18n/index.ts'
import { useAuth } from '../lib/auth.ts'
import { api, isReachable } from '../lib/api.ts'
import { discard, flush, retry, useOutbox, type Op } from '../lib/outbox.ts'
import { applyUpdate, useUpdateReady } from '../lib/pwa.ts'
import { queryClient, useBackgroundSync, useOnline, useQueue, useRefresh, useSettingsQuery } from '../lib/queries.ts'
import type { Settings } from '../../shared/types.ts'
import { Button, Confirm, cx, Dialog, IconButton, Loaded, useToast } from './ui.tsx'

const NAV: { to: string; label: Key; icon: LucideIcon; main?: boolean }[] = [
  { to: '/', label: 'dashboard', icon: LayoutDashboard, main: true },
  { to: '/review', label: 'review', icon: CircleCheckBig, main: true },
  { to: '/calendar', label: 'calendar', icon: CalendarDays, main: true },
  { to: '/topics', label: 'topics', icon: Library, main: true },
  { to: '/labels', label: 'labels', icon: Tags },
  { to: '/statistics', label: 'statistics', icon: BarChart3 },
  { to: '/integrations', label: 'integrations', icon: Plug },
  { to: '/settings', label: 'settings', icon: Cog },
]

/** Three reviews, each gap wider than the last. */
export const Mark = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 100 100" className={className} aria-hidden fill="currentColor"><rect x="0" y="66" width="14" height="34" rx="4" /><rect x="17" y="50" width="14" height="50" rx="4" /><rect x="43" y="28" width="14" height="72" rx="4" /><rect x="86" y="0" width="14" height="100" rx="4" /></svg>
)

export function Layout() {
  const t = useT()
  const auth = useAuth()
  const settings = useSettingsQuery()
  const queue = useQueue().length
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('intervals.sidebar') === 'collapsed')
  const { pathname } = useLocation()
  const [moreAt, setMoreAt] = useState<string | null>(null) // the page it was opened on, so it closes when the page changes
  const more = moreAt === pathname
  const setMore = (open: boolean) => setMoreAt(open ? pathname : null)
  const inSession = /^\/review\/.+/.test(pathname)
  useBackgroundSync()
  useAppearance(settings.data)

  const toggle = () => { setCollapsed(!collapsed); localStorage.setItem('intervals.sidebar', collapsed ? 'open' : 'collapsed') }
  const badge = (to: string) => to === '/review' && queue > 0 ? queue : null

  return (
    <div className="min-h-dvh md:flex">
      <a href="#main" className="sr-only z-50 rounded-md bg-solid px-3 py-2 text-on-solid focus:not-sr-only focus:fixed focus:left-3 focus:top-3">{t('skip')}</a>
      <aside className={cx('sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-panel md:flex', collapsed ? 'w-[60px]' : 'w-56')}>
        <div className={cx('flex h-16 items-center', collapsed ? 'justify-center' : 'gap-2.5 px-4')}><Mark className="size-5" />{!collapsed && <span className="text-[17px] font-semibold">Intervals</span>}</div>
        <nav aria-label={t('menu')} className="flex-1 space-y-0.5 overflow-y-auto px-2">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} title={collapsed ? t(label) : undefined} aria-label={collapsed ? t(label) : undefined}
              className={({ isActive }) => cx('relative flex h-10 items-center gap-3 rounded-md', collapsed ? 'justify-center' : 'px-2.5', isActive ? 'bg-raised font-medium text-ink' : 'text-muted hover:bg-raised/60 hover:text-ink')}>
              <Icon className="size-[18px] shrink-0" aria-hidden />{!collapsed && <span className="truncate">{t(label)}</span>}
              {badge(to) && (collapsed ? <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-now" /> : <span className="tnum ml-auto text-sm text-muted">{badge(to)}</span>)}
            </NavLink>
          ))}
        </nav>
        <div className={cx('p-2', collapsed && 'flex justify-center')}><IconButton label={collapsed ? t('expand') : t('collapse')} aria-expanded={!collapsed} onClick={toggle}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</IconButton></div>
      </aside>

      <div className={cx('safe-top flex min-w-0 flex-1 flex-col', inSession ? 'pb-0' : 'pb-[calc(3.75rem+env(safe-area-inset-bottom))]', 'md:pb-0')}>
        <Notices local={auth.phase === 'signedIn' && auth.mode === 'local'} />
        <main id="main" tabIndex={-1} className="safe-x flex-1 outline-none md:px-8">
          <Loaded query={settings}>{() => <Suspense fallback={<div role="status" className="py-8 text-muted">{t('loading')}</div>}><Outlet /></Suspense>}</Loaded>
        </main>
      </div>

      {!inSession && (
        <nav aria-label={t('menu')} className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel md:hidden">
          <div className="grid h-[3.75rem] grid-cols-5">
            {NAV.filter((n) => n.main).map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cx('relative flex flex-col items-center justify-center gap-1 text-[11px]', isActive ? 'font-medium text-ink' : 'text-muted')}>
                <Icon className="size-[21px]" aria-hidden /><span className="max-w-full truncate px-0.5">{t(label)}</span>
                {badge(to) && <span className="tnum absolute left-1/2 top-1.5 ml-1.5 min-w-[18px] rounded-full bg-now px-1 text-center text-[11px] font-semibold leading-[18px] text-bg">{badge(to)}</span>}
              </NavLink>
            ))}
            <button type="button" aria-haspopup="dialog" onClick={() => setMore(true)} className={cx('flex flex-col items-center justify-center gap-1 text-[11px]', NAV.some((n) => !n.main && pathname.startsWith(n.to)) ? 'font-medium text-ink' : 'text-muted')}>
              <Ellipsis className="size-[21px]" aria-hidden />{t('more')}
            </button>
          </div>
        </nav>
      )}
      {more && (
        <Dialog title={t('more')} onClose={() => setMore(false)}>
          <nav className="-mx-2">{NAV.filter((n) => !n.main).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} onClick={() => setMore(false)} className="flex h-12 items-center gap-3 rounded-md px-2 hover:bg-raised"><Icon className="size-5 text-muted" aria-hidden />{t(label)}</NavLink>
          ))}</nav>
        </Dialog>
      )}
      <ScrollRestoration />
    </div>
  )
}

/** Theme and language follow the saved settings; the timezone is taken from this device the first time. */
function useAppearance(settings: Settings | undefined) {
  const asked = useRef(false)
  useEffect(() => {
    if (!settings) return
    document.documentElement.classList.toggle('light', settings.theme === 'light')
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', settings.theme === 'light' ? '#f6f6f4' : '#141413')
    localStorage.setItem('intervals.theme', settings.theme)
    if (settings.language !== getLanguage()) setLanguage(settings.language)
    if (!settings.timezoneConfirmed && !asked.current && navigator.onLine) {
      asked.current = true
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (timezone) void api<Settings>('PATCH', '/settings', { timezone }).then((s) => { queryClient.setQueryData(['settings'], s); void queryClient.invalidateQueries({ queryKey: ['topics'] }) }).catch(() => { asked.current = false })
    }
  }, [settings])
}

function Notices({ local }: { local: boolean }) {
  const t = useT()
  const online = useOnline()
  const ops = useOutbox()
  const refresh = useRefresh()
  const toast = useToast()
  const updateReady = useUpdateReady()
  const [open, setOpen] = useState(false)
  const failed = ops.filter((o) => o.error).length
  const send = async () => { await flush(); refresh(); if (!isReachable()) toast(t('e_network'), 'error') }
  const bar = 'safe-x flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-panel py-2 text-sm md:px-8'
  const link = 'min-h-[32px] font-medium underline underline-offset-4'
  return (
    <div role="status">
      {local && <p className={cx(bar, 'text-muted')}>{t('localBanner')}</p>}
      {!online && <p className={bar}>{t('offline')}</p>}
      {ops.length > 0 && (
        <div className={bar}>
          <span className={failed ? 'text-danger' : ''}>{failed ? t('failedN', { n: failed }) : t('queuedN', { n: ops.length })}</span>
          <button type="button" className={link} onClick={() => setOpen(true)}>{t('showChanges')}</button>
          {navigator.onLine && failed < ops.length && <button type="button" className={link} onClick={() => void send()}>{t('sendNow')}</button>}
        </div>
      )}
      {updateReady && <div className={bar}>{t('update')}<button type="button" className={link} onClick={applyUpdate}>{t('reload')}</button></div>}
      {open && <Changes ops={ops} onClose={() => setOpen(false)} />}
    </div>
  )
}

function Changes({ ops, onClose }: { ops: Op[]; onClose: () => void }) {
  const t = useT()
  const refresh = useRefresh()
  const [asking, setAsking] = useState<Op | null>(null)
  const name = (o: Op) => o.kind === 'review' ? t('op_review', { title: o.title, grade: t(`grade${o.body.grade}` as Key) }) : t(o.kind === 'create' ? 'op_create' : 'op_update', { title: o.title })
  if (asking) return <Confirm danger title={t('discardAsk')} text={name(asking)} action={t('discard')} onConfirm={() => discard(asking.id)} onClose={() => setAsking(null)} />
  return (
    <Dialog title={t('pendingTitle')} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">{t('pendingHelp')}</p>
      <ul className="divide-y divide-line">
        {ops.map((o) => (
          <li key={o.id} className="py-3">
            <p className="font-medium [overflow-wrap:anywhere]">{name(o)}</p>
            <p className={cx('text-sm', o.error ? 'text-danger' : 'text-muted')}>{o.error ?? t('waiting')}</p>
            <div className="mt-2 flex gap-2">
              {o.error && <Button onClick={() => void retry(o).then(refresh)}>{o.kind === 'update' ? t('overwrite') : t('retry')}</Button>}
              <Button variant="quiet" onClick={() => setAsking(o)}>{t('discard')}</Button>
            </div>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
