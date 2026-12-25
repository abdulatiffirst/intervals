/** Moving a review by hand, from a dialog or by dragging, including the "that day is full" question. */
import { useCallback, useState } from 'react'
import type { Topic } from '../../shared/types.ts'
import { useT } from '../i18n/index.ts'
import { api, errorText, RequestError } from '../lib/api.ts'
import { fmtDay, fmtWhen, fromInput, toInput } from '../lib/format.ts'
import { queryClient, replaceTopic, useNow, useRefresh, useSettings } from '../lib/queries.ts'
import { Button, Confirm, Dialog, Field, useToast } from './ui.tsx'

export interface FullDay { day: string; max: number; suggestion: string }

export function useReschedule() {
  const t = useT()
  const toast = useToast()
  const refresh = useRefresh()
  const now = useNow()
  const { timezone } = useSettings()
  const [full, setFull] = useState<{ topic: Topic; info: FullDay } | null>(null)
  const move = useCallback(async (topic: Topic, iso: string): Promise<boolean> => {
    const before = queryClient.getQueryData<Topic[]>(['topics'])
    replaceTopic({ ...topic, schedule: { nextReviewAt: iso, isManual: true, source: 'manual' } })
    try {
      const saved = await api<Topic>('PUT', `/topics/${topic.id}/schedule`, { nextReviewAt: iso })
      replaceTopic(saved)
      refresh()
      toast(t('moved', { when: fmtWhen(saved.schedule.nextReviewAt, timezone, new Date()) }))
      return true
    } catch (e) {
      if (before) queryClient.setQueryData(['topics'], before)
      if (e instanceof RequestError && e.code === 'day_full') setFull({ topic, info: e.details as FullDay })
      else toast(errorText(e), 'error')
      return false
    }
  }, [refresh, t, timezone, toast])
  const dialog = full && (
    <Confirm title={t('dayFull')} action={t('useNext', { next: fmtWhen(full.info.suggestion, timezone, now) })} onClose={() => setFull(null)}
      text={t('dayFullText', { day: fmtDay(full.info.day), max: full.info.max, next: fmtWhen(full.info.suggestion, timezone, now) })}
      onConfirm={() => move(full.topic, full.info.suggestion)} />
  )
  return { move, dialog }
}

export function RescheduleDialog({ topic, move, onClose }: { topic: Topic; move: (topic: Topic, iso: string) => Promise<boolean>; onClose: () => void }) {
  const t = useT()
  const { timezone } = useSettings()
  const [value, setValue] = useState(() => toInput(topic.schedule.nextReviewAt, timezone))
  const [busy, setBusy] = useState(false)
  const iso = fromInput(value, timezone)
  const save = async () => { if (!iso) return; setBusy(true); await move(topic, iso); onClose() }
  return (
    <Dialog title={topic.title} onClose={onClose} footer={<><Button onClick={onClose}>{t('cancel')}</Button><Button variant="primary" busy={busy} disabled={!iso} onClick={() => void save()}>{t('save')}</Button></>}>
      <Field label={t('nextReview')} help={t('nextHelpEdit')} error={iso ? null : t('dateInvalid')}>{(p) => <input {...p} type="datetime-local" className="field" value={value} onChange={(e) => setValue(e.target.value)} />}</Field>
    </Dialog>
  )
}
