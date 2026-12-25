/** Small pieces that show a topic: category dot, importance, recall, calendar state, forgetting curve. */
import { CalendarCheck2, CalendarClock, CalendarX2 } from 'lucide-react'
import { useRef } from 'react'
import { Link } from 'react-router'
import type { Topic } from '../../shared/types.ts'
import { retrievability } from '../../shared/fsrs.ts'
import { topicStatus } from '../../shared/status.ts'
import { localDay } from '../../shared/time.ts'
import { useT } from '../i18n/index.ts'
import { fmtDay, fmtPercent, fmtWhen } from '../lib/format.ts'
import { useNow, useSettings } from '../lib/queries.ts'
import { useWidth } from './charts.tsx'
import { cx } from './ui.tsx'

export const Dot = ({ color }: { color: string | undefined }) => <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full border border-line-strong" style={color ? { background: color, borderColor: color } : undefined} />

export function Importance({ value }: { value: number }) {
  const t = useT()
  return (
    <span role="img" aria-label={`${t('importance')}: ${value}/5`} title={`${t('importance')}: ${value}/5`} className="inline-flex items-end gap-[3px]">
      {[1, 2, 3, 4, 5].map((i) => <span key={i} className={cx('w-[3px] rounded-[1px]', i <= value ? 'bg-muted' : 'bg-line')} style={{ height: 4 + i * 2 }} />)}
    </span>
  )
}

export function RecallMeter({ topic }: { topic: Topic }) {
  const t = useT()
  const r = retrievability(topic.memory, useNow())
  if (r === null) return <span className="text-sm text-faint">{t('notReviewed')}</span>
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <span aria-hidden className="h-1 w-14 overflow-hidden rounded-full bg-line"><span className="block h-full rounded-full bg-muted" style={{ width: `${r * 100}%` }} /></span>
      <span className="tnum">{t('recall', { n: Math.round(r * 100) })}</span>
    </span>
  )
}

export function CalendarState({ topic, text }: { topic: Topic; text?: boolean }) {
  const t = useT()
  const { status, error } = topic.calendar
  if (status === 'off') return null
  const [Icon, label, tone] = status === 'synced' ? [CalendarCheck2, t('cal_synced'), 'text-ok'] as const
    : status === 'pending' ? [CalendarClock, t('cal_pending'), 'text-muted'] as const : [CalendarX2, t('cal_error'), 'text-danger'] as const
  return <span title={error ? `${label}: ${error}` : label} className={cx('inline-flex items-center gap-1.5 text-sm', tone)}><Icon className="size-4" aria-label={text ? undefined : label} aria-hidden={text} />{text && label}</span>
}

export function TopicRow({ topic, action }: { topic: Topic; action?: React.ReactNode }) {
  const t = useT()
  const now = useNow()
  const { timezone } = useSettings()
  const status = topicStatus(topic, now, timezone)
  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5"><Dot color={topic.category?.color} />
          <Link to={`/topics/${topic.id}`} className="min-w-0 truncate font-medium hover:underline">{topic.title}</Link><Importance value={topic.importance} /></div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-0.5 pl-5 text-sm text-muted">
          <span className={cx('tnum', status === 'overdue' && 'font-medium text-warn')}>{status === 'archived' ? t('st_archived') : `${status === 'overdue' ? `${t('overdue')}: ` : ''}${fmtWhen(topic.schedule.nextReviewAt, timezone, now)}`}</span>
          <span className="tnum">{t('minutes', { n: topic.reviewDurationMinutes })}</span>
          {topic.category && <span>{topic.category.name}</span>}
          {topic.tags.slice(0, 4).map((g) => <span key={g.id} className="text-faint">#{g.name}</span>)}
          <CalendarState topic={topic} />
        </div>
      </div>
      {action ?? <div className="hidden shrink-0 sm:block"><RecallMeter topic={topic} /></div>}
    </li>
  )
}

/** The FSRS-7 forgetting curve of one topic: from its last review to its next, and a little beyond. */
export function ForgettingCurve({ topic }: { topic: Topic }) {
  const t = useT()
  const now = useNow()
  const { timezone, desiredRetention } = useSettings()
  const figure = useRef<HTMLElement>(null)
  const W = Math.max(240, Math.round(useWidth(figure, 380)))
  const m = topic.memory
  if (!m.lastReviewAt) return <p ref={figure as React.RefObject<HTMLParagraphElement>} className="text-sm text-muted">{t('memoryNew')}</p>
  const start = Date.parse(m.lastReviewAt)
  const next = Date.parse(topic.schedule.nextReviewAt)
  const end = Math.max(next, now.getTime()) + Math.max((next - start) * 0.15, 86_400_000 / 2)
  const H = 170, L = 40, R = 8, T = 14, B = 26
  const values = Array.from({ length: 121 }, (_, i) => { const at = start + ((end - start) * i) / 120; return [at, retrievability(m, new Date(at))!] as const })
  const low = Math.max(0, Math.floor((Math.min(...values.map((v) => v[1]), desiredRetention) - 0.04) * 10) / 10)
  const x = (at: number) => L + ((at - start) / (end - start)) * (W - L - R)
  const y = (r: number) => T + ((1 - r) / (1 - low)) * (H - T - B)
  const r = retrievability(m, now)!
  const ticks = [1, (1 + low) / 2, low]
  const nx = x(now.getTime())
  return (
    <figure ref={figure}>
      <figcaption className="mb-2 text-sm text-muted">{t('curve')}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={t('curveLabel', { now: Math.round(r * 100) })}>
        {ticks.map((k) => <g key={k}><line x1={L} x2={W - R} y1={y(k)} y2={y(k)} stroke="var(--c-line)" /><text x={L - 6} y={y(k) + 4} textAnchor="end" fontSize="12" fill="var(--c-faint)">{fmtPercent(k)}</text></g>)}
        <line x1={L} x2={W - R} y1={y(desiredRetention)} y2={y(desiredRetention)} stroke="var(--c-muted)" strokeWidth="1.5" strokeDasharray="6 4" />
        <text x={L + 6} y={y(desiredRetention) + 15} fontSize="12" fill="var(--c-muted)">{t('s_retention')} {fmtPercent(desiredRetention)}</text>
        <path d={values.map(([a, v], i) => `${i ? 'L' : 'M'}${x(a).toFixed(1)} ${y(v).toFixed(1)}`).join('')} fill="none" stroke="var(--c-now)" strokeWidth="2" strokeLinejoin="round" />
        <circle cx={nx} cy={y(r)} r="5" fill="var(--c-now)" stroke="var(--c-panel)" strokeWidth="2" />
        <text x={nx > W - 90 ? nx - 9 : nx + 9} y={y(r) - 8} textAnchor={nx > W - 90 ? 'end' : 'start'} fontSize="13" fontWeight="600" fill="var(--c-ink)">{fmtPercent(r)}</text>
        <text x={L} y={H - 6} fontSize="12" fill="var(--c-faint)">{fmtDay(localDay(new Date(start), timezone), { day: 'numeric', month: 'short' })}</text>
        <text x={W - R} y={H - 6} textAnchor="end" fontSize="12" fill="var(--c-faint)">{fmtDay(localDay(new Date(end), timezone), { day: 'numeric', month: 'short' })}</text>
      </svg>
    </figure>
  )
}
