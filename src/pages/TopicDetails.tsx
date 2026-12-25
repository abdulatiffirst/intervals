import { Archive, ArchiveRestore, CalendarClock, Pencil, Play, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { ReviewLog, ScheduleSource, Topic } from '../../shared/types.ts'
import { GRADES, retrievability } from '../../shared/fsrs.ts'
import { RescheduleDialog, useReschedule } from '../components/Reschedule.tsx'
import { CalendarState, Dot, ForgettingCurve, Importance } from '../components/topic.tsx'
import { Button, Confirm, cx, Dialog, Empty, LinkButton, Loaded, Page, Panel, useToast } from '../components/ui.tsx'
import { useT, type Key } from '../i18n/index.ts'
import { api, errorText } from '../lib/api.ts'
import { fmtDays, fmtDuration, fmtNumber, fmtPercent, fmtWhen } from '../lib/format.ts'
import { replaceTopic, useNow, useRefresh, useReviews, useSettings, useTopics } from '../lib/queries.ts'

const REASONS: Partial<Record<ScheduleSource, Key>> = { manual: 'manualDate', mcp: 'manualDate', google: 'movedGoogle', missed: 'movedMissed', capacity: 'movedCapacity', event_deleted: 'movedDeleted' }

export function TopicDetails() {
  const t = useT()
  const { id } = useParams()
  return <Loaded query={useTopics()}>{(all) => { const topic = all.find((x) => x.id === id); return topic ? <Details topic={topic} /> : <Page title={t('e_not_found')}><LinkButton to="/topics">{t('openTopics')}</LinkButton></Page> }}</Loaded>
}

function Details({ topic }: { topic: Topic }) {
  const t = useT()
  const navigate = useNavigate()
  const refresh = useRefresh()
  const now = useNow()
  const { timezone } = useSettings()
  const reviews = useReviews()
  const { move, dialog } = useReschedule()
  const [open, setOpen] = useState<'archive' | 'delete' | 'date' | null>(null)
  const [correcting, setCorrecting] = useState<ReviewLog | null>(null)
  const m = topic.memory
  const recall = retrievability(m, now)
  const archived = Boolean(topic.archivedAt)
  const setArchived = async (value: boolean) => { replaceTopic(await api<Topic>('PUT', `/topics/${topic.id}/archived`, { archived: value })); refresh() }
  const toast = useToast()
  const reason = REASONS[topic.schedule.source]
  const facts: [string, string, string?][] = m.reps === 0 ? [] : [
    [t('recallNow'), fmtPercent(recall!)], [t('slowStability'), fmtDays(m.stability)], [t('fastStability'), fmtDays(m.stabilityFast)], [t('difficulty'), fmtNumber(m.difficulty, 1), t('difficultyHelp')],
    [t('reps'), fmtNumber(m.reps)], [t('lapses'), fmtNumber(m.lapses)], [t('lastReview'), fmtWhen(m.lastReviewAt!, timezone, now)], [t('fsrsDate'), fmtWhen(m.fsrsDueAt, timezone, now)],
  ]
  return (
    <Page title={topic.title} actions={<>
      {!archived && <LinkButton variant="primary" to={`/review/${topic.id}`}><Play aria-hidden />{t('startReview')}</LinkButton>}
      <LinkButton to={`/topics/${topic.id}/edit`}><Pencil aria-hidden />{t('edit')}</LinkButton>
      {archived ? <Button onClick={() => void setArchived(false).catch((e) => toast(errorText(e), 'error'))}><ArchiveRestore aria-hidden />{t('restore')}</Button> : <Button onClick={() => setOpen('archive')}><Archive aria-hidden />{t('archive')}</Button>}
      <Button variant="danger" aria-label={t('deleteTopic')} title={t('deleteTopic')} onClick={() => setOpen('delete')}><Trash2 aria-hidden /></Button>
    </>}>
      <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-muted">
        <span className="inline-flex items-center gap-2"><Dot color={topic.category?.color} />{topic.category?.name ?? t('uncategorised')}</span>
        <span className="inline-flex items-center gap-2">{t('importance')} {topic.importance}/5 <Importance value={topic.importance} /></span>
        <span className="tnum">{t('minutes', { n: topic.reviewDurationMinutes })}</span>
        {topic.tags.map((g) => <span key={g.id}>#{g.name}</span>)}
      </div>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <Panel title={t('notes')}><Material topic={topic} /></Panel>
          <Panel title={t('history')}>
            <Loaded query={reviews}>{(all) => { const own = all.filter((r) => r.topicId === topic.id); return own.length === 0 ? <Empty>{t('noHistory')}</Empty> : (
              <ul className="divide-y divide-line">{own.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                  <Dot color={`var(--c-${['again', 'hard', 'good', 'easy'][r.grade - 1]})`} />
                  <div className="min-w-0 flex-1"><p><span className="font-medium">{t(`grade${r.grade}` as Key)}</span> <span className="text-muted">{fmtWhen(r.reviewedAt, timezone, now)}</span></p>
                    <p className="tnum text-sm text-muted">{t('stability')} {r.stabilityBefore > 0 && `${fmtDays(r.stabilityBefore)} → `}{fmtDays(r.stabilityAfter)}{r.timeSpentSeconds !== null && `, ${fmtDuration(r.timeSpentSeconds)}`}</p></div>
                  <Button variant="quiet" onClick={() => setCorrecting(r)}>{t('correct')}</Button>
                </li>))}</ul>) }}</Loaded>
          </Panel>
        </div>
        <div className="space-y-5">
          <Panel title={t('nextReview')} actions={!archived && <Button variant="quiet" className="-mr-2" onClick={() => setOpen('date')}><CalendarClock aria-hidden />{t('changeDate')}</Button>}>
            <div className="space-y-1.5 p-4">{archived ? <p className="text-muted">{t('archivedNote')}</p> : <>
              <p className="tnum text-xl font-semibold">{fmtWhen(topic.schedule.nextReviewAt, timezone, now)}</p>
              {reason && <p className="text-sm text-muted">{t(reason)}</p>}<CalendarState topic={topic} text /></>}</div>
          </Panel>
          <Panel title={t('memory')}>
            <div className="space-y-5 p-4"><ForgettingCurve topic={topic} />
              {facts.length > 0 && <dl className="grid grid-cols-2 gap-x-4 gap-y-3">{facts.map(([k, v, help]) => <div key={k} title={help}><dt className="text-sm text-muted">{k}</dt><dd className="tnum font-medium">{v}</dd></div>)}</dl>}
              {facts.length > 0 && <p className="text-sm text-faint">{t('tracesHelp')}</p>}
              <p className="text-sm text-faint">{t('algorithm')}: {m.algorithm}</p></div>
          </Panel>
        </div>
      </div>
      {open === 'archive' && <Confirm title={t('archive')} text={t('archiveAsk', { title: topic.title })} action={t('archive')} onConfirm={() => setArchived(true)} onClose={() => setOpen(null)} />}
      {open === 'delete' && <Confirm danger title={t('deleteTopic')} text={t('deleteTopicAsk', { title: topic.title })} action={t('delete')} onClose={() => setOpen(null)}
        onConfirm={async () => { await api('DELETE', `/topics/${topic.id}`); await navigate('/topics', { replace: true }); refresh() }} />}
      {open === 'date' && <RescheduleDialog topic={topic} move={move} onClose={() => setOpen(null)} />}
      {correcting && <Correct log={correcting} onClose={() => setCorrecting(null)} />}
      {dialog}
    </Page>
  )
}

export function Material({ topic }: { topic: Topic }) {
  const t = useT()
  return (
    <div className="space-y-4 p-4">
      {topic.notes.length > 0 ? <ul className="list-disc space-y-2 pl-5 marker:text-faint">{topic.notes.map((n) => <li key={n.id} className="[overflow-wrap:anywhere]">{n.content}</li>)}</ul> : <p className="text-muted">{t('noNotes')}</p>}
      {topic.description && <div className="border-t border-line pt-4"><h3 className="mb-1.5 text-sm text-muted">{t('description')}</h3><p className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">{topic.description}</p></div>}
    </div>
  )
}

function Correct({ log, onClose }: { log: ReviewLog; onClose: () => void }) {
  const t = useT()
  const toast = useToast()
  const refresh = useRefresh()
  const [busy, setBusy] = useState(false)
  const run = async (work: () => Promise<Topic>) => { setBusy(true); try { replaceTopic(await work()); refresh(); onClose() } catch (e) { toast(errorText(e), 'error'); setBusy(false) } }
  return (
    <Dialog title={t('correctTitle')} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">{t('correctText')}</p>
      <div className="grid grid-cols-2 gap-2">{GRADES.map((g) => <Button key={g} disabled={busy} aria-pressed={g === log.grade} className={cx(g === log.grade && '!border-ink')} onClick={() => (g === log.grade ? onClose() : void run(() => api('PATCH', `/reviews/${log.id}`, { grade: g })))}>{t(`grade${g}` as Key)}</Button>)}</div>
      <Button variant="danger" className="mt-4 w-full" disabled={busy} onClick={() => void run(() => api('DELETE', `/reviews/${log.id}`))}>{t('deleteReview')}</Button>
    </Dialog>
  )
}
