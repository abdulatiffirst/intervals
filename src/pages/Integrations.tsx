import { Copy } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import type { GoogleStatus, McpStatus } from '../../shared/types.ts'
import { Button, Confirm, cx, Dialog, Field, Loaded, Page, Panel, useToast } from '../components/ui.tsx'
import { useT, type Key } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'
import { fmtWhen } from '../lib/format.ts'
import { queryClient, useGoogle, useGoogleLogs, useMcp, useNow, useRefresh, useSettings } from '../lib/queries.ts'

const RESULTS = ['connected', 'denied', 'state', 'scopes', 'no_refresh_token']

export default function Integrations() {
  const t = useT()
  const [params, setParams] = useSearchParams()
  const [result] = useState(() => params.get('google'))
  useEffect(() => { if (params.has('google')) setParams({}, { replace: true }) }, [params, setParams])
  return (
    <Page title={t('integrations')}>
      <div className="space-y-5">
        {result && <p role="status" className={cx('rounded-md border bg-panel px-4 py-3', result === 'connected' ? 'border-ok/60' : 'border-danger/60')}>{t(`gr_${RESULTS.includes(result) ? result : 'failed'}` as Key)}</p>}
        <Panel title={t('gTitle')}><div className="space-y-4 p-4"><p className="max-w-prose text-muted">{t('gIntro')}</p><Loaded query={useGoogle()}>{(g) => <Google status={g} />}</Loaded></div></Panel>
        <Panel title={t('mTitle')}><div className="space-y-4 p-4"><p className="max-w-prose text-muted">{t('mIntro')}</p><Loaded query={useMcp()}>{(m) => <Mcp status={m} />}</Loaded></div></Panel>
      </div>
    </Page>
  )
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const t = useT()
  const toast = useToast()
  return (
    <div><p className="mb-1.5 text-sm font-medium">{label}</p>
      <div className="flex gap-2"><code className="field flex min-w-0 items-center !text-sm [overflow-wrap:anywhere]">{value}</code>
        <Button onClick={() => void navigator.clipboard.writeText(value).then(() => toast(t('copied')), () => toast(t('e_internal'), 'error'))}><Copy aria-hidden /><span className="max-sm:sr-only">{t('copy')}</span></Button></div></div>
  )
}

function Google({ status: g }: { status: GoogleStatus }) {
  const t = useT()
  const toast = useToast()
  const now = useNow()
  const refresh = useRefresh()
  const { timezone } = useSettings()
  const [busy, setBusy] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [open, setOpen] = useState(false)
  const logs = useGoogleLogs(open)
  const run = async (name: string, work: () => Promise<void>) => { setBusy(name); try { await work() } catch (e) { toast(errorText(e), 'error') } finally { setBusy(null); refresh() } }
  const connect = () => run('connect', async () => { location.assign((await api<{ url: string }>('POST', '/google/connect')).url) })
  if (!g.configured) return <div className="space-y-4"><p>{t('gMissing', { names: g.missing.join(', ') })}</p><CopyValue label={t('gRedirect')} value={g.redirectUri} /></div>
  const on = g.status === 'connected'
  const facts: [string, string][] = [
    ...(g.email ? [[t('gAccount'), g.email] as [string, string]] : []), ...(g.calendarName ? [[t('gCalendar'), g.calendarName] as [string, string]] : []),
    ...(on ? [[t('gLast'), g.lastSyncedAt ? fmtWhen(g.lastSyncedAt, timezone, now) : t('never')], [t('gEvents'), t('gCounts', g.counts)], [t('gInstant'), g.webhookActive ? t('gInstantOn') : t('gInstantOff')]] as [string, string][] : []),
  ]
  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2 font-medium"><span aria-hidden className={cx('size-2.5 rounded-full', on ? 'bg-ok' : g.status === 'disconnected' ? 'bg-line-strong' : 'bg-danger')} />{t(`gs_${g.status}` as Key)}</p>
      {facts.length > 0 && <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">{facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="[overflow-wrap:anywhere]">{v}</dd></div>)}</dl>}
      {on && g.lastError && <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">{t('log_sync_failed', { error: g.lastError })}</p>}
      <div className="flex flex-wrap gap-2">
        {on && <Button variant="primary" busy={busy === 'sync'} onClick={() => void run('sync', async () => { const r = await api<{ failed: number; error: string | null }>('POST', '/google/sync'); if (r.error) toast(t('log_sync_failed', { error: r.error }), 'error'); else if (r.failed === 0) toast(t('gSynced')) })}>{busy === 'sync' ? t('gSyncing') : t('gSync')}</Button>}
        {g.status === 'calendar_missing' && <Button variant="primary" busy={busy === 'calendar'} onClick={() => void run('calendar', () => api('POST', '/google/calendar'))}>{t('gNewCalendar')}</Button>}
        {(g.status === 'disconnected' || g.status === 'reauth_required') && <Button variant="primary" busy={busy === 'connect'} onClick={() => void connect()}>{t(g.status === 'disconnected' ? 'gConnect' : 'gReconnect')}</Button>}
        {g.status !== 'disconnected' && <Button onClick={() => setAsking(true)}>{t('gDisconnect')}</Button>}
      </div>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}><summary className="inline-block min-h-8 text-sm text-muted underline underline-offset-4">{t('gLog')}</summary>
        {open && <Loaded query={logs}>{(list) => list.length === 0 ? <p className="mt-2 text-sm text-muted">{t('gNoLog')}</p> : (
          <ul className="mt-2 max-h-72 overflow-y-auto text-sm">{list.map((l) => <li key={l.id} className="border-t border-line py-2"><span className="tnum text-muted">{fmtWhen(l.createdAt, timezone, now)}</span> <span className={cx('[overflow-wrap:anywhere]', l.level === 'error' ? 'text-danger' : l.level === 'warning' && 'text-warn')}>{t(`log_${l.event}`, { ...l.details, at: l.details.at ? fmtWhen(l.details.at, timezone, now) : '' })}</span></li>)}</ul>)}</Loaded>}
      </details>
      {asking && <Confirm title={t('gDisconnect')} text={t('gDisconnectAsk')} action={t('gDisconnect')} onClose={() => setAsking(false)} onConfirm={async () => { await api('POST', '/google/disconnect'); refresh() }} />}
    </div>
  )
}

function Mcp({ status: m }: { status: McpStatus }) {
  const t = useT()
  const now = useNow()
  const { timezone } = useSettings()
  const [revoking, setRevoking] = useState<McpStatus['connections'][number] | null>(null)
  const [creating, setCreating] = useState(false)
  const reload = () => queryClient.invalidateQueries({ queryKey: ['mcp'] })
  return (
    <div className="space-y-5">
      <CopyValue label={t('mEndpoint')} value={m.endpoint} />
      {!m.endpoint.startsWith('https:') && <p className="text-sm text-warn">{t('mLocal')}</p>}
      <p className="text-sm text-muted">{t('mGuide')}</p>
      <div>
        <h3 className="mb-1 text-sm">{t('mConnections')}</h3>
        {m.connections.length === 0 ? <p className="text-muted">{t('mNone')}</p> : (
          <ul className="divide-y divide-line">{m.connections.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2.5"><div className="min-w-0 flex-1"><p className="truncate font-medium">{c.label}</p>
              <p className="text-sm text-muted">{t(`kind_${c.kind}`)}. {c.lastUsedAt ? t('mUsed', { when: fmtWhen(c.lastUsedAt, timezone, now) }) : t('mUnused')}</p></div>
              <Button onClick={() => setRevoking(c)}>{t('mRevoke')}</Button></li>))}</ul>)}
      </div>
      <div className="border-t border-line pt-4"><h3 className="mb-1 text-sm">{t('mToken')}</h3><p className="mb-3 max-w-prose text-sm text-muted">{t('mTokenHelp')}</p><Button onClick={() => setCreating(true)}>{t('mTokenCreate')}</Button></div>
      {revoking && <Confirm danger title={t('mRevoke')} text={t('mRevokeAsk', { name: revoking.label })} action={t('mRevoke')} onClose={() => setRevoking(null)} onConfirm={async () => { await api('DELETE', `/mcp/connections/${revoking.id}`); await reload() }} />}
      {creating && <NewToken onClose={() => { setCreating(false); void reload() }} />}
    </div>
  )
}

function NewToken({ onClose }: { onClose: () => void }) {
  const t = useT()
  const toast = useToast()
  const [label, setLabel] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const create = async (e: FormEvent) => {
    e.preventDefault()
    if (!label.trim()) return
    setBusy(true)
    try { setToken((await api<{ token: string }>('POST', '/mcp/tokens', { label: label.trim() })).token) } catch (err) { toast(errorText(err), 'error') } finally { setBusy(false) }
  }
  return (
    <Dialog title={t('mToken')} onClose={onClose}>
      {token ? <div className="space-y-4"><CopyValue label={label} value={token} /><p className="text-sm text-warn">{t('mTokenOnce')}</p></div> : (
        <form onSubmit={(e) => void create(e)} className="space-y-4"><Field label={t('mTokenLabel')}>{(p) => <input {...p} autoFocus required maxLength={100} className="field" value={label} onChange={(e) => setLabel(e.target.value)} />}</Field>
          <div className="flex justify-end"><Button type="submit" variant="primary" busy={busy}>{t('mTokenCreate')}</Button></div></form>)}
    </Dialog>
  )
}
