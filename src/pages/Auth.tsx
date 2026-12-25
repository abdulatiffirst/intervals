import { useState, type FormEvent, type ReactNode } from 'react'
import { Mark } from '../components/Layout.tsx'
import { Button, Field, Segmented, useToast } from '../components/ui.tsx'
import { getLanguage, setLanguage, useT } from '../i18n/index.ts'
import { errorText } from '../lib/api.ts'
import { sendReset, setPassword, signIn, signInLocal } from '../lib/auth.ts'

function Frame({ title, children }: { title: string; children: ReactNode }) {
  const t = useT()
  return (
    <main className="safe-x safe-top safe-bottom grid min-h-dvh place-items-center py-10">
      <div className="w-full max-w-sm">
        <Mark className="mb-6 size-8" />
        <h1 className="mb-5 text-2xl">{title}</h1>
        {children}
        <div className="mt-10"><Segmented label={t('s_language')} value={getLanguage()} onChange={setLanguage} options={[{ value: 'en', label: 'English' }, { value: 'ru', label: 'Русский' }]} /></div>
      </div>
    </main>
  )
}

export function SetupProblems({ problems }: { problems: string[] }) {
  const t = useT()
  return (
    <Frame title={t('setupTitle')}>
      <p className="mb-4 text-muted">{t('setupText')}</p>
      <ul className="mb-6 list-disc space-y-1.5 pl-5 text-sm">{problems.map((p) => <li key={p} className="[overflow-wrap:anywhere]">{p}</li>)}</ul>
      <Button onClick={() => location.reload()}>{t('reload')}</Button>
    </Frame>
  )
}

export function SignIn({ mode, notice }: { mode: 'local' | 'supabase'; notice?: 'ended' | 'link' }) {
  const t = useT()
  const [email, setEmail] = useState('')
  const [password, setPasswordText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(notice ? t(notice === 'link' ? 'linkBroken' : 'e_unauthorized') : null)
  const [info, setInfo] = useState<string | null>(null)
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError(null); setInfo(null)
    try { await work() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  if (mode === 'local') {
    return (
      <Frame title={t('localTitle')}>
        <p className="mb-6 text-muted">{t('localText')}</p>
        {error && <p role="alert" className="mb-4 text-danger">{error}</p>}
        <Button variant="primary" busy={busy} onClick={() => void run(signInLocal)}>{t('localOpen')}</Button>
      </Frame>
    )
  }
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => signIn(email.trim(), password)) }
  const reset = () => { if (!email.trim()) setError(t('enterEmail')); else void run(async () => { await sendReset(email.trim()); setInfo(t('resetSent')) }) }
  return (
    <Frame title={t('signIn')}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={t('email')}>{(p) => <input {...p} className="field" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label={t('password')}>{(p) => <input {...p} className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPasswordText(e.target.value)} />}</Field>
        <div aria-live="polite">{error && <p className="text-danger">{error}</p>}{info && <p className="text-muted">{info}</p>}</div>
        <div className="flex items-center gap-2"><Button type="submit" variant="primary" busy={busy}>{busy ? t('signingIn') : t('signIn')}</Button><Button variant="quiet" onClick={reset} disabled={busy}>{t('forgot')}</Button></div>
      </form>
    </Frame>
  )
}

export function PasswordForm({ askCurrent, onDone }: { askCurrent: boolean; onDone?: () => void }) {
  const t = useT()
  const toast = useToast()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (next.length < 10) return setError(t('passwordShort'))
    if (next !== again) return setError(t('passwordDiffer'))
    setBusy(true); setError(null)
    try {
      await setPassword(next, askCurrent ? current : null)
      setCurrent(''); setNext(''); setAgain('')
      toast(t('passwordChanged')); onDone?.()
    } catch (err) {
      setError((err as { code?: string }).code === 'wrong_password' ? t('wrongPassword') : errorText(err))
    } finally { setBusy(false) }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="max-w-sm space-y-4">
      {askCurrent && <Field label={t('currentPassword')}>{(p) => <input {...p} className="field" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>}
      <Field label={t('newPassword')} help={t('passwordShort')}>{(p) => <input {...p} className="field" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      <Field label={t('repeatPassword')}>{(p) => <input {...p} className="field" type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />}</Field>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <Button type="submit" busy={busy} variant={askCurrent ? 'secondary' : 'primary'}>{askCurrent ? t('changePassword') : t('setPassword')}</Button>
    </form>
  )
}

export function NewPassword() {
  const t = useT()
  return <Frame title={t('setPassword')}><PasswordForm askCurrent={false} /></Frame>
}
