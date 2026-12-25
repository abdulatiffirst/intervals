import { CalendarDays, Library, Play, Plus } from 'lucide-react'
import { Link } from 'react-router'
import type { Topic } from '../../shared/types.ts'
import { retrievability } from '../../shared/fsrs.ts'
import { topicStatus } from '../../shared/status.ts'
import { addDays, localDay } from '../../shared/time.ts'
import { Bars } from '../components/charts.tsx'
import { Dot, TopicRow } from '../components/topic.tsx'
import { cx, Empty, LinkButton, Loaded, Page, Panel } from '../components/ui.tsx'
import { useT, type Key } from '../i18n/index.ts'
import { fmtDay, fmtPercent, fmtWhen } from '../lib/format.ts'
import { useNow, useQueue, useReviews, useSettings, useStats, useTopics } from '../lib/queries.ts'

export function Dashboard() {
  const t = useT()
  const topics = useTopics()
  const queue = useQueue()
  const active = (topics.data ?? []).filter((x) => !x.archivedAt)
  return (
    <Page title={t('dashboard')} actions={<>
      {queue[0] && <LinkButton variant="primary" to={`/review/${queue[0].id}`}><Play aria-hidden />{t('startNext')}</LinkButton>}
      <LinkButton variant={queue[0] ? 'secondary' : 'primary'} to="/topics/new"><Plus aria-hidden />{t('addTopic')}</LinkButton>
      <LinkButton to="/calendar"><CalendarDays aria-hidden />{t('openCalendar')}</LinkButton>
      <LinkButton to="/topics"><Library aria-hidden />{t('openTopics')}</LinkButton>
    </>}>
      <Loaded query={topics}>{(all) => all.length === 0
        ? <Panel><Empty action={<LinkButton variant="primary" to="/topics/new"><Plus aria-hidden />{t('addTopic')}</LinkButton>}><div><p className="font-medium text-ink">{t('firstTopic')}</p><p className="mt-1 max-w-prose">{t('firstTopicText')}</p></div></Empty></Panel>
        : <Overview active={active} queue={queue} />}</Loaded>
    </Page>
  )
}

function Overview({ active, queue }: { active: Topic[]; queue: Topic[] }) {
  const t = useT()
  const now = useNow()
  const { timezone } = useSettings()
  const reviews = useReviews()
  const stats = useStats('30')
  const status = (x: Topic) => topicStatus(x, now, timezone)
  const count = (s: string) => active.filter((x) => status(x) === s).length
  const upcoming = active.filter((x) => status(x) === 'upcoming')
  const recall = active.flatMap((x) => retrievability(x.memory, now) ?? [])
  const estimated = recall.length ? recall.reduce((a, b) => a + b, 0) / recall.length : null
  const today = localDay(now, timezone)
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13))
  const perDay = new Map<string, number>()
  for (const r of reviews.data ?? []) { const d = localDay(new Date(r.reviewedAt), timezone); perDay.set(d, (perDay.get(d) ?? 0) + 1) }
  const memory: [Key, number][] = [
    ['mem_new', active.filter((x) => x.memory.reps === 0).length],
    ['mem_young', active.filter((x) => x.memory.reps > 0 && x.memory.scheduledDays < 21).length],
    ['mem_mature', active.filter((x) => x.memory.reps > 0 && x.memory.scheduledDays >= 21).length],
  ]
  const counts: [Key, number, string][] = [['overdue', count('overdue'), '/topics?status=overdue'], ['dueToday', count('today'), '/topics?status=today'], ['upcoming', upcoming.length, '/topics?status=upcoming'], ['totalTopics', active.length, '/topics']]
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line min-[350px]:grid-cols-4">
        {counts.map(([label, n, to]) => (
          <Link key={label} to={to} className="flex min-w-0 flex-col-reverse justify-end bg-panel px-2 py-3 hover:bg-raised sm:px-4">
            <dt className="text-[11px] leading-tight text-muted sm:text-sm">{t(label)}</dt><dd className={cx('tnum text-2xl font-semibold', label === 'overdue' && n > 0 && 'text-warn')}>{n}</dd>
          </Link>
        ))}
      </dl>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <Panel title={t('attention')} actions={queue.length > 8 ? <Link className="text-sm underline underline-offset-4" to="/review">{t('all')}</Link> : undefined}>
            {queue.length > 0
              ? <ul>{queue.slice(0, 8).map((x) => <TopicRow key={x.id} topic={x} action={<LinkButton to={`/review/${x.id}`} aria-label={`${t('startReview')}: ${x.title}`}>{t('start')}</LinkButton>} />)}</ul>
              : <Empty>{`${t('nothingDue')} ${upcoming[0] ? t('nextIs', { title: upcoming[0].title, when: fmtWhen(upcoming[0].schedule.nextReviewAt, timezone, now) }) : ''}`}</Empty>}
          </Panel>
          <Panel title={t('upcomingReviews')}>
            {upcoming.length > 0 ? <ul>{upcoming.slice(0, 5).map((x) => <TopicRow key={x.id} topic={x} />)}</ul> : <Empty>{t('noUpcoming')}</Empty>}
          </Panel>
        </div>
        <div className="space-y-5">
          <Panel title={t('progress')}>
            <div className="space-y-5 p-4">
              <Figure label={t('estRetention')} value={estimated} help={t('estHelp')} />
              <Figure label={t('obsRetention')} value={stats.data?.observedRetention ?? null} help={t('obsHelp')} />
              <div>
                <h3 className="mb-2 text-sm font-normal text-muted">{t('learning')}</h3>
                <ul className="space-y-1 text-sm">{memory.map(([k, n]) => <li key={k} className="flex justify-between"><span>{t(k)}</span><span className="tnum font-medium">{n}</span></li>)}</ul>
              </div>
              <Bars title={t('last14')} height={90} data={days.map((d) => ({ key: d, label: fmtDay(d), short: fmtDay(d, { day: 'numeric' }), value: perDay.get(d) ?? 0 }))} />
            </div>
          </Panel>
          <Panel title={t('recentReviews')}>
            <Loaded query={reviews}>{(list) => list.length === 0 ? <Empty>{t('noRecent')}</Empty> : (
              <ul className="divide-y divide-line">{list.slice(0, 6).map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5"><Dot color={`var(--c-${['again', 'hard', 'good', 'easy'][r.grade - 1]})`} />
                  <Link to={`/topics/${r.topicId}`} className="min-w-0 flex-1 truncate hover:underline">{r.topicTitle}</Link>
                  <span className="shrink-0 text-right text-sm text-muted">{t(`grade${r.grade}` as Key)}, {fmtWhen(r.reviewedAt, timezone, now, false)}</span></li>
              ))}</ul>)}</Loaded>
          </Panel>
        </div>
      </div>
    </div>
  )
}
const Figure = ({ label, value, help }: { label: string; value: number | null; help: string }) => (
  <div><p className="text-sm text-muted">{label}</p><p className="tnum text-2xl font-semibold">{value === null ? '–' : fmtPercent(value)}</p><p className="mt-0.5 text-sm text-faint">{help}</p></div>
)
