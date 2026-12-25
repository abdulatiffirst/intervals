import { Plus, Search } from 'lucide-react'
import { useMemo } from 'react'
import { useSearchParams } from 'react-router'
import type { Topic } from '../../shared/types.ts'
import { byNextReview, topicStatus } from '../../shared/status.ts'
import { TopicRow } from '../components/topic.tsx'
import { Button, Empty, LinkButton, Loaded, Page, Panel } from '../components/ui.tsx'
import { getLanguage, useT, type Key } from '../i18n/index.ts'
import { useOutbox } from '../lib/outbox.ts'
import { useCategories, useNow, useSettings, useTags, useTopics } from '../lib/queries.ts'

const STATUSES = { active: 'active', today: 'st_today', overdue: 'st_overdue', upcoming: 'st_upcoming', archived: 'st_archived', all: 'all' } as const
const SORTS = { next: 'sort_next', title: 'sort_title', importance: 'sort_importance', created: 'sort_created' } as const

export function Topics() {
  const t = useT()
  const topics = useTopics()
  const categories = useCategories()
  const tags = useTags()
  const now = useNow()
  const { timezone } = useSettings()
  const waiting = useOutbox().filter((o) => o.kind === 'create')
  const [params, setParams] = useSearchParams()
  const get = (k: string, fallback = '') => params.get(k) ?? fallback
  const put = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p }, { replace: true })
  const [q, category, tag, status, sort] = [get('q'), get('category'), get('tag'), get('status', 'active'), get('sort', 'next')]

  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const list = (topics.data ?? []).filter((x: Topic) => {
      const s = topicStatus(x, now, timezone)
      if (status === 'active' ? s === 'archived' : status !== 'all' && s !== status) return false
      if (category === 'none' ? x.category : category && x.category?.id !== category) return false
      if (tag && !x.tags.some((g) => g.id === tag)) return false
      const text = `${x.title}\n${x.description}\n${x.notes.map((n) => n.content).join('\n')}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
    const by: Record<string, (a: Topic, b: Topic) => number> = {
      next: byNextReview,
      title: (a, b) => a.title.localeCompare(b.title, getLanguage()),
      importance: (a, b) => b.importance - a.importance || a.title.localeCompare(b.title, getLanguage()),
      created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    }
    return list.sort(by[sort] ?? by.next)
  }, [topics.data, q, category, tag, status, sort, now, timezone])

  const select = (key: string, label: Key, value: string, options: { value: string; label: string }[]) => (
    <label className="min-w-0"><span className="mb-1 block text-xs text-muted">{t(label)}</span>
      <select className="field" value={value} onChange={(e) => put(key, e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
  )
  const add = <LinkButton variant="primary" to="/topics/new"><Plus aria-hidden />{t('addTopic')}</LinkButton>
  return (
    <Page title={t('topics')} actions={add}>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))]">
        <label className="relative col-span-2 self-end md:col-span-1"><span className="sr-only">{t('search')}</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <input type="search" className="field pl-9" placeholder={t('search')} value={q} onChange={(e) => put('q', e.target.value)} /></label>
        {select('category', 'filterCategory', category, [{ value: '', label: t('all') }, ...(categories.data ?? []).map((c) => ({ value: c.id, label: c.name })), { value: 'none', label: t('uncategorised') }])}
        {select('tag', 'filterTag', tag, [{ value: '', label: t('all') }, ...(tags.data ?? []).map((g) => ({ value: g.id, label: g.name }))])}
        {select('status', 'filterStatus', status, Object.entries(STATUSES).map(([value, k]) => ({ value, label: t(k) })))}
        {select('sort', 'sort', sort, Object.entries(SORTS).map(([value, k]) => ({ value, label: t(k) })))}
      </div>
      {waiting.length > 0 && <Panel className="mb-4"><ul>{waiting.map((o) => <li key={o.id} className="flex flex-wrap justify-between gap-x-3 border-b border-line px-4 py-3 last:border-0"><span className="font-medium">{o.title}</span><span className="text-sm text-muted">{o.error ?? t('waiting')}</span></li>)}</ul></Panel>}
      <Panel>
        <Loaded query={topics}>{(all) => found.length > 0 ? <ul>{found.map((x) => <TopicRow key={x.id} topic={x} />)}</ul>
          : all.length === 0 ? <Empty action={add}><p>{t('firstTopicText')}</p></Empty>
            : <Empty action={<Button onClick={() => setParams({}, { replace: true })}>{t('clearFilters')}</Button>}>{t('noMatch')}</Empty>}</Loaded>
      </Panel>
      {found.length > 0 && <p className="tnum mt-3 text-sm text-faint">{t('topicsN', { n: found.length })}</p>}
    </Page>
  )
}
