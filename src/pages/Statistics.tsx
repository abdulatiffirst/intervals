import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Stats } from '../../shared/types.ts'
import type { StatsRange } from '../../shared/schemas.ts'
import { GRADES } from '../../shared/fsrs.ts'
import { addDays, localDay } from '../../shared/time.ts'
import { Bars, GradeBars, type Bar } from '../components/charts.tsx'
import { Dot } from '../components/topic.tsx'
import { Button, Empty, Loaded, Page, Panel, Segmented } from '../components/ui.tsx'
import { useT, type Key } from '../i18n/index.ts'
import { fmtDay, fmtDays, fmtDuration, fmtNumber, fmtPercent, fmtWhen, startOfWeek } from '../lib/format.ts'
import { useNow, useReviews, useSettings, useStats } from '../lib/queries.ts'

const COLORS = ['var(--c-again)', 'var(--c-hard)', 'var(--c-good)', 'var(--c-easy)']

export default function Statistics() {
  const t = useT()
  const [params, setParams] = useSearchParams()
  const range = (['7', '30', '90', 'all'] as const).find((r) => r === params.get('range')) ?? '30'
  return (
    <Page title={t('statistics')} actions={
      <Segmented<StatsRange> label={t('statistics')} value={range} onChange={(r) => setParams({ range: r }, { replace: true })}
        options={[{ value: '7', label: t('range7') }, { value: '30', label: t('range30') }, { value: '90', label: t('range90') }, { value: 'all', label: t('rangeAll') }]} />}>
      <Loaded query={useStats(range)}>{(s) => s.topics.length === 0 ? <Panel><Empty>{t('noStats')}</Empty></Panel> : <Content stats={s} />}</Loaded>
    </Page>
  )
}

function Content({ stats }: { stats: Stats }) {
  const t = useT()
  const weekly = stats.activity.length > 90
  const bars = useMemo<Bar[]>(() => {
    if (!weekly) return stats.activity.map((a) => ({ key: a.day, label: fmtDay(a.day), short: fmtDay(a.day, stats.activity.length <= 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }), value: a.count }))
    const weeks = new Map<string, number>()
    for (const a of stats.activity) { const w = startOfWeek(a.day); weeks.set(w, (weeks.get(w) ?? 0) + a.count) }
    return [...weeks].map(([w, value]) => ({ key: w, label: t('weekOf', { day: fmtDay(w, { day: 'numeric', month: 'short' }) }), short: fmtDay(w, { day: 'numeric', month: 'short' }), value }))
  }, [stats.activity, t, weekly])
  const title = weekly ? t('activityWeek') : t('activity')
  const tiles: [string, string, string][] = [
    [t('completed'), fmtNumber(stats.completedReviews), ''],
    [t('timeSpent'), stats.timedReviews > 0 ? fmtDuration(stats.timeSpentSeconds) : '–', t('timeHelp', { n: t('reviewsN', { n: stats.timedReviews }) })],
    [t('observed'), stats.observedRetention === null ? '–' : fmtPercent(stats.observedRetention), stats.observedRetention === null ? t('observedNone') : t('observedHelp', { n: fmtNumber(stats.observedReviews) })],
    [t('estimated'), stats.estimatedRetention === null ? '–' : fmtPercent(stats.estimatedRetention), stats.estimatedRetention === null ? t('estimatedNone') : t('estimatedHelp', { n: t('topicsN', { n: stats.estimatedTopics }) })],
  ]
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">
        {tiles.map(([label, value, help]) => <div key={label} className="bg-panel px-4 py-3.5"><dt className="text-sm text-muted">{label}</dt><dd className="tnum mt-0.5 text-2xl font-semibold">{value}</dd>{help && <p className="mt-1 text-sm text-faint">{help}</p>}</div>)}
      </dl>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel><div className="p-4"><Bars title={title} data={bars} />
          <details className="mt-3 text-sm"><summary className="inline-block min-h-8 text-muted underline underline-offset-4">{t('showTable')}</summary>
            <div className="mt-2 max-h-64 overflow-y-auto"><table className="tnum w-full"><thead><tr className="text-left text-muted"><th className="py-1 font-normal">{t('date')}</th><th className="py-1 text-right font-normal">{t('col_reviews')}</th></tr></thead>
              <tbody>{bars.map((b) => <tr key={b.key} className="border-t border-line"><td className="py-1">{b.label}</td><td className="py-1 text-right">{b.value}</td></tr>)}</tbody></table></div></details></div></Panel>
        <Panel title={t('distribution')}><div className="p-4"><GradeBars data={GRADES.map((g) => ({ label: t(`grade${g}` as Key), value: stats.grades[g], color: COLORS[g - 1]! }))} /></div></Panel>
      </div>
      <Performance stats={stats} />
      <History stats={stats} />
    </div>
  )
}

type Column = 'title' | 'reviews' | 'successRate' | 'retrievability' | 'stability' | 'difficulty'
function Performance({ stats }: { stats: Stats }) {
  const t = useT()
  const [by, setBy] = useState<{ column: Column; up: boolean }>({ column: 'retrievability', up: true })
  const rows = [...stats.topics].sort((a, b) => {
    const [x, y] = [a[by.column], b[by.column]]
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1 // unknown values stay last
    return (typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)) * (by.up ? 1 : -1)
  })
  const columns: [Column, string][] = [['title', t('col_topic')], ['reviews', t('col_reviews')], ['successRate', t('col_success')], ['retrievability', t('col_recall')], ['stability', t('stability')], ['difficulty', t('difficulty')]]
  return (
    <Panel title={t('topicPerformance')}>
      <div className="overflow-x-auto"><table className="tnum w-full min-w-[42rem] text-sm">
        <thead><tr>{columns.map(([c, label]) => <th key={c} aria-sort={by.column === c ? (by.up ? 'ascending' : 'descending') : undefined} className={c === 'title' ? 'text-left' : 'text-right'}>
          <button type="button" className="min-h-10 px-4 font-normal text-muted hover:text-ink" onClick={() => setBy({ column: c, up: by.column === c ? !by.up : c === 'title' || c === 'retrievability' })}>{label}{by.column === c && <span aria-hidden> {by.up ? '↑' : '↓'}</span>}</button></th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} className="border-t border-line text-right">
            <td className="max-w-64 truncate px-4 py-2.5 text-left"><Link to={`/topics/${r.id}`} className="font-medium hover:underline">{r.title}</Link>{r.archived && <span className="text-faint"> ({t('st_archived')})</span>}</td>
            <td className="px-4">{r.reviews}</td><td className="px-4">{r.successRate === null ? '–' : fmtPercent(r.successRate)}</td><td className="px-4">{r.retrievability === null ? '–' : fmtPercent(r.retrievability)}</td>
            <td className="px-4">{fmtDays(r.stability)}</td><td className="px-4">{fmtNumber(r.difficulty, 1)}</td>
          </tr>))}</tbody>
      </table></div>
      {stats.averageStability !== null && <p className="tnum border-t border-line px-4 py-3 text-sm text-muted">{t('avgStability')}: {fmtDays(stats.averageStability)}. {t('avgDifficulty')}: {fmtNumber(stats.averageDifficulty!, 1)}.</p>}
    </Panel>
  )
}

function History({ stats }: { stats: Stats }) {
  const t = useT()
  const now = useNow()
  const { timezone } = useSettings()
  const reviews = useReviews()
  const [limit, setLimit] = useState(20)
  const from = stats.range === 'all' ? '' : addDays(localDay(now, timezone), 1 - Number(stats.range))
  return (
    <Panel title={t('history')}>
      <Loaded query={reviews}>{(all) => {
        const list = all.filter((r) => localDay(new Date(r.reviewedAt), timezone) >= from)
        if (list.length === 0) return <Empty>{t('noRecent')}</Empty>
        return <>
          <ul className="divide-y divide-line">{list.slice(0, limit).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 px-4 py-2.5 text-sm"><Dot color={COLORS[r.grade - 1]} /><Link to={`/topics/${r.topicId}`} className="min-w-0 flex-1 truncate font-medium hover:underline">{r.topicTitle}</Link>
              <span className="tnum text-muted">{t(`grade${r.grade}` as Key)}, {fmtWhen(r.reviewedAt, timezone, now)}{r.timeSpentSeconds !== null && `, ${fmtDuration(r.timeSpentSeconds)}`}</span></li>))}</ul>
          {list.length > limit && <div className="border-t border-line p-2"><Button variant="quiet" onClick={() => setLimit(limit + 50)}>{t('showMore')}</Button></div>}
        </>
      }}</Loaded>
    </Panel>
  )
}
