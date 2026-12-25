import { useState, type ReactNode } from 'react'
import type { Settings as S } from '../../shared/types.ts'
import type { SettingsUpdate } from '../../shared/schemas.ts'
import { Button, Confirm, Field, Page, Panel, Segmented, Switch, useToast } from '../components/ui.tsx'
import { useT } from '../i18n/index.ts'
import { errorText } from '../lib/api.ts'
import { signOut, useAuth } from '../lib/auth.ts'
import { clearOutbox, useOutbox } from '../lib/outbox.ts'
import { forgetData, useSettings, useUpdateSettings } from '../lib/queries.ts'
import { PasswordForm } from './Auth.tsx'

export default function Settings() {
  const t = useT()
  const toast = useToast()
  const auth = useAuth()
  const s = useSettings()
  const update = useUpdateSettings()
  const pending = useOutbox().length
  const [leaving, setLeaving] = useState(false)
  const save = async (patch: SettingsUpdate) => {
    try { await update.mutateAsync(patch); toast(t('s_saved')) } catch (e) { toast(errorText(e), 'error'); throw e }
  }
  const leave = async () => {
    await signOut()
    await clearOutbox()
    await forgetData()
    for (const k of Object.keys(localStorage)) if (k.startsWith('intervals.draft.')) localStorage.removeItem(k)
  }
  const zones = [...new Set([s.timezone, ...Intl.supportedValuesOf('timeZone'), 'UTC'])].sort()
  const number = (key: keyof S & keyof SettingsUpdate, label: string, help: string, min: number, max: number, scale = 1) =>
    <NumberSetting label={label} help={help} min={min} max={max} value={Math.round(Number(s[key]) * scale)} onSave={(n) => save({ [key]: n / scale })} suffix={scale === 100 ? '%' : undefined} />
  return (
    <Page title={t('settings')}>
      <div className="max-w-2xl space-y-5">
        <Group title={t('s_review')}>
          {number('defaultReviewDuration', t('s_duration'), t('s_durationHelp'), 1, 1440)}
          {number('maxReviewsPerDay', t('s_max'), t('s_maxHelp'), 1, 500)}
        </Group>
        <Group title={t('s_fsrs')}>
          {number('desiredRetention', t('s_retention'), t('s_retentionHelp'), 70, 97, 100)}
          {number('maximumIntervalDays', t('s_interval'), t('s_intervalHelp'), 1, 36_500)}
          <p className="text-sm text-faint">{t('s_weights')}</p>
        </Group>
        <Group title={t('s_schedule')}>
          <Field label={t('s_windowStart')} help={t('s_windowHelp')}>{(p) => <TimeInput {...p} value={s.reviewWindowStart} onSave={(v) => save({ reviewWindowStart: v })} />}</Field>
          <Field label={t('s_windowEnd')} help={t('s_windowHelp')}>{(p) => <TimeInput {...p} value={s.reviewWindowEnd} onSave={(v) => save({ reviewWindowEnd: v })} />}</Field>
          <Field label={t('s_time')} help={t('s_timeHelp')}>{(p) => <TimeInput {...p} value={s.defaultReviewTime} onSave={(v) => save({ defaultReviewTime: v })} />}</Field>
          <Field label={t('s_tz')} help={t('s_tzHelp')}>{(p) => <select {...p} className="field sm:!w-80" value={s.timezone} onChange={(e) => void save({ timezone: e.target.value }).catch(() => undefined)}>{zones.map((z) => <option key={z}>{z}</option>)}</select>}</Field>
          <Switch label={t('s_auto')} help={t('s_autoHelp')} checked={s.autoReschedule} onChange={(v) => void save({ autoReschedule: v }).catch(() => undefined)} />
        </Group>
        <Group title={t('s_look')}>
          <Row label={t('s_theme')}><Segmented label={t('s_theme')} value={s.theme} onChange={(theme) => void save({ theme }).catch(() => undefined)} options={[{ value: 'dark', label: t('dark') }, { value: 'light', label: t('light') }]} /></Row>
          <Row label={t('s_language')}><Segmented label={t('s_language')} value={s.language} onChange={(language) => void save({ language }).catch(() => undefined)} options={[{ value: 'en', label: 'English' }, { value: 'ru', label: 'Русский' }]} /></Row>
        </Group>
        <Group title={t('s_account')}>
          {auth.phase === 'signedIn' && auth.email && <p className="text-muted">{auth.email}</p>}
          {auth.phase === 'signedIn' && auth.mode === 'local' ? <p className="text-muted">{t('localPassword')}</p> : <PasswordForm askCurrent />}
          <div className="border-t border-line pt-4"><Button onClick={() => (pending > 0 ? setLeaving(true) : void leave())}>{t('signOut')}</Button></div>
        </Group>
      </div>
      {leaving && <Confirm danger title={t('signOut')} text={t('signOutPending')} action={t('signOut')} onConfirm={leave} onClose={() => setLeaving(false)} />}
    </Page>
  )
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => <Panel title={title}><div className="space-y-5 p-4">{children}</div></Panel>
const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-sm font-medium">{label}</span>{children}</div>

/** Saves when you leave the field or press Enter, and only if the value changed. */
function NumberSetting({ label, help, min, max, value, suffix, onSave }: { label: string; help: string; min: number; max: number; value: number; suffix?: string; onSave: (n: number) => Promise<void> }) {
  const t = useT()
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    if (text === null) return
    const n = Number(text)
    if (text.trim() === '' || !Number.isInteger(n) || n < min || n > max) return setError(t('invalidNumber', { min, max }))
    setError(null)
    if (n === value) return setText(null)
    void onSave(n).catch(() => undefined).finally(() => setText(null))
  }
  return (
    <Field label={label} help={help} error={error}>{(p) => <span className="flex items-center gap-2"><input {...p} type="number" inputMode="numeric" min={min} max={max} className="field tnum !w-32" value={text ?? value} onChange={(e) => { setText(e.target.value); setError(null) }} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />{suffix}</span>}</Field>
  )
}
function TimeInput({ value, onSave, ...p }: { id: string; value: string; onSave: (v: string) => Promise<void> }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => { if (text && text !== value) void onSave(text).catch(() => undefined).finally(() => setText(null)); else setText(null) }
  return <input {...p} type="time" className="field tnum !w-32" value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit() }} />
}
