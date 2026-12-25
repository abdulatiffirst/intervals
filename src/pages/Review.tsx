import { useQuery } from '@tanstack/react-query'
import { CircleCheck, CloudOff, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { ReviewResult, Topic } from '../../shared/types.ts'
import { GRADES, type Grade } from '../../shared/fsrs.ts'
import { daysBetween, localDay } from '../../shared/time.ts'
import { CalendarState, Dot, ForgettingCurve, Importance, TopicRow } from '../components/topic.tsx'
import { Empty, IconButton, LinkButton, Loaded, Page, Panel, useToast } from '../components/ui.tsx'
import { useT, type Key } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'
import { fmtDays, fmtWhen } from '../lib/format.ts'
import { submit, useOutbox } from '../lib/outbox.ts'
import { replaceTopic, useNow, useQueue, useRefresh, useSettings, useTopics } from '../lib/queries.ts'
import { Material } from './TopicDetails.tsx'

export function ReviewQueue() {
  const t = useT()
  const topics = useTopics()
  const queue = useQueue()
  const { timezone } = useSettings()
  const now = useNow()
  const next = topics.data?.find((x) => !x.archivedAt && localDay(new Date(x.schedule.nextReviewAt), timezone) > localDay(now, timezone))
  return (
    <Page title={t('review')} actions={queue[0] && <LinkButton variant="primary" to={`/review/${queue[0].id}`}>{t('startNext')}</LinkButton>}>
      <Loaded query={topics}>{() => queue.length > 0 ? <>
        <p className="mb-3 text-muted">{t('queueText', { n: queue.length })}</p>
        <Panel><ul>{queue.map((x) => <TopicRow key={x.id} topic={x} action={<LinkButton to={`/review/${x.id}`} aria-label={`${t('startReview')}: ${x.title}`}>{t('start')}</LinkButton>} />)}</ul></Panel></>
        : <Panel><Empty>{`${t('queueEmpty')} ${next ? t('nextIs', { title: next.title, when: fmtWhen(next.schedule.nextReviewAt, timezone, now) }) : ''}`}</Empty></Panel>}</Loaded>
    </Page>
  )
}

export function ReviewSession() {
  const { id } = useParams()
  const t = useT()
  const topics = useTopics()
  return <Loaded query={topics}>{(all) => { const topic = all.find((x) => x.id === id); return topic ? <Session key={topic.id} topic={topic} current={!topics.isFetching} /> : <Page title={t('e_not_found')}><LinkButton to="/review">{t('review')}</LinkButton></Page> }}</Loaded>
}

/** Seconds spent with the page in view. */
function useStopwatch(running: boolean): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!running) return
    let last = Date.now()
    let total = 0
    const id = setInterval(() => {
      const now = Date.now()
      // A gap means the device slept; that was not reviewing.
      if (document.visibilityState === 'visible' && now - last < 5_000) { total += now - last; setSeconds(Math.floor(total / 1000)) }
      last = now
    }, 1000)
    return () => clearInterval(id)
  }, [running])
  return seconds
}

function Session({ topic: live, current }: { topic: Topic; current: boolean }) {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const refresh = useRefresh()
  const operationId = useRef(crypto.randomUUID()) // one id per session: pressing twice or retrying cannot count twice
  const sending = useRef(false)
  const [busy, setBusy] = useState<Grade | null>(null)
  // What you started with, even if the list refreshes meanwhile: the server then notices a review made elsewhere.
  // Only a copy stored on this device is replaced, once, by the server's answer.
  const [topic, setTopic] = useState(live)
  const [fixed, setFixed] = useState(current)
  if (!fixed && current) { setFixed(true); if (busy === null) setTopic(live) }
  const [done, setDone] = useState<{ result: ReviewResult | null } | null>(null)
  const waiting = useOutbox().some((o) => o.kind === 'review' && o.body.topicId === topic.id)
  const preview = useQuery({ queryKey: ['preview', topic.id, topic.memory.reps], queryFn: () => api<Record<Grade, number>>('GET', `/topics/${topic.id}/preview`), gcTime: 0, enabled: !done && !topic.archivedAt })
  const seconds = useStopwatch(!done)
  const blocked = waiting || Boolean(topic.archivedAt)

  const grade = useCallback(async (g: Grade) => {
    if (sending.current || blocked) return
    sending.current = true
    setBusy(g)
    try {
      const result = await submit<ReviewResult>({ kind: 'review', body: { operationId: operationId.current, topicId: topic.id, grade: g, reviewedAt: new Date().toISOString(), timeSpentSeconds: Math.min(seconds, 86_400), expectedReps: topic.memory.reps } }, topic.title)
      if (result) { replaceTopic(result.topic); refresh() }
      setDone({ result })
      scrollTo({ top: 0 })
    } catch (e) {
      toast(errorText(e), 'error')
      operationId.current = crypto.randomUUID()
      sending.current = false
      setBusy(null)
      refresh()
    }
  }, [blocked, refresh, seconds, toast, topic])

  useEffect(() => {
    if (done) return
    const key = (e: KeyboardEvent) => { if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !document.querySelector('dialog[open]') && ['1', '2', '3', '4'].includes(e.key)) void grade(Number(e.key) as Grade) }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [done, grade])

  if (done) return <Done topic={live} result={done.result} />
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return (
    <div className="mx-auto max-w-2xl pb-44 pt-3 md:pb-10 md:pt-8">
      <div className="mb-3 flex items-center justify-between text-sm text-muted"><span className="tnum">{t('timer')} {clock} / {t('minutes', { n: topic.reviewDurationMinutes })}</span><IconButton label={t('close')} onClick={() => void navigate(-1)}><X /></IconButton></div>
      <h1 className="text-[1.75rem] leading-tight [overflow-wrap:anywhere]">{topic.title}</h1>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-muted"><span className="inline-flex items-center gap-2"><Dot color={topic.category?.color} />{topic.category?.name ?? t('uncategorised')}</span><span className="inline-flex items-center gap-2">{t('importance')} {topic.importance}/5 <Importance value={topic.importance} /></span></div>
      <p className="mb-5 mt-6 text-balance text-lg leading-snug">{t('recallFirst')}</p>
      <Panel><Material topic={topic} /></Panel>
      <section aria-label={t('howWell')} className="safe-x fixed inset-x-0 bottom-0 z-20 border-t border-line bg-panel pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 md:static md:mt-6 md:border-0 md:bg-transparent md:p-0">
        <h2 className="mb-2.5 text-[15px]">{topic.archivedAt ? t('archivedNote') : waiting ? t('alreadyQueued') : t('howWell')}</h2>
        <div className="grid grid-cols-4 gap-2">
          {GRADES.map((g) => (
            <button key={g} type="button" disabled={busy !== null || blocked} aria-busy={busy === g} onClick={() => void grade(g)} aria-keyshortcuts={String(g)}
              className="flex min-h-[86px] flex-col items-center justify-center gap-0.5 overflow-hidden rounded-md border border-line-strong/60 border-t-4 bg-panel px-1 py-2 hover:bg-raised disabled:opacity-50"
              style={{ borderTopColor: `var(--c-${['again', 'hard', 'good', 'easy'][g - 1]})` }}>
              <span className="font-semibold">{t(`grade${g}` as Key)}</span><span className="text-center text-xs leading-tight text-muted">{t(`gradeHelp${g}` as Key)}</span>
              <span className="tnum min-h-[18px] text-xs text-muted">{preview.data ? t('days', { n: preview.data[g] }) : ''}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

function Done({ topic, result }: { topic: Topic; result: ReviewResult | null }) {
  const t = useT()
  const now = useNow()
  const { timezone } = useSettings()
  const queue = useQueue().filter((x) => x.id !== topic.id)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  const days = result && daysBetween(localDay(new Date(result.review.reviewedAt), timezone), localDay(new Date(topic.schedule.nextReviewAt), timezone))
  return (
    <div className="mx-auto max-w-2xl pb-10 pt-8">
      <p className="mb-2 flex items-center gap-2 text-muted">{result ? <CircleCheck className="size-5 text-ok" aria-hidden /> : <CloudOff className="size-5 text-warn" aria-hidden />}{topic.title}</p>
      <h1 ref={heading} tabIndex={-1} className="text-2xl outline-none">{result ? t('reviewDone') : t('reviewQueued')}</h1>
      {result ? (
        <Panel className="mt-6"><div className="space-y-5 p-4">
          <div><p className="text-sm text-muted">{t('nextReviewOn')}</p><p className="tnum text-xl font-semibold">{fmtWhen(topic.schedule.nextReviewAt, timezone, now)}</p>
            <p className="text-muted">{t('inDays', { n: days! })}. {t('stabilityChange')} {result.review.stabilityBefore > 0 && `${fmtDays(result.review.stabilityBefore)} → `}{fmtDays(result.review.stabilityAfter)}.</p></div>
          {result.duplicate && <p className="text-sm text-muted">{t('duplicateReview')}</p>}
          {topic.calendar.status === 'pending' ? <p className="text-sm text-muted">{t('calUpdating')}</p> : <CalendarState topic={topic} text />}
          <ForgettingCurve topic={topic} />
        </div></Panel>
      ) : <p className="mt-3 max-w-prose text-muted">{t('reviewQueuedText')}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-2">
        {queue[0] ? <LinkButton variant="primary" replace to={`/review/${queue[0].id}`} className="max-w-full"><span className="truncate">{t('nextTopic', { title: queue[0].title })}</span></LinkButton> : <LinkButton variant="primary" to="/">{t('dashboard')}</LinkButton>}
        <LinkButton to={`/topics/${topic.id}`}>{t('openTopic')}</LinkButton>
        <span className="text-sm text-muted">{queue.length > 0 ? t('leftToday', { n: queue.length }) : t('allDone')}</span>
      </div>
    </div>
  )
}
