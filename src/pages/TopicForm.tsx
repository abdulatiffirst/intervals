import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { Topic } from '../../shared/types.ts'
import type { TopicCreate, TopicUpdate } from '../../shared/schemas.ts'
import { emptyNote, NotesEditor, type NoteDraft } from '../components/NotesEditor.tsx'
import type { FullDay } from '../components/Reschedule.tsx'
import { TagPicker } from '../components/TagPicker.tsx'
import { Button, Confirm, cx, Empty, Field, Loaded, Page, useToast } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'
import { api, errorText, RequestError } from '../lib/api.ts'
import { fmtDay, fmtWhen, fromInput, toInput } from '../lib/format.ts'
import { submit } from '../lib/outbox.ts'
import { replaceTopic, useCategories, useNow, useRefresh, useSettings, useTopics } from '../lib/queries.ts'

interface Draft { title: string; importance: number; categoryId: string; tags: string[]; notes: NoteDraft[]; description: string; duration: string; next: string; nextTouched: boolean; id: string; version: number | null }

export function TopicForm() {
  const t = useT()
  const { id } = useParams()
  const topics = useTopics()
  const suggestion = useQuery({ queryKey: ['suggestion'], queryFn: () => api<{ nextReviewAt: string }>('GET', '/schedule/suggestion'), enabled: !id, staleTime: 0, gcTime: 0 })
  const title = id ? t('editTopic') : t('newTopic')
  if (!id) {
    if (suggestion.isPending && navigator.onLine) return <Page title={title}><p role="status" className="text-muted">{t('loading')}</p></Page>
    return <Page title={title}><Form topic={null} suggested={suggestion.data?.nextReviewAt ?? new Date().toISOString()} /></Page>
  }
  return <Page title={title}><Loaded query={topics}>{(all) => { const topic = all.find((x) => x.id === id); return topic ? <Form topic={topic} suggested={topic.schedule.nextReviewAt} /> : <Empty>{t('e_not_found')}</Empty> }}</Loaded></Page>
}

function Form({ topic, suggested }: { topic: Topic | null; suggested: string }) {
  const t = useT()
  const toast = useToast()
  const navigate = useNavigate()
  const refresh = useRefresh()
  const now = useNow()
  const settings = useSettings()
  const { timezone } = settings
  const categories = useCategories().data ?? []
  const key = `intervals.draft.${topic?.id ?? 'new'}`

  const initial = useMemo<Draft>(() => ({
    id: crypto.randomUUID(), version: topic?.version ?? null, title: topic?.title ?? '', importance: topic?.importance ?? 3, categoryId: topic?.category?.id ?? '',
    tags: topic?.tags.map((g) => g.name) ?? [], notes: topic?.notes.length ? topic.notes : [emptyNote()], description: topic?.description ?? '',
    duration: String(topic?.reviewDurationMinutes ?? settings.defaultReviewDuration), next: toInput(suggested, timezone), nextTouched: false,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the form starts once; later refreshes must not overwrite typing
  }), [topic?.id])
  const [restored, setRestored] = useState(false)
  const [d, setD] = useState<Draft>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null
      if (saved && saved.version === initial.version) { setTimeout(() => setRestored(true)); return saved.nextTouched ? saved : { ...saved, next: initial.next } }
    } catch { /* an unreadable draft is ignored */ }
    return initial
  })
  const touched = useRef(false)
  const done = useRef(false)
  useEffect(() => { if (touched.current && !done.current) localStorage.setItem(key, JSON.stringify(d)) }, [d, key])
  const put = (patch: Partial<Draft>) => { touched.current = true; setD((x) => ({ ...x, ...patch })) }
  const dropDraft = () => { localStorage.removeItem(key); touched.current = false }

  const [errors, setErrors] = useState<Partial<Record<'title' | 'duration' | 'next', string>>>({})
  const [busy, setBusy] = useState(false)
  const [full, setFull] = useState<FullDay | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)

  const save = async (next?: string) => {
    const minutes = Number(d.duration)
    const nextIso = next ?? fromInput(d.next, timezone)
    const found = {
      ...(d.title.trim() ? {} : { title: t('titleRequired') }),
      ...(Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? {} : { duration: t('durationInvalid') }),
      ...(nextIso ? {} : { next: t('dateInvalid') }),
    }
    setErrors(found)
    if (found.title) titleRef.current?.focus()
    if (Object.keys(found).length > 0) return
    setBusy(true)
    const common = {
      title: d.title.trim(), importance: d.importance, categoryId: d.categoryId || null, tags: d.tags,
      notes: d.notes.map((n) => n.content.trim()).filter(Boolean), description: d.description, reviewDurationMinutes: minutes,
      ...(d.nextTouched || next ? { nextReviewAt: nextIso! } : {}),
    }
    try {
      const saved = topic
        ? await submit<Topic>({ kind: 'update', topicId: topic.id, body: { ...common, expectedVersion: d.version ?? undefined } satisfies TopicUpdate }, common.title)
        : await submit<Topic>({ kind: 'create', body: { ...common, id: d.id } satisfies TopicCreate }, common.title)
      done.current = true
      dropDraft()
      if (saved) { replaceTopic(saved); refresh(); toast(t('topicSaved')); void navigate(`/topics/${saved.id}`, { replace: true }) }
      else { toast(t('topicQueued')); void navigate(topic ? `/topics/${topic.id}` : '/topics', { replace: true }) }
    } catch (e) {
      setBusy(false)
      if (e instanceof RequestError && e.code === 'day_full') setFull(e.details as FullDay)
      else if (e instanceof RequestError && e.code === 'past_date') setErrors({ next: errorText(e) })
      else toast(errorText(e), 'error')
    }
  }
  return (
    <form noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); void save() }} className="max-w-2xl space-y-6">
      {restored && <p role="status" className="flex flex-wrap items-center gap-x-4 rounded-md border border-line bg-panel px-3 py-2 text-sm">{t('draftRestored')}<button type="button" className="min-h-8 font-medium underline underline-offset-4" onClick={() => { dropDraft(); setD(initial); setRestored(false) }}>{t('discardDraft')}</button></p>}
      <Field label={t('title')} error={errors.title}>{(p) => <input {...p} ref={titleRef} autoFocus={!topic} className="field" maxLength={300} value={d.title} onChange={(e) => put({ title: e.target.value })} />}</Field>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">{t('importance')}</legend>
        <div className="inline-flex gap-1.5">{[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={cx('grid size-11 cursor-pointer place-items-center rounded-md border has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-now', d.importance === n ? 'border-solid bg-solid font-semibold text-on-solid' : 'border-line-strong/60 text-muted hover:bg-raised')}>
            <input type="radio" name="importance" className="sr-only" checked={d.importance === n} onChange={() => put({ importance: n })} />{n}</label>
        ))}</div>
        <p className="mt-1.5 text-sm text-muted">{t('importanceHelp')}</p>
      </fieldset>
      <Field label={t('category')}>{(p) => <select {...p} className="field" value={d.categoryId} onChange={(e) => put({ categoryId: e.target.value })}><option value="">{t('uncategorised')}</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
      <Field label={t('tags')}>{(p) => <TagPicker inputProps={p} value={d.tags} onChange={(tags) => put({ tags })} />}</Field>
      <fieldset><legend className="mb-1.5 text-sm font-medium">{t('notes')}</legend><NotesEditor notes={d.notes} onChange={(notes) => put({ notes })} /></fieldset>
      <Field label={t('description')} note={t('optional')}>{(p) => <textarea {...p} rows={4} maxLength={20000} className="field resize-y" value={d.description} onChange={(e) => put({ description: e.target.value })} />}</Field>
      <Field label={t('duration')} error={errors.duration}>{(p) => <input {...p} type="number" inputMode="numeric" min={1} max={1440} step={1} className="field tnum !w-32" value={d.duration} onChange={(e) => put({ duration: e.target.value })} />}</Field>
      <div>
        <Field label={t('nextReview')} error={errors.next} help={topic ? t('nextHelpEdit') : t('nextHelpNew')}>{(p) => <input {...p} type="datetime-local" disabled={Boolean(topic?.archivedAt)} className="field tnum sm:!w-64" value={d.next} onChange={(e) => put({ next: e.target.value, nextTouched: true })} />}</Field>
        {d.nextTouched && <Button variant="quiet" className="-ml-3 mt-1" onClick={() => put({ next: toInput(suggested, timezone), nextTouched: false })}>{t('resetDate')}</Button>}
      </div>
      <div className="flex gap-2 border-t border-line pt-5"><Button type="submit" variant="primary" busy={busy}>{busy ? t('saving') : t('save')}</Button><Button variant="quiet" onClick={() => { done.current = true; dropDraft(); void navigate(-1) }}>{t('cancel')}</Button></div>
      {full && <Confirm title={t('dayFull')} text={t('dayFullText', { day: fmtDay(full.day), max: full.max, next: fmtWhen(full.suggestion, timezone, now) })} action={t('useNext', { next: fmtWhen(full.suggestion, timezone, now) })}
        onClose={() => setFull(null)} onConfirm={() => { put({ next: toInput(full.suggestion, timezone), nextTouched: true }); return save(full.suggestion) }} />}
    </form>
  )
}
